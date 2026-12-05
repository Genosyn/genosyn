import { AppDataSource } from "../db/datasource.js";
import { AIModel } from "../db/entities/AIModel.js";
import { CodexAppServer } from "./agent/codexAppServer.js";
import { discoverCodexDefault, verifyCodexModel } from "./codexModelSetup.js";
import {
  CODEX_CONFIG_OVERRIDES,
  prepareCodexRuntime,
  subscriptionCredentialKind,
  withSubscriptionModelLock,
} from "./codexSubscription.js";
import { ModelSetupError, modelSetupFailure } from "./modelCatalog.js";
import { checkHarnessModel } from "./modelSetup.js";

/**
 * A connected subscription AI Model, changed or tested. A ChatGPT sign-in is
 * tested where its turns run — the harness — and Codex only names the
 * workspace's default model when "auto" asks for it. A Business or Enterprise
 * access token runs on the official Codex app-server, so it is tested there.
 */

/** Verify a changed ChatGPT model, then save it. */
export async function editSubscriptionModel(
  previous: AIModel,
  requestedModel: string,
): Promise<void> {
  if (subscriptionCredentialKind(previous) === "accessToken") {
    await editAccessTokenModel(previous, requestedModel);
    return;
  }
  try {
    const model =
      requestedModel === "auto" ? await workspaceDefaultModel(previous) : requestedModel;
    await checkHarnessModel({ ...previous, model } as AIModel);
    // The test may have refreshed the sign-in, which saved it; only the model
    // must still be the one this edit started from.
    const updated = await AppDataSource.getRepository(AIModel).update(
      {
        id: previous.id,
        companyId: previous.companyId,
        provider: "openai",
        authMode: "subscription",
        model: previous.model,
      },
      {
        model,
        connectedAt: new Date(),
        ...(model !== previous.model ? { contextWindow: null, contextWindowSource: null } : {}),
      },
    );
    if (updated.affected !== 1) {
      throw new ModelSetupError(
        "This AI Model changed while it was being tested. Please try again.",
        409,
      );
    }
  } catch (error) {
    throw chatgptSetupFailure(error);
  }
}

/** Verify a changed access-token model on the official Codex app-server, then save it. */
async function editAccessTokenModel(previous: AIModel, requestedModel: string): Promise<void> {
  try {
    await withSubscriptionModelLock(previous.id, AbortSignal.timeout(60_000), async () => {
      const lease = await prepareCodexRuntime(previous.id);
      let server: CodexAppServer | null = null;
      try {
        if (
          lease.model.companyId !== previous.companyId ||
          lease.model.model !== previous.model
        ) {
          throw new ModelSetupError(
            "This AI Model changed while it was being tested. Please try again.",
            409,
          );
        }
        server = await CodexAppServer.start({
          cwd: lease.home.workspace,
          env: lease.env,
          configOverrides: [...CODEX_CONFIG_OVERRIDES],
        });
        const verifiedModel = await verifyCodexModel(server, lease.home.workspace, requestedModel);
        await server.close();
        server = null;
        // Save only the verified ID. The lease owns credential refresh and
        // persists it after this comparison, without restoring stale tokens.
        const updated = await AppDataSource.getRepository(AIModel).update(
          {
            id: previous.id,
            companyId: previous.companyId,
            provider: "openai",
            authMode: "subscription",
            model: lease.model.model,
            configJson: lease.model.configJson,
          },
          {
            model: verifiedModel,
            connectedAt: new Date(),
            ...(verifiedModel !== lease.model.model
              ? { contextWindow: null, contextWindowSource: null }
              : {}),
          },
        );
        if (updated.affected !== 1) {
          throw new ModelSetupError(
            "This AI Model changed while it was being tested. Please try again.",
            409,
          );
        }
      } finally {
        await server?.close().catch(() => undefined);
        // Includes refresh-token persistence and removal of the private home,
        // on success, failed verification, and concurrent credential changes.
        await lease.finish();
      }
    });
  } catch (error) {
    throw modelSetupFailure(error, "test this ChatGPT AI Model");
  }
}

/**
 * Ask a connected ChatGPT AI Model for a real reply with its saved sign-in, and
 * change nothing: the same isolated turn `editSubscriptionModel` verifies with,
 * under the same lock, without saving a model. A model left on the workspace
 * default is tested on whatever that default is today, and stays on "auto".
 * The lease still persists a sign-in Codex refreshed during the test, as every
 * turn's does.
 */
export async function testSubscriptionModel(model: AIModel): Promise<void> {
  try {
    await checkSubscriptionModelAnswers(model);
  } catch (error) {
    throw subscriptionCredentialKind(model) === "accessToken"
      ? modelSetupFailure(error, "test this ChatGPT AI Model")
      : chatgptSetupFailure(error);
  }
}

/**
 * The connection test's turn, with its failure left as it came — carrying the
 * Codex app-server error that names what went wrong (overloaded, usage limit,
 * refused sign-in) — for the check that asks an unavailable sign-in whether it
 * answers again (`modelAvailabilityProbe.ts`).
 */
export async function checkSubscriptionModelAnswers(model: AIModel): Promise<void> {
  if (subscriptionCredentialKind(model) !== "accessToken") {
    // A model left on the workspace default is tested on whatever that
    // default is today, and stays on "auto".
    const id = model.model === "auto" ? await workspaceDefaultModel(model) : model.model;
    await checkHarnessModel(id === model.model ? model : ({ ...model, model: id } as AIModel));
    return;
  }
  await withSubscriptionModelLock(model.id, AbortSignal.timeout(60_000), async () => {
    const lease = await prepareCodexRuntime(model.id);
    let server: CodexAppServer | null = null;
    try {
      server = await CodexAppServer.start({
        cwd: lease.home.workspace,
        env: lease.env,
        configOverrides: [...CODEX_CONFIG_OVERRIDES],
      });
      await verifyCodexModel(server, lease.home.workspace, lease.model.model);
      await server.close();
      server = null;
    } finally {
      await server?.close().catch(() => undefined);
      await lease.finish();
    }
  });
}

/**
 * The model a ChatGPT sign-in's workspace offers as its default, from Codex's
 * own catalogue (`model/list`), read on the saved sign-in under the model's
 * lock. The sign-in Codex may refresh meanwhile is saved by the lease.
 */
async function workspaceDefaultModel(model: AIModel): Promise<string> {
  return withSubscriptionModelLock(model.id, AbortSignal.timeout(60_000), async () => {
    const lease = await prepareCodexRuntime(model.id);
    let server: CodexAppServer | null = null;
    try {
      server = await CodexAppServer.start({
        cwd: lease.home.workspace,
        env: lease.env,
        configOverrides: [...CODEX_CONFIG_OVERRIDES],
      });
      return await discoverCodexDefault(server);
    } finally {
      await server?.close().catch(() => undefined);
      await lease.finish();
    }
  });
}

/**
 * What a ChatGPT sign-in's failed test tells the Member. A refused sign-in is
 * signed in again, not re-keyed; anything else reads as any model's would.
 */
export function chatgptSetupFailure(error: unknown): ModelSetupError {
  const record = error && typeof error === "object" ? (error as Record<string, unknown>) : {};
  if (!(error instanceof ModelSetupError) && (record.status === 401 || record.status === 403)) {
    return new ModelSetupError(
      "ChatGPT refused this AI Model's sign-in. Sign in with ChatGPT again, then try again.",
      422,
      typeof record.providerDetail === "string" ? record.providerDetail : null,
    );
  }
  return modelSetupFailure(error, "test this ChatGPT AI Model");
}
