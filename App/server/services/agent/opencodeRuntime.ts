import {
  createOpencodeClient,
  type Event,
  type FilePartInput,
  type TextPartInput,
} from "@opencode-ai/sdk/v2";
import { setTimeout as delay } from "node:timers/promises";
import { Agent } from "undici";
import type { AIModel } from "../../db/entities/AIModel.js";
import type { ModelEffort } from "../../../shared/modelEffort.js";
import type { PrivilegedToolCallAuthorizer } from "../memberTurnAuthority.js";
import type { AgentMessage, StreamCallbacks } from "./types.js";
import type { ToolRegistry } from "./tools/toolRegistry.js";
import {
  buildOpenCodeConfig,
  openCodePromptParts,
  OPENCODE_AGENT,
  OPENCODE_AGENT_PROMPT,
  openCodeProviderId,
  OPENCODE_NATIVE_PERMISSIONS,
  resolveOpenCodeModel,
} from "./opencodeConfig.js";
import { serveOpenCodeTools } from "./opencodeMcp.js";
import { startOpenCodeServer, type OpenCodeServer } from "./opencodeServer.js";
import { OpenCodeEvents, openCodeActivityError } from "./opencodeEvents.js";
import { serveOpenCodeModel, type UpstreamOutcome } from "./opencodeProxy.js";
import { openCodeThinking, type OpenCodeThinking } from "./thinkingParams.js";
import { openCodeModelLimits, updateOpenCodeGlobalConfig } from "./opencodeModelLimits.js";
import { OpenCodeToolGate } from "./opencodeToolGate.js";
import { recoverOpenCodePrompt } from "./opencodeRecovery.js";
import { OpenCodeRuntimeLostError } from "./runtimeLoss.js";
import { markModelUnavailable } from "./modelOutage.js";
import { ModelTurnWatch } from "./modelStream.js";
import { adoptServedModel } from "../servedModels.js";
import { modelAvailabilityKey, recordKeyFailure, recordKeySuccess } from "../modelAvailability.js";

export type OpenCodeTurnParams = {
  model: AIModel;
  /** The turn's thinking level; null or omitted leaves the model at its own default. */
  effort?: ModelEffort | null;
  /**
   * Ask for the AI Model's thinking summary even at its own default, for a
   * surface that shows it (chat). A level always asks for it.
   */
  reasoningSummaries?: boolean;
  system: string;
  messages: AgentMessage[];
  registry: ToolRegistry;
  maxSteps: number | null;
  signal?: AbortSignal;
  callbacks?: StreamCallbacks;
  cwd?: string;
  toolEnv?: Record<string, string>;
  bashTimeoutMs?: number;
  nativeCoding?: boolean;
  authorizePrivilegedToolCall?: PrivilegedToolCallAuthorizer;
  /**
   * Wait out a self-hosted model server that stops answering instead of
   * failing the turn. Defaults to unbounded work turns; a chat or other short
   * turn still fails promptly, so nobody watches it hang.
   */
  waitForModel?: boolean;
  /**
   * Whether this turn is a session in an API-key AI Model's key pool: it opens
   * on the next key in turn, counts as a session on it, and stays on it
   * (`apiKeyRing.ts`). Every piece of work is; a connection test passes
   * `false`, so checking the model neither takes a turn nor counts as work.
   */
  keySession?: boolean;
  /** What the AI Model is doing, read off its stream; set by {@link runOpenCodeTurn}. */
  modelWatch?: ModelTurnWatch;
};
export type OpenCodeTurnResult = { finalText: string; steps: number; stopReason: string };

/**
 * A reasoning model can think, then end its turn with no reply and no tool
 * call. A Run that stops that way has neither finished nor reported, so a work
 * turn gets one prompt in the same session to carry on before it ends.
 */
export const SILENT_STOP_NUDGES = 1;
export const SILENT_STOP_NUDGE =
  "Your last message had no reply and no tool call, so the work stopped. If any work remains, continue it with your tools. If the work is done, write your final report now, beginning with one or two short sentences saying what you accomplished.";

/**
 * Feed what every request of this turn showed into the AI Model's availability
 * (`services/modelAvailability.ts`), which all of its AI Employees share: an
 * answer — even one about the request or the keys — means the service is up;
 * an outage counts toward marking it unavailable. The key is computed once a
 * turn, since a custom endpoint's address must be decrypted for it.
 */
function availabilityReporter(model: AIModel): (outcome: UpstreamOutcome) => void {
  let key: string | null = null;
  try {
    key = modelAvailabilityKey(model);
  } catch {
    key = null;
  }
  return (outcome) => {
    if (!key) return;
    if (outcome.kind === "unavailable") {
      recordKeyFailure(key, { companyId: model.companyId, modelId: model.id }, outcome.unavailability);
    } else {
      recordKeySuccess(key);
    }
  };
}

/** Whether a turn waits out a self-hosted model server's restart; see `waitForModel`. */
export function turnWaitsForModel(
  params: Pick<OpenCodeTurnParams, "waitForModel" | "maxSteps">,
): boolean {
  return params.waitForModel ?? params.maxSteps === null;
}

/** The turn's system prompt, with what this runtime changes about its tools. */
export function openCodeSystemPrompt(
  params: Pick<OpenCodeTurnParams, "system" | "nativeCoding">,
): string {
  return `${params.system}\n\nGenosyn company tool names have a genosyn_ prefix in this runtime. When the instructions name a Genosyn tool such as find_tools or repository_read_file, call genosyn_find_tools or genosyn_repository_read_file. A Genosyn tool the instructions name that is not in your tool list is still available: run it with genosyn_call_tool and its original unprefixed name, after genosyn_find_tools if you need its arguments; calling it as genosyn_<name> fails. Conversation history is supplied as labelled records; continue the current request without replaying recorded actions.${params.nativeCoding ? "\nFor native coding, older Skills may name read_file, write_file, edit_file, or list_dir. Their OpenCode equivalents are read (filePath), write (filePath, content), edit (filePath, oldString, newString), and list (path). Native glob and grep use pattern and an optional path; bash uses command and description. Follow each available tool's actual schema. These native tools have no genosyn_ prefix." : ""}`;
}

/**
 * The agent prompt a turn's server loads (`withAgentPromptFile`): the agent's
 * own line, then the turn's system prompt, so it survives compaction.
 */
export function openCodeAgentPrompt(
  params: Pick<OpenCodeTurnParams, "system" | "nativeCoding">,
): string {
  return `${OPENCODE_AGENT_PROMPT}\n\n${openCodeSystemPrompt(params)}`;
}

/** The turn's thinking level as OpenCode model options (`thinkingParams.ts`). */
export function turnThinking(
  params: Pick<OpenCodeTurnParams, "model" | "effort" | "reasoningSummaries">,
): OpenCodeThinking {
  return openCodeThinking(params.model, params.effort, { summaries: params.reasoningSummaries });
}

/** OpenCode owns model calls, tool sequencing, retries and context compaction. */
export async function runOpenCodeTurn(params: OpenCodeTurnParams): Promise<OpenCodeTurnResult> {
  if (params.signal?.aborted) return { finalText: "", steps: 0, stopReason: "aborted" };
  const thinking = turnThinking(params);
  const model = await resolveOpenCodeModel(params.model, { keySession: params.keySession });
  if (model.keys?.isSession && model.keys.size > 1) {
    params.callbacks?.onApiKeySession?.({ preview: model.keys.key.preview, keys: model.keys.size });
  }
  const gate = new OpenCodeToolGate(params.signal);
  const { onModelPulse, onModelCall } = params.callbacks ?? {};
  const modelWatch =
    onModelPulse || onModelCall
      ? new ModelTurnWatch({
          provider: model.provider,
          model: model.id,
          onPulse: onModelPulse,
          onCall: onModelCall,
        })
      : undefined;
  let bridge: Awaited<ReturnType<typeof serveOpenCodeTools>> | undefined;
  let proxy: Awaited<ReturnType<typeof serveOpenCodeModel>> | undefined;
  let server: OpenCodeServer | undefined;
  try {
    modelWatch?.preparing("Starting its runtime");
    bridge = await serveOpenCodeTools({ ...params, beforeCall: (name) => gate.enter(name) });
    const availability = availabilityReporter(params.model);
    proxy = await serveOpenCodeModel(model, params.signal, {
      modelWatch,
      holdOutages: turnWaitsForModel(params),
      onOutage: (outage) => params.callbacks?.onModelOutage?.(outage),
      onKeyFailover: (change) => params.callbacks?.onApiKeyFailover?.(change),
      onServedModelChange: ({ from, to }) => {
        params.callbacks?.onServedModelChange?.({ from, to: to.id });
        // The card follows the server, so the next turn starts on the new model.
        void adoptServedModel(params.model, to).catch(() => false);
      },
      onUpstream: availability,
      // The level goes on in the session's requests no more; say which it was.
      onThinkingRefused: () =>
        params.callbacks?.onThinkingFallback?.({ level: params.effort ?? null }),
    });
    server = await startOpenCodeServer({
      config: buildOpenCodeConfig({
        model: proxy.model,
        thinking,
        maxSteps: params.maxSteps,
        nativeCoding: params.nativeCoding ?? false,
        mcp: bridge,
      }),
      agentPrompt: openCodeAgentPrompt(params),
      cwd: params.nativeCoding ? params.cwd : undefined,
      toolEnv: params.nativeCoding ? params.toolEnv : undefined,
      bashTimeoutMs: params.bashTimeoutMs,
      signal: params.signal,
    });
    return await runOpenCodeSession(server, model.id, { ...params, modelWatch }, gate);
  } catch (error) {
    if (params.signal?.aborted) return { finalText: "", steps: 0, stopReason: "aborted" };
    // The system ending OpenCode outranks whatever its last request saw.
    const lost = server ? await lostRuntime(server, error) : null;
    if (lost) throw lost;
    // The proxy saw what OpenCode only reports as a status: a refused
    // connection, an overload streamed after a 200, every key rate-limited.
    const seen = proxy?.lastUnavailability();
    throw seen ? markModelUnavailable(error, seen) : error;
  } finally {
    gate.close();
    await server?.close();
    await proxy?.close();
    await bridge?.close();
  }
}

/** How long a turn that lost its connection to OpenCode waits to hear whether OpenCode died. */
export const RUNTIME_EXIT_GRACE_MS = 2_000;

/**
 * The system's kill of OpenCode, when that is what ended the turn. A dying
 * OpenCode drops the turn's connections a moment before its exit is reported,
 * so the turn can fail first on its activity stream or a request. Waiting that
 * moment lets the failure name what ended the work, rather than a socket.
 */
export async function lostRuntime(
  server: Pick<OpenCodeServer, "exited">,
  error: unknown,
): Promise<OpenCodeRuntimeLostError | null> {
  if (error instanceof OpenCodeRuntimeLostError) return error;
  if (!lostConnection(error)) return null;
  const grace = new AbortController();
  try {
    const exit = await Promise.race([
      server.exited.then(
        () => null,
        (reason: unknown) => reason,
      ),
      delay(RUNTIME_EXIT_GRACE_MS, null, { signal: grace.signal }).catch(() => null),
    ]);
    return exit instanceof OpenCodeRuntimeLostError ? exit : null;
  } finally {
    grace.abort();
  }
}

/** Whether a turn's error is a connection to OpenCode giving way, anywhere in its causes. */
function lostConnection(error: unknown): boolean {
  let current = error;
  for (let depth = 0; current && typeof current === "object" && depth < 5; depth++) {
    const record = current as { name?: unknown; message?: unknown; code?: unknown; cause?: unknown };
    const words = [record.name, record.message, record.code]
      .filter((value): value is string => typeof value === "string")
      .join(" ");
    if (
      /opencode's activity (connection|stream)|fetch failed|socket|other side closed|econnreset|econnrefused|epipe|und_err_/i.test(
        words,
      )
    )
      return true;
    current = record.cause;
  }
  return false;
}

export async function runOpenCodeSession(
  server: OpenCodeServer,
  modelId: string,
  params: OpenCodeTurnParams,
  toolGate?: OpenCodeToolGate,
): Promise<OpenCodeTurnResult> {
  // The prompt response spans the entire session, including tool work. Its
  // deadline belongs to the caller, not undici's shorter response timeout.
  const dispatcher = new Agent({ pipelining: 0, headersTimeout: 0, bodyTimeout: 0 });
  const localFetch: typeof fetch = (input, init) => {
    const options = { ...init, dispatcher, redirect: "error" as const };
    return fetch(input, options);
  };
  const client = createOpencodeClient({
    baseUrl: server.url,
    directory: server.directory,
    headers: { Authorization: server.authorization },
    throwOnError: true,
    fetch: localFetch,
  });
  try {
    return await runOpenCodeSessionWithClient(server, modelId, params, toolGate, client);
  } finally {
    await dispatcher.destroy();
  }
}

async function runOpenCodeSessionWithClient(
  server: OpenCodeServer,
  modelId: string,
  params: OpenCodeTurnParams,
  toolGate: OpenCodeToolGate | undefined,
  client: ReturnType<typeof createOpencodeClient>,
): Promise<OpenCodeTurnResult> {
  const providerID = openCodeProviderId(params.model.provider);
  if (providerID === "openai") {
    const catalog = await Promise.race([
      client.provider.list({}, { signal: params.signal }),
      server.exited,
    ]);
    const registered = catalog.data?.all.find((provider) => provider.id === providerID)?.models[
      modelId
    ];
    if (!registered) throw new Error("OpenCode could not resolve the configured OpenAI model.");
    // Global config belongs to the disposable server HOME. Never use the
    // directory config endpoint, which could write into the employee cwd.
    await updateOpenCodeGlobalConfig(
      client,
      server,
      {
        provider: {
          [providerID]: {
            models: {
              [modelId]: {
                limit: openCodeModelLimits(registered.limit, params.model.contextWindow),
              },
            },
          },
        },
      },
      params.signal,
    );
  }
  const created = await client.session.create(
    { title: "Genosyn AI Employee", agent: OPENCODE_AGENT },
    { signal: params.signal },
  );
  if (!created.data) throw new Error("OpenCode did not create a session.");
  const sessionID = created.data.id;
  const events = new OpenCodeEvents(
    sessionID,
    params.callbacks,
    params.model.contextWindow,
    (part) => toolGate?.observe(part),
    (active) => params.modelWatch?.setCompacting(active),
  );
  const streamController = new AbortController();
  const promptController = new AbortController();
  let limited = false;
  let stopping: Promise<void> | undefined;
  const stop = () =>
    (stopping ??= (async () => {
      await client.session
        .abort({ sessionID }, { signal: AbortSignal.timeout(5000) })
        .catch(() => {});
      promptController.abort();
    })());
  let connectedResolve!: () => void;
  const connected = new Promise<void>((resolve) => {
    connectedResolve = resolve;
  });
  const abort = () => {
    void stop();
    streamController.abort();
    connectedResolve();
  };
  params.signal?.addEventListener("abort", abort, { once: true });
  let streamError: Error | undefined;
  let listen = Promise.resolve();
  const controlSignal = () =>
    AbortSignal.any([streamController.signal, AbortSignal.timeout(10_000)]);
  async function handlePermission(event: Event): Promise<void> {
    if (event.type === "permission.asked" && event.properties.sessionID === sessionID) {
      let denial = params.signal?.aborted
        ? "The turn has ended."
        : !params.nativeCoding || !OPENCODE_NATIVE_PERMISSIONS.includes(event.properties.permission)
          ? "This native tool is unavailable for this work surface."
          : await waitForNativeAuthorization(
              params.authorizePrivilegedToolCall,
              streamController.signal,
            );
      if (params.signal?.aborted) denial = "The turn has ended.";
      await client.permission.reply(
        {
          requestID: event.properties.id,
          reply: denial ? "reject" : "once",
          ...(denial ? { message: denial } : {}),
        },
        { signal: controlSignal() },
      );
    } else if (event.type === "question.asked" && event.properties.sessionID === sessionID) {
      await client.question.reject({ requestID: event.properties.id }, { signal: controlSignal() });
    }
  }

  try {
    if (params.signal?.aborted) abort();
    const subscription = await client.event.subscribe(
      {},
      {
        signal: streamController.signal,
        sseMaxRetryAttempts: 0,
        onSseError: (error) => {
          if (!streamController.signal.aborted) streamError = openCodeActivityError(error);
        },
      },
    );
    listen = (async () => {
      for await (const event of subscription.stream) {
        if (event.type === "server.connected") connectedResolve();
        events.accept(event);
        await handlePermission(event);
        if (
          params.maxSteps !== null &&
          events.steps >= params.maxSteps &&
          !["end_turn", "stop"].includes(events.stopReason)
        ) {
          limited = true;
          await stop();
        }
      }
      if (!streamController.signal.aborted)
        throw (
          streamError ?? new Error("OpenCode's activity stream ended before the turn finished.")
        );
    })().catch((error: unknown) => {
      if (streamController.signal.aborted) return;
      streamError =
        error instanceof Error ? error : new Error("OpenCode's activity stream failed.");
      promptController.abort();
      connectedResolve();
    });

    await Promise.race([
      connected,
      server.exited,
      new Promise<never>((_resolve, reject) => {
        const timer = setTimeout(
          () => reject(new Error("OpenCode's activity stream did not connect.")),
          10_000,
        );
        void connected.finally(() => clearTimeout(timer));
      }),
    ]);
    if (streamError) throw streamError;
    if (params.signal?.aborted) return { finalText: "", steps: 0, stopReason: "aborted" };
    // A server started with the agent prompt already sends the system prompt
    // with every request; sending it again here would say it twice.
    const system = server.agentPrompt ? undefined : openCodeSystemPrompt(params);
    const prompt = async (parts: Array<TextPartInput | FilePartInput>): Promise<void> => {
      const response = await Promise.race([
        client.session
          .prompt(
            {
              sessionID,
              agent: OPENCODE_AGENT,
              model: { providerID, modelID: modelId },
              ...(system === undefined ? {} : { system }),
              parts,
            },
            { signal: promptController.signal },
          )
          .catch((error: unknown) =>
            recoverOpenCodePrompt({
              session: client.session,
              sessionID,
              error,
              signal: params.signal
                ? AbortSignal.any([params.signal, promptController.signal])
                : promptController.signal,
              callbacks: params.callbacks,
            }),
          ),
        server.exited,
      ]);
      if (response.data) {
        events.accept({
          id: "final",
          type: "message.updated",
          properties: { sessionID, info: response.data.info },
        });
        for (const part of response.data.parts) events.part(part);
      }
      if (streamError) throw streamError;
      if (events.error) throw events.error;
    };
    await prompt(openCodePromptParts(params.messages));
    const stoppedSilently = () =>
      params.maxSteps === null &&
      !limited &&
      !params.signal?.aborted &&
      events.stopReason === "end_turn" &&
      !events.finalText.trim();
    for (let nudge = 0; nudge < SILENT_STOP_NUDGES && stoppedSilently(); nudge++) {
      params.callbacks?.onSilentStop?.();
      await prompt([{ type: "text", text: SILENT_STOP_NUDGE }]);
    }
    return {
      finalText: events.finalText,
      steps: events.steps,
      stopReason: limited ? "max_steps" : params.signal?.aborted ? "aborted" : events.stopReason,
    };
  } catch (error) {
    if (limited || params.signal?.aborted)
      return {
        finalText: events.finalText,
        steps: events.steps,
        stopReason: limited ? "max_steps" : "aborted",
      };
    throw streamError ?? events.error ?? error;
  } finally {
    params.signal?.removeEventListener("abort", abort);
    streamController.abort();
    promptController.abort();
    await listen;
    // A recovery wait can stop before the asynchronous session abort reaches
    // OpenCode. Keep its HTTP dispatcher alive until that bounded request ends.
    await stopping;
  }
}

/** Stop waiting on authority when the session ends; a late result cannot grant a tool. */
async function waitForNativeAuthorization(
  authorize: PrivilegedToolCallAuthorizer | undefined,
  signal: AbortSignal,
): Promise<string | null> {
  signal.throwIfAborted();
  if (!authorize) return null;
  return new Promise<string | null>((resolve, reject) => {
    const abort = () => {
      signal.removeEventListener("abort", abort);
      reject(signal.reason);
    };
    signal.addEventListener("abort", abort, { once: true });
    // The authority lookup may finish later. Observe both outcomes without
    // continuing the permission reply or blocking the session's cleanup.
    void Promise.resolve()
      .then(() => {
        signal.throwIfAborted();
        return authorize();
      })
      .then(
        (denial) => {
          signal.removeEventListener("abort", abort);
          resolve(denial);
        },
        (error: unknown) => {
          signal.removeEventListener("abort", abort);
          reject(error);
        },
      );
    if (signal.aborted) abort();
  });
}
