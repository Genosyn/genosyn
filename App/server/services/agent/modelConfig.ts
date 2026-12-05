import type { AIModel } from "../../db/entities/AIModel.js";
import { assertSafeOutboundUrl } from "../../lib/outboundUrl.js";
import { readCustomEndpoint } from "../customEndpoint.js";
import { readApiKeys } from "../modelApiKeys.js";
import { apiKeyRingFor, type ApiKeyRing } from "./apiKeyRing.js";
import {
  CHATGPT_CONTEXT_WINDOW,
  chatgptEndpoints,
  openChatgptSession,
  type ChatgptSession,
} from "./chatgptSession.js";

/**
 * Response ceiling for a custom endpoint whose context window is known. Open
 * reasoning models think before every tool call, and a hard step on a 27B
 * model can spend well over 8K tokens doing so; a response cut off at the
 * ceiling ends the turn with nothing done. A quarter of the window still
 * bounds it, so the prompt keeps most of the context. An unknown window keeps
 * the old 8K, since a server with a small window rejects a larger request.
 */
export const CUSTOM_MODEL_OUTPUT_LIMIT = 32_768;

/**
 * How long a custom endpoint may take to start answering, and between the
 * parts of an answer. Node's fetch gives up after five minutes. A busy
 * self-hosted server queues requests and reads a long conversation at a few
 * thousand tokens a second, so it can need longer than that: on 2026-10-02 a
 * saturated vLLM took over five minutes to answer Routine steps, and each
 * retry threw away the prompt it had nearly read and queued it again. A server
 * that has stopped is still caught, by the outage hold in `modelProxy.ts` or
 * by the Run's time limit.
 */
export const SELF_HOSTED_RESPONSE_WAIT_MS = 15 * 60_000;

/** The AI Model a turn talks to, with its credentials, as the model proxy reads it. */
export type TurnModel = {
  id: string;
  provider: "anthropic" | "openai" | "custom";
  apiKey: string;
  baseURL?: string;
  contextWindow: number | null;
  /**
   * An API-key AI Model's keys as the ring the model proxy sends from
   * (`apiKeyRing.ts`) — for a turn, a session that opened on the key whose
   * turn it was; `apiKey` is that key. Only the proxy reads it, and the model
   * it hands the harness has none.
   */
  keys?: ApiKeyRing;
  /**
   * A ChatGPT sign-in's session, for a subscription AI Model: the proxy sends
   * its requests to ChatGPT's Codex backend with it, refreshing it as it goes
   * (`chatgptSession.ts`). Only the proxy reads it, like `keys`.
   */
  chatgpt?: ChatgptSession;
};

/**
 * Credentials come from the AI Model row, never the host's provider profiles.
 * An API-key model's turn is a session in its key pool: it opens on the next
 * key in turn. `keySession: false` — a connection test — takes no turn and
 * starts on the first key that isn't resting. A subscription model's turn
 * opens its ChatGPT sign-in.
 */
export async function resolveTurnModel(
  model: AIModel,
  options: { keySession?: boolean; chatgpt?: ChatgptSession } = {},
): Promise<TurnModel> {
  if (model.authMode === "subscription") {
    // Signing in names the workspace's default model in place of "auto"
    // (`codexSubscription.ts`), so only a row that never finished connecting
    // still says it — and ChatGPT knows no model by that name.
    if (model.model === "auto") {
      throw new Error(
        "This AI Model has no ChatGPT model chosen yet. Open its settings and sign in with ChatGPT, or choose a model.",
      );
    }
    // Read once the model's lock is held (`runHarnessTurn`), so the turn starts
    // on the tokens the last one left — unless a sign-in being tested is given.
    const session = options.chatgpt ?? (await openChatgptSession(model.id));
    return {
      id: model.model,
      provider: "openai",
      apiKey: "",
      baseURL: chatgptEndpoints.backend,
      contextWindow: model.contextWindow ?? CHATGPT_CONTEXT_WINDOW,
      chatgpt: session,
    };
  }
  if (model.provider === "custom") {
    const cfg = readCustomEndpoint(model);
    if (!cfg) throw new Error("Custom endpoint is not fully configured. Re-enter its base URL.");
    await assertSafeOutboundUrl(cfg.baseURL);
    return {
      id: cfg.modelId,
      provider: "custom",
      apiKey: cfg.apiKey ?? "",
      baseURL: cfg.baseURL.trim().replace(/\/+$/, ""),
      contextWindow: model.contextWindow,
    };
  }
  if (model.authMode !== "apikey") throw new Error("This AI Model requires an API key.");
  if (readApiKeys(model.configJson).length === 0)
    throw new Error("No API key is set for this AI Model.");
  // A key that no longer decrypts is left out of the pool; only none
  // decrypting fails.
  const keys = await apiKeyRingFor(model, { session: options.keySession ?? true });
  if (!keys) throw new Error("The stored AI Model API key could not be decrypted.");
  return {
    id: model.model,
    provider: model.provider,
    apiKey: keys.attemptOrder()[0].apiKey,
    contextWindow: model.contextWindow,
    keys,
  };
}
