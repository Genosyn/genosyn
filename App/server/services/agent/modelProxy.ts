import { createServer } from "node:http";
import { randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { Readable } from "node:stream";
import type { ReadableStream } from "node:stream/web";
import { setTimeout as sleep } from "node:timers/promises";
import { SELF_HOSTED_RESPONSE_WAIT_MS, type TurnModel } from "./modelConfig.js";
import { ChatgptSignInError, type ChatgptAuthorization } from "./chatgptSession.js";
import {
  classifyKeyRefusal,
  surfacedRefusal,
  type ApiKeyFailover,
  type ApiKeyRing,
  type KeyRefusal,
} from "./apiKeyRing.js";
import {
  classifyModelResponse,
  classifyModelTransportError,
  modelUnavailability,
  StreamedErrorScanner,
  type ModelUnavailability,
} from "./modelOutage.js";
import type { ModelOutage } from "./types.js";
import type { ModelRequestWatch, ModelTurnWatch } from "./modelStream.js";
import { endpointAnswers } from "../modelAvailabilityProbe.js";
import { outboundAgent } from "../outboundNetworkPolicy.js";
import { listServedModels, type ServedModel } from "../servedModels.js";

const MAX_REQUEST_BYTES = 64 * 1024 * 1024;

/**
 * How long one forwarded request waits for a self-hosted model server that has
 * stopped answering. The wait ends with a 503 asking for an immediate retry,
 * which the harness makes (`MAX_RETRIES` in `harness/turn.ts`), and the retry
 * waits again. With the harness's five retries, a work turn rides out an
 * outage of about 25 minutes.
 */
export const OUTAGE_HOLD_MS = 4 * 60_000;
/** How often a held request asks whether the server answers again. */
export const OUTAGE_PROBE_MS = 5_000;
/** Statuses a gateway in front of a stopped model server answers with. */
const OUTAGE_STATUSES = new Set([502, 503, 504]);

/**
 * Send one request to a self-hosted model server, waiting while the server is
 * down. A refused or broken connection, or a gateway error while the server's
 * model list does not answer either, holds the request: the server is asked
 * again every few seconds and the request is sent again once it answers. Any
 * other response — including an error from a server that still answers —
 * returns at once, because waiting would not change it. Returns null when the
 * server has not answered within `holdMs`.
 */
export async function sendThroughOutage(args: {
  send: () => Promise<Response>;
  answers: () => Promise<boolean>;
  signal: AbortSignal;
  holdMs?: number;
  probeMs?: number;
  /** The request is being held; `failure` is what sent it there. */
  onWait?: (failure: { status: number | null; error: unknown }) => void;
}): Promise<Response | null> {
  const holdMs = args.holdMs ?? OUTAGE_HOLD_MS;
  const probeMs = args.probeMs ?? OUTAGE_PROBE_MS;
  const started = Date.now();
  for (;;) {
    let response: Response | null = null;
    let failure: unknown = null;
    try {
      response = await args.send();
    } catch (error) {
      if (args.signal.aborted) throw error;
      failure = error;
    }
    if (response && !OUTAGE_STATUSES.has(response.status)) return response;
    if (response && (await args.answers())) return response;
    await response?.body?.cancel().catch(() => {});
    args.onWait?.({ status: response?.status ?? null, error: failure });
    for (;;) {
      if (Date.now() - started >= holdMs) return null;
      await sleep(probeMs, undefined, { signal: args.signal });
      if (await args.answers()) break;
    }
  }
}

/** The one model a server serves, when it is not `current`; null otherwise. */
async function soleOtherServedModel(
  baseURL: string,
  apiKey: string,
  current: string,
): Promise<ServedModel | null> {
  try {
    const served = await listServedModels(baseURL, apiKey);
    return served.length === 1 && served[0].id !== current ? served[0] : null;
  } catch {
    return null;
  }
}

/** The request body with its model replaced; unreadable bodies are sent as they are. */
function withModel(body: Buffer<ArrayBuffer>, id: string): Buffer<ArrayBuffer> {
  try {
    return Buffer.from(JSON.stringify({ ...(JSON.parse(body.toString()) as object), model: id }));
  } catch {
    return body;
  }
}

/**
 * A Claude request that ends on the user's turn, or null when it already does.
 * Claude Opus 4.6, Sonnet 4.6 and every later model reject a request that ends
 * on an assistant message — a prefill — with a 400. The harness ends every
 * request on a user message, tool results included; this guard covers one
 * that would not. A text-only trailing assistant message is sent as a user
 * message instead, which every Claude model accepts. One with tool calls is
 * left alone: only an assistant may make those.
 */
export function endOnUserTurn(request: Record<string, unknown>): Record<string, unknown> | null {
  const messages = request.messages;
  if (!Array.isArray(messages)) return null;
  const last = messages.at(-1) as { role?: unknown; content?: unknown } | undefined;
  if (last?.role !== "assistant") return null;
  const textOnly =
    typeof last.content === "string" ||
    (Array.isArray(last.content) &&
      last.content.length > 0 &&
      last.content.every((block) => (block as { type?: unknown } | null)?.type === "text"));
  if (!textOnly) return null;
  return { ...request, messages: [...messages.slice(0, -1), { ...last, role: "user" }] };
}

/**
 * The request without the thinking parameters a turn's thinking level added
 * (`thinkingParams.ts`), or null when it carries none:
 *
 *   - Claude: `thinking` and `output_config.effort`, giving back the room a
 *     thinking budget added to `max_tokens`;
 *   - OpenAI: `reasoning`, and the encrypted reasoning it asked to keep;
 *   - a custom endpoint: `reasoning_effort`.
 */
export function withoutThinking(
  provider: TurnModel["provider"],
  request: Record<string, unknown>,
): Record<string, unknown> | null {
  const next: Record<string, unknown> = { ...request };
  let changed = false;
  if (provider === "anthropic") {
    const thinking = next.thinking as { type?: unknown; budget_tokens?: unknown } | undefined;
    if (thinking !== undefined) {
      delete next.thinking;
      changed = true;
      const budget = thinking?.type === "enabled" ? Number(thinking.budget_tokens) : 0;
      const maxTokens = Number(next.max_tokens);
      if (budget > 0 && Number.isFinite(maxTokens) && maxTokens > budget) {
        next.max_tokens = maxTokens - budget;
      }
    }
    const output = next.output_config;
    if (output && typeof output === "object" && "effort" in output) {
      const rest = { ...(output as Record<string, unknown>) };
      delete rest.effort;
      if (Object.keys(rest).length > 0) next.output_config = rest;
      else delete next.output_config;
      changed = true;
    }
  } else if (provider === "openai") {
    if (next.reasoning !== undefined) {
      delete next.reasoning;
      changed = true;
      if (Array.isArray(next.include)) {
        const include = next.include.filter(
          (entry) => typeof entry !== "string" || !entry.startsWith("reasoning."),
        );
        if (include.length > 0) next.include = include;
        else delete next.include;
      }
    }
  } else {
    for (const field of ["reasoning_effort", "reasoning"]) {
      if (next[field] !== undefined) {
        delete next[field];
        changed = true;
      }
    }
  }
  return changed ? next : null;
}

/**
 * A Responses API request as ChatGPT's Codex backend takes it: nothing stored
 * and always streamed, with no reply ceiling (it refuses `max_output_tokens`),
 * the reasoning handed back encrypted so the next request can carry it, and a
 * prompt-cache key that keeps one turn's requests on the same cache.
 */
export function forChatgptBackend(
  request: Record<string, unknown>,
  cacheKey: string,
): Record<string, unknown> {
  const next: Record<string, unknown> = { ...request, store: false, stream: true };
  delete next.max_output_tokens;
  const include = Array.isArray(next.include)
    ? next.include.filter((entry): entry is string => typeof entry === "string")
    : [];
  if (!include.includes("reasoning.encrypted_content")) include.push("reasoning.encrypted_content");
  next.include = include;
  if (typeof next.prompt_cache_key !== "string") next.prompt_cache_key = cacheKey;
  return next;
}

/**
 * Whether a provider's error is about the thinking parameters: a 400 or 422
 * that names them. An older or self-hosted model refuses a reasoning effort
 * it does not take, a Claude model refuses a thinking mode it does not have,
 * and a strict gateway refuses a field it does not know ("Extra inputs are not
 * permitted", with the field's name). Anything else about the request — an
 * OpenAI reasoning item replayed out of order included — is left to fail as
 * it did.
 */
export function refusesThinking(
  provider: TurnModel["provider"],
  status: number,
  body: string,
): boolean {
  if (status !== 400 && status !== 422) return false;
  const text = body.toLowerCase();
  if (provider === "anthropic") return /thinking|effort|budget_tokens|output_config/.test(text);
  if (provider === "openai") {
    return /reasoning\.(?:effort|summary)|reasoning_effort|"param":\s*"reasoning"/.test(text);
  }
  return /reasoning_effort/.test(text);
}

/**
 * What one request sent on an AI Model's API keys came back with. A key
 * refused and the service failing are kept apart: `refused` is about the
 * keys — every one of them was turned away, for reasons that belong to the
 * keys — while `error` is the provider answering about the request or the
 * service itself (a bad request, an unknown model, a 5xx or 529), which no
 * other key would change.
 */
export type KeyRingOutcome =
  /** An answer to stream on, its body still unread. */
  | { kind: "response"; response: Response }
  /** The provider answered about the request or the service: sent on as it is, already read. */
  | { kind: "error"; status: number; headers: Headers; body: string }
  /** Every key was refused: the refusal {@link surfacedRefusal} picks, already read. */
  | { kind: "refused"; refusal: KeyRefusal; status: number; headers: Headers; body: string };

/**
 * Send one model request on the session's API key (see `apiKeyRing.ts`).
 * When the provider refuses the key itself, the key rests and the very same
 * request goes out on the next key in turn; any other answer — success, or an
 * error about the request or the service — ends it there, and the session
 * stays on the key that gave it.
 *
 * Nothing reaches the caller until the outcome is settled: a success comes
 * back with its body unread, for the caller to stream, so a request only ever
 * moves to another key before the first byte of a reply has been sent on.
 * When every key is refused, the outcome is the provider's own refusal that
 * {@link surfacedRefusal} picks.
 */
export async function sendOnKeyRing(args: {
  ring: ApiKeyRing;
  send: (apiKey: string) => Promise<Response>;
  onFailover?: (change: ApiKeyFailover, refusedKeyId: string) => void;
}): Promise<KeyRingOutcome> {
  const order = args.ring.attemptOrder();
  const refused: Array<{ refusal: KeyRefusal; status: number; headers: Headers; body: string }> =
    [];
  for (const [index, key] of order.entries()) {
    const response = await args.send(key.apiKey);
    if (response.status < 400) {
      // Health is saved in the background; the reply streams on at once.
      void args.ring.succeeded(key);
      return { kind: "response", response };
    }
    const body = await response.text();
    const refusal = classifyKeyRefusal({
      status: response.status,
      body,
      headers: response.headers,
    });
    if (!refusal) {
      // About the request or the service, not the key: another key would get
      // the same answer, and this one is still good for the session.
      args.ring.answered(key);
      return { kind: "error", status: response.status, headers: response.headers, body };
    }
    void args.ring.refused(key, refusal);
    refused.push({ refusal, status: response.status, headers: response.headers, body });
    const next = order[index + 1];
    if (next)
      args.onFailover?.(
        { from: key.preview, to: next.preview, status: response.status, kind: refusal.kind },
        key.id,
      );
  }
  const surfaced = surfacedRefusal(refused);
  return {
    kind: "refused",
    refusal: surfaced.refusal,
    status: surfaced.status,
    headers: surfaced.headers,
    body: surfaced.body,
  };
}

/**
 * What one request's answer from the AI Model's service showed:
 *   - `answered`    — it answered (a streamed answer, once it ended cleanly);
 *   - `rejected`    — it answered about this request or the keys — a bad
 *                     request, an unknown model, every key refused — which is
 *                     not an outage;
 *   - `unavailable` — no answer, a server error, an overload, or every key
 *                     rate-limited (`modelOutage.ts`).
 */
export type UpstreamOutcome =
  | { kind: "answered" }
  | { kind: "rejected" }
  | { kind: "unavailable"; unavailability: ModelUnavailability };

/** A provider answer's headers for a body Genosyn has already read and decoded. */
function readHeaders(headers: Headers): Headers {
  const kept = new Headers(headers);
  kept.delete("content-encoding");
  kept.delete("content-length");
  return kept;
}

/** The headers of a provider's answer that the harness is told about. */
function forwardedHeaders(headers: Headers): Record<string, string> {
  const forwarded: Record<string, string> = {
    "Content-Type": headers.get("content-type") ?? "application/json",
  };
  for (const name of ["retry-after", "retry-after-ms"]) {
    const value = headers.get(name);
    if (value) forwarded[name] = value;
  }
  return forwarded;
}

/**
 * Forward one turn's provider wire traffic. Genosyn's harness
 * (`harness/turn.ts`) builds each request and runs the model loop; this
 * endpoint authenticates its requests with a per-turn token and forwards the
 * bytes with the real key, so no request the harness builds carries one.
 *
 * An API-key AI Model's requests go out on its key ring — one session, on the
 * key whose turn it was: a key the provider refuses — invalid, forbidden, out
 * of credit, rate-limited — hands the same request to the next key before
 * anything reaches the harness, and the session carries on there (see
 * `sendOnKeyRing`). `onKeyFailover` hears each such move once per key and
 * turn, by preview; every key is redacted from what the provider says back.
 *
 * With `holdOutages`, a request to a self-hosted (custom) endpoint waits while
 * that server is down instead of failing: a model server restarting for an
 * upgrade or after a crash would otherwise end every Run working on it.
 *
 * A custom endpoint that answers 404 for the model, while serving exactly one
 * other model, has been restarted with that model; every turn moves to it
 * rather than failing on the old id (see `services/servedModels.ts`).
 *
 * A Claude request that would end on an assistant message is sent ending on
 * the user's turn instead (see `endOnUserTurn`).
 *
 * A subscription AI Model's requests go to ChatGPT's Codex backend on its
 * ChatGPT sign-in (`model.chatgpt`, `chatgptSession.ts`): each carries the
 * session's access token and account, refreshed when it is about to expire,
 * and one the backend refuses is refreshed once and sent again. The request is
 * reshaped the way that backend takes it (see `forChatgptBackend`).
 *
 * Every answer from the AI Model's service is classified as it passes
 * (`modelOutage.ts`) and reported through `onUpstream`: the model answered, it
 * answered about this request or this key, or it is **unavailable** — no
 * connection, a server error, an overload, every key rate-limited, or an error
 * event in the middle of a streamed answer. That is how the AI Model's
 * availability (`services/modelAvailability.ts`) learns from every request any
 * turn sends, and `lastUnavailability()` tells the turn whether the failure it
 * ended on was the service's.
 *
 * A request the AI Model refuses for the turn's thinking parameters — a level
 * it does not take, a thinking mode it lacks — goes out once more without
 * them, and the rest of the session goes without them too; `onThinkingRefused`
 * hears it once, so the chat can say the reply ran at the model's default
 * (see `withoutThinking`, `refusesThinking`).
 *
 * Every byte of an answer also passes `modelWatch` (`modelStream.ts`), which is
 * how a turn can say what the AI Model is doing between the finished pieces
 * the harness reports. It reads counts and tool names, and keeps no words.
 */
export async function serveModelProxy(
  model: TurnModel,
  signal?: AbortSignal,
  options: {
    holdOutages?: boolean;
    onOutage?: (outage: ModelOutage) => void;
    onServedModelChange?: (change: { from: string; to: ServedModel }) => void;
    onKeyFailover?: (change: ApiKeyFailover) => void;
    /** Each answer the service gave, classified; see {@link UpstreamOutcome}. */
    onUpstream?: (outcome: UpstreamOutcome) => void;
    /** Heard once, when the AI Model refused the turn's thinking parameters. */
    onThinkingRefused?: (refusal: { status: number }) => void;
    /** Hears each request go out and everything its answer's stream says. */
    modelWatch?: ModelTurnWatch;
    holdMs?: number;
    probeMs?: number;
    /** Tests only: overrides SELF_HOSTED_RESPONSE_WAIT_MS. */
    responseWaitMs?: number;
  } = {},
): Promise<{
  model: TurnModel;
  /** The unavailability the service's latest answer showed, if it was one. */
  lastUnavailability(): ModelUnavailability | null;
  close(): Promise<void>;
}> {
  const token = randomBytes(32).toString("hex");
  const expected = Buffer.from(token);
  const controllers = new Set<AbortController>();
  const holdOutages = options.holdOutages === true && model.provider === "custom";
  const chatgpt = model.chatgpt;
  // One turn is one ChatGPT session: its requests share an id and a prompt cache.
  const chatgptSessionId = chatgpt ? randomUUID() : null;
  // The harness sends one model request at a time, and a held request is
  // retried as a new one, so the outage is tracked across requests.
  let outageSince: number | null = null;
  let last: UpstreamOutcome | null = null;
  const report = (outcome: UpstreamOutcome) => {
    last = outcome;
    try {
      options.onUpstream?.(outcome);
    } catch {
      // Availability bookkeeping never breaks a request.
    }
  };
  const reportResponse = (status: number, body: string | null, headers: Headers | null) => {
    if (status < 400) return report({ kind: "answered" });
    const unavailability = classifyModelResponse({ status, body, headers });
    report(unavailability ? { kind: "unavailable", unavailability } : { kind: "rejected" });
  };
  // The model the server serves now, once it no longer serves `model.id`.
  let servedId: string | null = null;
  // Set once the AI Model refused the turn's thinking parameters.
  let thinkingRefused = false;
  // Each refused key is reported once a turn, however many requests it fails.
  const reportedFailovers = new Set<string>();
  const reportFailover = (change: ApiKeyFailover, refusedKeyId: string) => {
    if (reportedFailovers.has(refusedKeyId)) return;
    reportedFailovers.add(refusedKeyId);
    options.onKeyFailover?.(change);
  };
  // A self-hosted server may take longer than undici's five minutes to start
  // answering (see SELF_HOSTED_RESPONSE_WAIT_MS); hosted APIs keep the default.
  const dispatcher =
    model.provider === "custom"
      ? outboundAgent({
          pipelining: 0,
          headersTimeout: options.responseWaitMs ?? SELF_HOSTED_RESPONSE_WAIT_MS,
          bodyTimeout: options.responseWaitMs ?? SELF_HOSTED_RESPONSE_WAIT_MS,
        })
      : undefined;
  const upstreamBase =
    model.baseURL ??
    (model.provider === "anthropic" ? "https://api.anthropic.com/v1" : "https://api.openai.com/v1");
  const endpoint =
    model.provider === "anthropic"
      ? "/messages"
      : model.provider === "openai"
        ? "/responses"
        : "/chat/completions";
  const http = createServer((req, res) => {
    const suppliedKey =
      model.provider === "anthropic"
        ? req.headers["x-api-key"]
        : req.headers.authorization?.replace(/^Bearer /, "");
    const supplied = Buffer.from(typeof suppliedKey === "string" ? suppliedKey : "");
    if (supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) {
      res.writeHead(401).end();
      return;
    }
    if (req.method !== "POST" || req.url !== endpoint) {
      res.writeHead(404).end();
      return;
    }
    if (signal?.aborted) {
      res.writeHead(409).end();
      return;
    }
    const controller = new AbortController();
    controllers.add(controller);
    const abort = () => controller.abort();
    signal?.addEventListener("abort", abort, { once: true });
    res.once("close", abort);
    let watched: ModelRequestWatch | undefined;
    void (async () => {
      const chunks: Buffer[] = [];
      let bytes = 0;
      for await (const chunk of req) {
        const buffer = Buffer.from(chunk);
        bytes += buffer.length;
        if (bytes > MAX_REQUEST_BYTES) {
          res.writeHead(413).end();
          return;
        }
        chunks.push(buffer);
      }
      const body = Buffer.concat(chunks);
      let request: Record<string, unknown>;
      let requestedModel: unknown;
      try {
        request = JSON.parse(body.toString()) as Record<string, unknown>;
        requestedModel = request.model;
      } catch {
        res.writeHead(400).end();
        return;
      }
      if (requestedModel !== model.id) {
        res.writeHead(403).end();
        return;
      }
      const headers: Record<string, string> = { "Content-Type": "application/json" };
      if (chatgpt && chatgptSessionId) {
        headers.Accept = "text/event-stream";
        headers.originator = "genosyn";
        headers.session_id = chatgptSessionId;
        headers["User-Agent"] = `genosyn/${process.env.APP_VERSION || "dev"}`;
      }
      if (model.provider === "anthropic") {
        headers["anthropic-version"] =
          typeof req.headers["anthropic-version"] === "string"
            ? req.headers["anthropic-version"]
            : "2023-06-01";
        if (typeof req.headers["anthropic-beta"] === "string")
          headers["anthropic-beta"] = req.headers["anthropic-beta"];
      }
      watched = options.modelWatch?.begin();
      // The ChatGPT sign-in's token and account the next request goes out with.
      let signedIn: ChatgptAuthorization | null = null;
      const withKey = (apiKey: string): Record<string, string> =>
        model.provider === "anthropic"
          ? { ...headers, "x-api-key": apiKey }
          : apiKey
            ? {
                ...headers,
                Authorization: `Bearer ${apiKey}`,
                ...(signedIn?.accountId ? { "ChatGPT-Account-Id": signedIn.accountId } : {}),
              }
            : headers;
      const userTurn = model.provider === "anthropic" ? endOnUserTurn(request) : null;
      const shaped =
        chatgpt && chatgptSessionId
          ? forChatgptBackend(userTurn ?? request, chatgptSessionId)
          : (userTurn ?? request);
      // Once the AI Model refused the turn's thinking parameters, the rest of
      // the session goes without them.
      const unthought = thinkingRefused ? withoutThinking(model.provider, shaped) : null;
      const sent =
        userTurn || unthought || chatgpt ? Buffer.from(JSON.stringify(unthought ?? shaped)) : body;
      let outgoing = servedId ? withModel(sent, servedId) : sent;
      const post = (apiKey: string) => {
        const init = {
          method: "POST",
          headers: withKey(apiKey),
          body: outgoing,
          signal: controller.signal,
          redirect: "manual" as const,
          ...(dispatcher ? { dispatcher } : {}),
        };
        return fetch(`${upstreamBase}${endpoint}`, init);
      };
      // A request refused for its thinking parameters goes out once more
      // without them, before any reply reaches the harness, and the turn
      // carries on at the model's own default (`withoutThinking`,
      // `refusesThinking`).
      const send = async (apiKey = model.apiKey): Promise<Response> => {
        const response = await post(apiKey);
        if (thinkingRefused || (response.status !== 400 && response.status !== 422)) return response;
        let stripped: Record<string, unknown> | null = null;
        try {
          stripped = withoutThinking(
            model.provider,
            JSON.parse(outgoing.toString()) as Record<string, unknown>,
          );
        } catch {
          stripped = null;
        }
        if (!stripped) return response;
        const text = await response.text();
        if (!refusesThinking(model.provider, response.status, text)) {
          return new Response(text, {
            status: response.status,
            statusText: response.statusText,
            headers: readHeaders(response.headers),
          });
        }
        thinkingRefused = true;
        outgoing = Buffer.from(JSON.stringify(stripped));
        options.onThinkingRefused?.({ status: response.status });
        return post(apiKey);
      };
      // A ChatGPT sign-in's request goes out on the session's current token.
      // One the backend refuses is refreshed once and the request sent again;
      // a sign-in OpenAI will no longer refresh answers as a refused key would.
      const sendSignedIn = async (): Promise<Response> => {
        const session = chatgpt!;
        try {
          signedIn = await session.authorize();
          const response = await send(signedIn.accessToken);
          if (response.status !== 401) return response;
          await response.body?.cancel().catch(() => {});
          if (!(await session.renew(signedIn.accessToken))) throw new ChatgptSignInError();
          signedIn = await session.authorize();
          return await send(signedIn.accessToken);
        } catch (error) {
          if (!(error instanceof ChatgptSignInError)) throw error;
          return new Response(
            JSON.stringify({ error: { type: "chatgpt_sign_in_expired", message: error.message } }),
            { status: 401, headers: { "Content-Type": "application/json" } },
          );
        }
      };
      let response: Response | null;
      if (model.keys) {
        const ring = model.keys;
        const outcome = await sendOnKeyRing({ ring, send, onFailover: reportFailover });
        if (outcome.kind !== "response") {
          if (outcome.kind === "refused") {
            // Every key turned away. A rate limit on all of them is the
            // service saying "not now" — an outage for as long as it asked;
            // anything else is about the keys, which waiting does not fix.
            const limited =
              outcome.refusal.kind === "rate_limit"
                ? classifyModelResponse({
                    status: outcome.status,
                    body: outcome.body,
                    headers: outcome.headers,
                  })
                : null;
            report(limited ? { kind: "unavailable", unavailability: limited } : { kind: "rejected" });
          } else {
            reportResponse(outcome.status, outcome.body, outcome.headers);
          }
          // Every key refused, or the service answering with an error: either
          // way the harness gets the provider's own answer. It keeps an error's
          // body to report what the provider said (`providerErrorDetail`), and
          // a provider may quote the key it was sent, so every key is redacted
          // from it first.
          watched?.end({ answered: false });
          res
            .writeHead(outcome.status, forwardedHeaders(outcome.headers))
            .end(ring.redact(outcome.body));
          return;
        }
        response = outcome.response;
      } else {
        response = holdOutages
          ? await sendThroughOutage({
              send: () => send(),
              answers: () => endpointAnswers(upstreamBase, model.apiKey),
              signal: controller.signal,
              holdMs: options.holdMs,
              probeMs: options.probeMs,
              onWait: (failure) => {
                // The server's own model list failed too: it is down, not
                // merely refusing this request.
                const seen =
                  (failure.status !== null ? classifyModelResponse({ status: failure.status }) : null) ??
                  classifyModelTransportError(failure.error) ??
                  classifyModelResponse({ status: 503 });
                if (seen) report({ kind: "unavailable", unavailability: { ...seen, definite: true } });
                if (outageSince !== null) return;
                outageSince = Date.now();
                options.onOutage?.({ state: "waiting", waitedMs: 0 });
              },
            })
          : chatgpt
            ? await sendSignedIn()
            : await send();
        if (!response) {
          // Held for minutes while its model list failed too: down, beyond doubt.
          report({
            kind: "unavailable",
            unavailability: modelUnavailability("unreachable", {
              definite: true,
              what: "stopped answering and has not come back yet",
            }),
          });
          watched?.end({ answered: false });
          res
            .writeHead(503, { "Content-Type": "application/json", "retry-after-ms": "1000" })
            .end(JSON.stringify({ error: { message: "The AI Model's server is not answering." } }));
          return;
        }
        if (outageSince !== null) {
          options.onOutage?.({ state: "answered", waitedMs: Date.now() - outageSince });
          outageSince = null;
        }
        if (model.provider === "custom" && response.status === 404) {
          const sent = servedId ?? model.id;
          const next = await soleOtherServedModel(upstreamBase, model.apiKey, sent);
          if (next) {
            await response.body?.cancel().catch(() => {});
            servedId = next.id;
            outgoing = withModel(outgoing, next.id);
            options.onServedModelChange?.({ from: sent, to: next });
            response = await send();
          }
        }
      }
      const responseHeaders = forwardedHeaders(response.headers);
      if (response.status >= 400) {
        // An error's body is small; read it to tell an outage from a refusal.
        // The harness keeps an error's body to report what the provider said,
        // and a provider may quote the key it was sent, so the key is redacted
        // first. A self-hosted server's placeholder such as "EMPTY" is no
        // secret, and replacing it everywhere would garble what the server said.
        const text = await response.text();
        if (!model.keys) reportResponse(response.status, text, response.headers);
        watched?.end({ answered: false });
        res
          .writeHead(response.status, responseHeaders)
          .end(
            chatgpt
              ? chatgpt.redact(text)
              : model.apiKey.length >= 8
                ? text.split(model.apiKey).join("[redacted]")
                : text,
          );
        return;
      }
      // A streamed answer is only an answer once it ends cleanly: Anthropic
      // and OpenAI report an overload as an error event after a 200.
      const streamed = (response.headers.get("content-type") ?? "").includes("text/event-stream");
      if (!streamed) report({ kind: "answered" });
      watched?.alive();
      res.writeHead(response.status, responseHeaders);
      if (!response.body) {
        res.end();
        return;
      }
      const readable = Readable.fromWeb(response.body as ReadableStream<Uint8Array>);
      const scanner = streamed ? new StreamedErrorScanner() : null;
      let broken = false;
      readable.on("error", (error) => {
        broken = true;
        const unavailability = controller.signal.aborted ? null : classifyModelTransportError(error);
        if (unavailability) report({ kind: "unavailable", unavailability });
        res.destroy();
      });
      if (scanner) {
        const decoder = new TextDecoder();
        readable.on("data", (chunk: Buffer) => {
          const text = decoder.decode(chunk, { stream: true });
          watched?.data(text);
          if (scanner.found) return;
          const found = scanner.push(text);
          if (found) report({ kind: "unavailable", unavailability: found });
        });
        readable.on("end", () => {
          watched?.end();
          if (!scanner.found && !broken) report({ kind: "answered" });
        });
      }
      readable.pipe(res);
      await new Promise<void>((resolve) => res.once("close", resolve));
    })()
      .catch((error: unknown) => {
        // No answer at all: a refused or dropped connection, an unknown host,
        // a TLS failure, a timeout. Never the turn's own abort.
        const unavailability = controller.signal.aborted ? null : classifyModelTransportError(error);
        if (unavailability) report({ kind: "unavailable", unavailability });
        if (!res.headersSent)
          res
            .writeHead(502, { "Content-Type": "application/json" })
            .end(
              JSON.stringify({ error: { message: "The AI Model endpoint could not be reached." } }),
            );
        else res.destroy();
      })
      .finally(() => {
        // However the request ended, it is over: an answer that stopped partway
        // still spent the time, and one that never came leaves no record.
        watched?.end();
        controllers.delete(controller);
        signal?.removeEventListener("abort", abort);
      });
  });
  await new Promise<void>((resolve, reject) => {
    http.once("error", reject);
    http.listen(0, "127.0.0.1", () => {
      http.removeListener("error", reject);
      resolve();
    });
  });
  const address = http.address();
  if (!address || typeof address === "string")
    throw new Error("Could not start the AI Model forwarding endpoint.");
  return {
    // Built field by field: the key ring, with every real key, stays here.
    model: {
      id: model.id,
      provider: model.provider,
      apiKey: token,
      baseURL: `http://127.0.0.1:${address.port}`,
      contextWindow: model.contextWindow,
    },
    lastUnavailability() {
      const latest = last as UpstreamOutcome | null;
      return latest?.kind === "unavailable" ? latest.unavailability : null;
    },
    async close() {
      for (const controller of controllers) controller.abort();
      http.closeAllConnections();
      await new Promise<void>((resolve) => http.close(() => resolve()));
      await dispatcher?.destroy().catch(() => {});
    },
  };
}
