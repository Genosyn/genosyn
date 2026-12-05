import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createServer, type IncomingHttpHeaders, type Server, type ServerResponse } from "node:http";
import { after, afterEach, before, beforeEach, describe, test } from "node:test";
import { AppDataSource } from "../../db/datasource.js";
import { AIModel } from "../../db/entities/AIModel.js";
import { decryptSecret, encryptSecret } from "../../lib/secret.js";
import { closeTestDb, initTestDb, resetTestDb } from "../../test/dbHarness.js";
import { insertEmployeeModel } from "../../test/modelFixtures.js";
import { subscriptionModelBusy } from "../subscriptionModelLock.js";
import {
  chatgptEndpoints,
  chatgptSession,
  ChatgptSignInError,
  openChatgptSession,
  subscriptionScope,
} from "./chatgptSession.js";
import { runHarnessTurn, type HarnessTurnParams } from "./harness/turn.js";
import { isRetryable, type ModelRequestError } from "./harness/requestError.js";
import { forChatgptBackend } from "./modelProxy.js";
import { classifyModelError } from "./modelOutage.js";
import { runsOnCodex } from "./runEmployee.js";
import { residentOnlyRegistry } from "./tools/toolRegistry.js";
import type { AgentTool, StreamCallbacks } from "./types.js";

/**
 * A ChatGPT sign-in, run in Genosyn's harness: the session that refreshes its
 * tokens and saves the rotated ones, and whole turns against a fake ChatGPT
 * Codex backend and OpenAI token endpoint — what each request carries, a
 * refused token renewed once, a sign-in that has ended, a usage limit, and
 * turns on one sign-in taking turns.
 */

type Seen = { path: string; headers: IncomingHttpHeaders; body: Record<string, unknown> };
type Handler = (seen: Seen, res: ServerResponse, index: number) => unknown;

let server: Server;
let base = "";
const originalEndpoints = { ...chatgptEndpoints };
const tokenRequests: Seen[] = [];
const backendRequests: Seen[] = [];
let onToken: Handler = (_seen, res) => res.writeHead(500).end();
let onBackend: Handler = (_seen, res) => res.writeHead(500).end();

before(async () => {
  await initTestDb();
  server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(Buffer.from(chunk));
    const seen: Seen = {
      path: req.url ?? "",
      headers: req.headers,
      body: JSON.parse(Buffer.concat(chunks).toString() || "{}") as Record<string, unknown>,
    };
    if (seen.path === "/oauth/token") {
      tokenRequests.push(seen);
      await onToken(seen, res, tokenRequests.length - 1);
    } else if (seen.path === "/backend-api/codex/responses") {
      backendRequests.push(seen);
      await onBackend(seen, res, backendRequests.length - 1);
    } else {
      res.writeHead(404).end();
    }
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  chatgptEndpoints.backend = `${base}/backend-api/codex`;
  chatgptEndpoints.token = `${base}/oauth/token`;
});

beforeEach(async () => {
  await resetTestDb();
  tokenRequests.length = 0;
  backendRequests.length = 0;
  onToken = (_seen, res) => answerTokens(res, "two");
  onBackend = (_seen, res) => res.writeHead(500).end();
});

afterEach(() => {
  tokenRequests.length = 0;
  backendRequests.length = 0;
});

after(async () => {
  Object.assign(chatgptEndpoints, originalEndpoints);
  server.closeAllConnections();
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await closeTestDb();
});

function jwt(claims: Record<string, unknown>): string {
  const part = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
  return `${part({ alg: "none", typ: "JWT" })}.${part(claims)}.fixture-signature`;
}

/** An access token, told apart from others by `name`, expiring `expiresInS` from now. */
function accessToken(name: string, expiresInS = 3_600): string {
  return jwt({ name, exp: Math.floor(Date.now() / 1000) + expiresInS });
}

const ACCOUNT = "acct-fixture-123";

/** A managed ChatGPT sign-in as Codex writes `auth.json`. */
function signIn(options: { access?: string; refresh?: string; accountId?: string } = {}): string {
  return JSON.stringify({
    auth_mode: "chatgpt",
    OPENAI_API_KEY: null,
    tokens: {
      id_token: jwt({
        email: "member@example.com",
        "https://api.openai.com/auth": { chatgpt_account_id: ACCOUNT, chatgpt_plan_type: "plus" },
      }),
      access_token: options.access ?? accessToken("one"),
      refresh_token: options.refresh ?? "refresh-token-one",
      ...(options.accountId ? { account_id: options.accountId } : {}),
    },
    last_refresh: "2026-12-01T00:00:00.000Z",
  });
}

const refreshedAccess = new Map<string, string>();

/** OpenAI's token endpoint handing out a new access and refresh token named `name`. */
function answerTokens(res: ServerResponse, name: string): void {
  const access = refreshedAccess.get(name) ?? accessToken(name);
  refreshedAccess.set(name, access);
  res.writeHead(200, { "Content-Type": "application/json" }).end(
    JSON.stringify({
      access_token: access,
      id_token: jwt({
        email: "member@example.com",
        "https://api.openai.com/auth": { chatgpt_account_id: ACCOUNT },
      }),
      refresh_token: `refresh-token-${name}`,
    }),
  );
}

function sse(res: ServerResponse, events: unknown[]): void {
  res.writeHead(200, { "Content-Type": "text/event-stream" });
  for (const event of events) res.write(`data: ${JSON.stringify(event)}\n\n`);
  res.end();
}

const callsTool = (res: ServerResponse) =>
  sse(res, [
    { type: "response.created", response: { id: "resp_1" } },
    {
      type: "response.output_item.done",
      item: { type: "reasoning", id: "rs_1", encrypted_content: "enc-fixture", summary: [] },
    },
    {
      type: "response.output_item.done",
      item: {
        type: "function_call",
        id: "fc_1",
        call_id: "call_1",
        name: "record_note",
        arguments: '{"text":"April"}',
      },
    },
    { type: "response.completed", response: { status: "completed", usage: { input_tokens: 900, output_tokens: 30 } } },
  ]);

const answers = (text: string) => (res: ServerResponse) =>
  sse(res, [
    { type: "response.output_text.delta", delta: text },
    {
      type: "response.output_item.done",
      item: { type: "message", id: "msg_1", role: "assistant", content: [{ type: "output_text", text }] },
    },
    { type: "response.completed", response: { status: "completed", usage: { input_tokens: 950, output_tokens: 4 } } },
  ]);

async function subscriptionModel(authJson = signIn()): Promise<AIModel> {
  const model = await insertEmployeeModel({
    employeeId: `employee-${randomUUID()}`,
    provider: "openai",
    model: "gpt-5.4",
    authMode: "subscription",
    configJson: "{}",
    connectedAt: new Date(),
    isActive: true,
    contextWindow: null,
    contextWindowSource: null,
  });
  await storeSignIn(model.id, authJson);
  return (await AppDataSource.getRepository(AIModel).findOneByOrFail({ id: model.id }));
}

async function storeSignIn(modelId: string, authJson: string): Promise<void> {
  await AppDataSource.getRepository(AIModel).update(
    { id: modelId },
    {
      configJson: JSON.stringify({
        codexAuthEncrypted: encryptSecret(authJson, subscriptionScope(modelId)),
        subscriptionCredentialKind: "chatgptSession",
      }),
    },
  );
}

async function storedSignIn(modelId: string): Promise<{ tokens: Record<string, string> }> {
  const row = await AppDataSource.getRepository(AIModel).findOneByOrFail({ id: modelId });
  const cfg = JSON.parse(row.configJson) as { codexAuthEncrypted: string };
  return JSON.parse(decryptSecret(cfg.codexAuthEncrypted)) as { tokens: Record<string, string> };
}

function noteTool(calls: Array<Record<string, unknown>>): AgentTool {
  return {
    name: "record_note",
    description: "Record a note.",
    inputSchema: { type: "object", properties: { text: { type: "string" } }, required: ["text"] },
    run: async (input) => {
      calls.push(input);
      return { content: `Noted: ${String(input.text)}` };
    },
  };
}

function turn(model: AIModel, overrides: Partial<HarnessTurnParams> = {}): HarnessTurnParams {
  return {
    model,
    system: "You are a test employee.",
    messages: [{ role: "user", content: [{ type: "text", text: "Do the work." }] }],
    registry: residentOnlyRegistry([]),
    maxSteps: null,
    waitForModel: false,
    ...overrides,
  };
}

describe("a ChatGPT sign-in's session", () => {
  test("sends the access token, and the account its ID token names", async () => {
    const auth = signIn();
    const session = chatgptSession(auth);
    const signedIn = await session.authorize();
    assert.equal(signedIn.accessToken, (JSON.parse(auth) as { tokens: { access_token: string } }).tokens.access_token);
    assert.equal(signedIn.accountId, ACCOUNT);
    assert.equal(tokenRequests.length, 0, "a fresh token is not refreshed");
    // An account Codex recorded itself wins over the token's claim.
    const recorded = await chatgptSession(signIn({ accountId: "acct-recorded" })).authorize();
    assert.equal(recorded.accountId, "acct-recorded");
  });

  test("refreshes a token about to expire once for everyone asking, and hands over the rotated sign-in", async () => {
    const saved: string[] = [];
    const session = chatgptSession(signIn({ access: accessToken("one", 60) }), async (refreshed) => {
      saved.push(refreshed);
    });
    const [first, second] = await Promise.all([session.authorize(), session.authorize()]);
    assert.equal(tokenRequests.length, 1);
    assert.deepEqual(tokenRequests[0].body, {
      client_id: "app_EMoamEEZ73f0CkXaXp7hrann",
      grant_type: "refresh_token",
      refresh_token: "refresh-token-one",
      scope: "openid profile email",
    });
    assert.equal(first.accessToken, refreshedAccess.get("two"));
    assert.equal(second.accessToken, refreshedAccess.get("two"));
    assert.equal(saved.length, 1);
    const kept = JSON.parse(saved[0]) as { auth_mode: string; tokens: Record<string, string>; last_refresh: string };
    assert.equal(kept.auth_mode, "chatgpt");
    assert.equal(kept.tokens.refresh_token, "refresh-token-two");
    assert.equal(kept.tokens.access_token, refreshedAccess.get("two"));
    assert.ok(Date.parse(kept.last_refresh) > Date.parse("2026-12-01T00:00:00.000Z"));
  });

  test("renews a refused token once, and not one already replaced", async () => {
    const session = chatgptSession(signIn());
    const refused = (await session.authorize()).accessToken;
    assert.equal(await session.renew(refused), true);
    assert.equal(tokenRequests.length, 1);
    assert.equal((await session.authorize()).accessToken, refreshedAccess.get("two"));
    // Another request refused on the old token finds the new one waiting.
    assert.equal(await session.renew(refused), true);
    assert.equal(tokenRequests.length, 1);
  });

  test("a refresh OpenAI refuses ends the sign-in", async () => {
    onToken = (_seen, res) =>
      res.writeHead(400, { "Content-Type": "application/json" }).end('{"error":"invalid_grant"}');
    const session = chatgptSession(signIn({ access: accessToken("one", 60) }));
    await assert.rejects(session.authorize(), (error: unknown) => {
      assert.ok(error instanceof ChatgptSignInError);
      assert.equal(error.status, 401);
      assert.match(error.message, /sign in with ChatGPT again/);
      return true;
    });
  });

  test("a token endpoint that fails otherwise is not a signed-out account", async () => {
    onToken = (_seen, res) => res.writeHead(503).end("busy");
    const session = chatgptSession(signIn({ access: accessToken("one", 60) }));
    await assert.rejects(session.authorize(), (error: unknown) => {
      assert.ok(!(error instanceof ChatgptSignInError));
      assert.match((error as Error).message, /HTTP 503/);
      return true;
    });
  });

  test("redacts every token it has held, before and after a refresh", async () => {
    const auth = JSON.parse(signIn()) as { tokens: Record<string, string> };
    const session = chatgptSession(JSON.stringify(auth));
    await session.renew((await session.authorize()).accessToken);
    const leaked = [
      auth.tokens.access_token,
      auth.tokens.id_token,
      "refresh-token-one",
      refreshedAccess.get("two")!,
      "refresh-token-two",
    ].join(" | ");
    assert.equal(session.redact(leaked), Array(5).fill("[redacted]").join(" | "));
  });
});

describe("a ChatGPT sign-in on its AI Model", () => {
  test("a refreshed sign-in is saved to the row it came from", async () => {
    const model = await subscriptionModel(signIn({ access: accessToken("one", 60) }));
    const session = await openChatgptSession(model.id);
    await session.authorize();
    const stored = await storedSignIn(model.id);
    assert.equal(stored.tokens.refresh_token, "refresh-token-two");
    assert.equal(stored.tokens.access_token, refreshedAccess.get("two"));
    const row = await AppDataSource.getRepository(AIModel).findOneByOrFail({ id: model.id });
    assert.equal((JSON.parse(row.configJson) as Record<string, unknown>).subscriptionCredentialKind, "chatgptSession");
  });

  test("a sign-in a Member replaced meanwhile is never overwritten", async () => {
    const model = await subscriptionModel(signIn({ access: accessToken("one", 60) }));
    const session = await openChatgptSession(model.id);
    await storeSignIn(model.id, signIn({ refresh: "refresh-token-new-sign-in" }));
    await session.authorize();
    assert.equal(tokenRequests.length, 1, "the turn still refreshes the session it holds");
    assert.equal((await storedSignIn(model.id)).tokens.refresh_token, "refresh-token-new-sign-in");
  });

  test("an access-token model is not a session, and a model without a sign-in says so", async () => {
    const model = await subscriptionModel();
    await AppDataSource.getRepository(AIModel).update(
      { id: model.id },
      {
        configJson: JSON.stringify({
          codexAccessTokenEncrypted: encryptSecret("access-token-fixture", subscriptionScope(model.id)),
          subscriptionCredentialKind: "accessToken",
        }),
      },
    );
    await assert.rejects(openChatgptSession(model.id), /official Codex app-server/);
    const accessTokenModel = await AppDataSource.getRepository(AIModel).findOneByOrFail({ id: model.id });
    assert.equal(runsOnCodex(accessTokenModel), true);
    assert.equal(runsOnCodex(await subscriptionModel()), false);
    await AppDataSource.getRepository(AIModel).update({ id: model.id }, { configJson: "{}" });
    await assert.rejects(openChatgptSession(model.id), /sign in with ChatGPT/);
  });
});

describe("a ChatGPT sign-in's turn in the harness", () => {
  test("runs on ChatGPT's Codex backend, sent the way Codex sends it", async () => {
    const model = await subscriptionModel();
    const stored = (await storedSignIn(model.id)).tokens.access_token;
    onBackend = (_seen, res, index) => (index === 0 ? callsTool(res) : answers("Done.")(res));
    const calls: Array<Record<string, unknown>> = [];
    const result = await runHarnessTurn(
      turn(model, { registry: residentOnlyRegistry([noteTool(calls)]) }),
    );
    assert.deepEqual(result, { finalText: "Done.", steps: 2, stopReason: "end_turn" });
    assert.deepEqual(calls, [{ text: "April" }]);
    assert.equal(backendRequests.length, 2);
    for (const request of backendRequests) {
      assert.equal(request.headers.authorization, `Bearer ${stored}`);
      assert.equal(request.headers["chatgpt-account-id"], ACCOUNT);
      assert.equal(request.headers.originator, "genosyn");
      assert.equal(request.headers.accept, "text/event-stream");
      assert.match(String(request.headers["user-agent"]), /^genosyn\//);
      assert.equal(request.body.model, "gpt-5.4");
      assert.equal(request.body.store, false);
      assert.equal(request.body.stream, true);
      assert.equal(request.body.max_output_tokens, undefined);
      assert.deepEqual(request.body.include, ["reasoning.encrypted_content"]);
      assert.match(String(request.body.instructions), /You are a test employee\./);
    }
    // One turn is one ChatGPT session: one id, and the prompt cache keyed on it.
    const sessionId = backendRequests[0].headers.session_id;
    assert.equal(typeof sessionId, "string");
    assert.equal(backendRequests[1].headers.session_id, sessionId);
    assert.equal(backendRequests[0].body.prompt_cache_key, sessionId);
    assert.equal(backendRequests[1].body.prompt_cache_key, sessionId);
    // The encrypted reasoning goes back with its call.
    const input = backendRequests[1].body.input as Array<Record<string, unknown>>;
    assert.deepEqual(
      input.filter((item) => item.type === "reasoning").map((item) => item.encrypted_content),
      ["enc-fixture"],
    );
    assert.equal(tokenRequests.length, 0);
  });

  test("a token the backend refuses is refreshed once and the request sent again", async () => {
    const model = await subscriptionModel();
    onBackend = (_seen, res, index) =>
      index === 0
        ? res.writeHead(401, { "Content-Type": "application/json" }).end('{"error":{"message":"token expired"}}')
        : answers("Done.")(res);
    const result = await runHarnessTurn(turn(model));
    assert.equal(result.finalText, "Done.");
    assert.equal(tokenRequests.length, 1);
    assert.equal(backendRequests.length, 2);
    assert.equal(backendRequests[1].headers.authorization, `Bearer ${refreshedAccess.get("two")}`);
    assert.equal((await storedSignIn(model.id)).tokens.refresh_token, "refresh-token-two");
  });

  test("a sign-in OpenAI will no longer refresh fails the turn, asking for a new sign-in", async () => {
    const model = await subscriptionModel();
    onBackend = (_seen, res) =>
      res.writeHead(401, { "Content-Type": "application/json" }).end('{"error":{"message":"token revoked"}}');
    onToken = (_seen, res) =>
      res.writeHead(401, { "Content-Type": "application/json" }).end('{"error":"invalid_grant"}');
    await assert.rejects(runHarnessTurn(turn(model)), (error: unknown) => {
      const failed = error as ModelRequestError;
      assert.equal(failed.status, 401);
      assert.match(String(failed.providerDetail), /chatgpt_sign_in_expired/);
      assert.match(String(failed.providerDetail), /sign in with ChatGPT again/);
      return true;
    });
    assert.equal(backendRequests.length, 1, "an ended sign-in is not retried");
    assert.equal(tokenRequests.length, 1);
  });

  test("a usage limit is not retried, and says when it lifts", async () => {
    const model = await subscriptionModel();
    const resetsAt = Math.floor(Date.now() / 1000) + 3_600;
    onBackend = (_seen, res) =>
      res.writeHead(429, { "Content-Type": "application/json" }).end(
        JSON.stringify({
          error: {
            type: "usage_limit_reached",
            message: "The usage limit has been reached",
            plan_type: "plus",
            resets_at: resetsAt,
          },
        }),
      );
    await assert.rejects(runHarnessTurn(turn(model)), (error: unknown) => {
      assert.equal((error as ModelRequestError).status, 429);
      const outage = classifyModelError(error);
      assert.equal(outage?.cause, "rate_limited");
      assert.equal(outage?.definite, true);
      assert.match(String(outage?.detail), /reached its usage limit/);
      assert.ok((outage?.retryAfterMs ?? 0) > 3_500_000, "the limit lifts at resets_at");
      return true;
    });
    assert.equal(backendRequests.length, 1);
  });

  test("turns on one sign-in take turns", async () => {
    const model = await subscriptionModel();
    let inFlight = 0;
    let overlapped = false;
    onBackend = async (_seen, res) => {
      inFlight += 1;
      if (inFlight > 1) overlapped = true;
      await new Promise((resolve) => setTimeout(resolve, 150));
      inFlight -= 1;
      answers("Done.")(res);
    };
    const waits: string[] = [];
    const callbacks: StreamCallbacks = {
      onRuntimeWait: (wait) => waits.push(`${wait.cause}:${wait.state}`),
    };
    const first = runHarnessTurn(turn(model));
    const second = runHarnessTurn(turn(model, { callbacks }));
    await new Promise((resolve) => setTimeout(resolve, 50));
    assert.equal(subscriptionModelBusy(model.id), true);
    const results = await Promise.all([first, second]);
    assert.deepEqual(results.map((result) => result.finalText), ["Done.", "Done."]);
    assert.equal(overlapped, false);
    assert.deepEqual(waits, ["model_lock:waiting", "model_lock:done"]);
    assert.equal(subscriptionModelBusy(model.id), false);
  });

  test("a model never given a ChatGPT model is refused before anything is sent", async () => {
    const model = await subscriptionModel();
    await assert.rejects(
      runHarnessTurn(turn({ ...model, model: "auto" } as AIModel)),
      /no ChatGPT model chosen/,
    );
    assert.equal(backendRequests.length, 0);
  });
});

describe("the ChatGPT backend's request shape", () => {
  test("nothing stored, always streamed, no reply ceiling, reasoning returned encrypted", () => {
    const shaped = forChatgptBackend(
      { model: "gpt-5.4", max_output_tokens: 8192, store: true, include: ["web_search_call.results"] },
      "session-1",
    );
    assert.deepEqual(shaped, {
      model: "gpt-5.4",
      store: false,
      stream: true,
      include: ["web_search_call.results", "reasoning.encrypted_content"],
      prompt_cache_key: "session-1",
    });
    // A request that already says what it needs keeps it.
    assert.deepEqual(
      forChatgptBackend({ include: ["reasoning.encrypted_content"], prompt_cache_key: "own" }, "session-1"),
      { include: ["reasoning.encrypted_content"], prompt_cache_key: "own", store: false, stream: true },
    );
  });

  test("a plan's usage limit or missing Codex access is not retried; a plain rate limit is", () => {
    const refused = (detail: string) => ({ status: 429, providerDetail: detail });
    assert.equal(isRetryable(refused("HTTP 429 · usage_limit_reached\nThe usage limit has been reached")), false);
    assert.equal(isRetryable(refused("HTTP 429 · workspace_member_usage_limit_reached")), false);
    assert.equal(isRetryable(refused("HTTP 429 · usage_not_included")), false);
    assert.equal(isRetryable(refused("HTTP 429 · workspace_owner_credits_depleted")), false);
    assert.equal(isRetryable(refused("HTTP 429 · rate_limit_exceeded")), true);
  });
});
