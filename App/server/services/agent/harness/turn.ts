import { setTimeout as sleep } from "node:timers/promises";
import { Agent } from "undici";
import type { AIModel } from "../../../db/entities/AIModel.js";
import type { ModelEffort } from "../../../../shared/modelEffort.js";
import { modelThinkingProfile } from "../../modelEffort.js";
import { modelAvailabilityKey, recordKeyFailure, recordKeySuccess } from "../../modelAvailability.js";
import { adoptServedModel } from "../../servedModels.js";
import { contextUsage } from "../contextUsage.js";
import type { ChatgptSession } from "../chatgptSession.js";
import { CUSTOM_MODEL_OUTPUT_LIMIT, resolveTurnModel, type TurnModel } from "../modelConfig.js";
import { markModelUnavailable } from "../modelOutage.js";
import { serveModelProxy, type UpstreamOutcome } from "../modelProxy.js";
import { ModelTurnWatch } from "../modelStream.js";
import { thinkingFor, type ThinkingRequest } from "../thinkingParams.js";
import { toolResultCap } from "../toolResultBudget.js";
import { registryResultNotice, type ToolRegistry } from "../tools/toolRegistry.js";
import { withSubscriptionModelLock } from "../../subscriptionModelLock.js";
import type { AgentMessage, AgentTool, StreamCallbacks, ToolResult } from "../types.js";
import { anthropicMessages } from "./anthropicMessages.js";
import { chatCompletions } from "./chatCompletions.js";
import {
  COMPACT_AT,
  SUMMARIZE_AT,
  estimateTokens,
  holdsSignedThinking,
  pruneToolResults,
  summarizeTurn,
} from "./compaction.js";
import {
  historyParts,
  parseArguments,
  wireToolNames,
  type AdapterReply,
  type AdapterRequest,
  type HarnessMessage,
  type ModelAdapter,
  type StreamSink,
  type ToolCall,
  type ToolOutcome,
  type WireTool,
} from "./conversation.js";
import { openaiResponses } from "./openaiResponses.js";
import { isContextOverflow, isRetryable } from "./requestError.js";

/**
 * Genosyn's harness: the loop that runs one AI Employee turn, in the App's own
 * process. It asks the AI Model, runs the tools it calls through the turn's
 * registry — Grants, deferred discovery and ordered company writes included —
 * gives it the results, and repeats until it answers without a tool call, hits
 * its step limit, or the turn is stopped.
 *
 * Around the loop are the parts Genosyn has always owned: the model proxy
 * (`modelProxy.ts`: API keys, outage holds, thinking fallbacks, the activity
 * watch), and the callbacks every surface records. Inside it: one adapter per
 * provider wire format, retries with backoff, compaction when the context
 * fills, and the step limit and silent-stop nudge.
 */
export type HarnessTurnParams = {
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
  /**
   * A ChatGPT sign-in being tested before it is saved: the turn runs on it in
   * place of the one a subscription AI Model holds, and needs no lock on the
   * model, since nothing else uses it.
   */
  chatgpt?: ChatgptSession;
};

export type HarnessTurnResult = { finalText: string; steps: number; stopReason: string };

/**
 * A reasoning model can think, then end its turn with no reply and no tool
 * call. A Run that stops that way has neither finished nor reported, so a work
 * turn gets one prompt in the same session to carry on before it ends.
 */
export const SILENT_STOP_NUDGES = 1;
export const SILENT_STOP_NUDGE =
  "Your last message had no reply and no tool call, so the work stopped. If any work remains, continue it with your tools. If the work is done, write your final report now, beginning with one or two short sentences saying what you accomplished.";

/** The same call this many times in a row is refused rather than run again. */
export const REPEAT_LIMIT = 3;
/** Another attempt after a transient failure, this many times; the proxy's outage hold rides inside each. */
export const MAX_RETRIES = 5;
const RETRY_FIRST_MS = 2_000;
const RETRY_LONGEST_MS = 30_000;
/** What a summary may assume fits when neither the window nor a prompt's size is known. */
const UNKNOWN_ROOM = 16_000;
/** The least a summary is written from, however full the rest of the request is. */
const LEAST_SUMMARY_BUDGET = 2_000;

/** Whether a turn waits out a self-hosted model server's restart; see `waitForModel`. */
export function turnWaitsForModel(
  params: Pick<HarnessTurnParams, "waitForModel" | "maxSteps">,
): boolean {
  return params.waitForModel ?? params.maxSteps === null;
}

/** The turn's thinking level as provider options (`thinkingParams.ts`). */
export function turnThinking(
  params: Pick<HarnessTurnParams, "model" | "effort" | "reasoningSummaries">,
): ThinkingRequest {
  return thinkingFor(params.model, params.effort, { summaries: params.reasoningSummaries });
}

/**
 * Feed what every request of this turn showed into the AI Model's availability
 * (`services/modelAvailability.ts`), which all of its AI Employees share: an
 * answer — even one about the request or the keys — means the service is up;
 * an outage counts toward marking it unavailable. The key is computed once a
 * turn, since a custom endpoint's address must be decrypted for it.
 */
export function availabilityReporter(model: AIModel): (outcome: UpstreamOutcome) => void {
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

/** Run one employee turn. The shared runtime boundary (`runtime.ts`). */
export async function runHarnessTurn(params: HarnessTurnParams): Promise<HarnessTurnResult> {
  if (params.signal?.aborted) return { finalText: "", steps: 0, stopReason: "aborted" };
  if (params.model.authMode !== "subscription" || params.chatgpt) return runTurn(params);
  // A ChatGPT sign-in's refresh token rotates each time it is used, so the
  // turns on one take turns, and each reads the sign-in once it holds the
  // model (`subscriptionModelLock.ts`).
  try {
    return await withSubscriptionModelLock(
      params.model.id,
      params.signal,
      () => runTurn(params),
      (state) => params.callbacks?.onRuntimeWait?.({ cause: "model_lock", state }),
    );
  } catch (error) {
    if (params.signal?.aborted) return { finalText: "", steps: 0, stopReason: "aborted" };
    throw error;
  }
}

async function runTurn(params: HarnessTurnParams): Promise<HarnessTurnResult> {
  const thinking = turnThinking(params);
  const model = await resolveTurnModel(params.model, {
    keySession: params.keySession,
    chatgpt: params.chatgpt,
  });
  if (model.keys?.isSession && model.keys.size > 1) {
    params.callbacks?.onApiKeySession?.({ preview: model.keys.key.preview, keys: model.keys.size });
  }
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
  // The local hop to the proxy waits as long as the turn does: the proxy owns
  // the provider's deadlines, and the caller's signal owns the turn's.
  const dispatcher = new Agent({ pipelining: 0, headersTimeout: 0, bodyTimeout: 0 });
  let proxy: Awaited<ReturnType<typeof serveModelProxy>> | undefined;
  try {
    modelWatch?.preparing("Starting its runtime");
    proxy = await serveModelProxy(model, params.signal, {
      modelWatch,
      holdOutages: turnWaitsForModel(params),
      onOutage: (outage) => params.callbacks?.onModelOutage?.(outage),
      onKeyFailover: (change) => params.callbacks?.onApiKeyFailover?.(change),
      onServedModelChange: ({ from, to }) => {
        params.callbacks?.onServedModelChange?.({ from, to: to.id });
        // The card follows the server, so the next turn starts on the new model.
        void adoptServedModel(params.model, to).catch(() => false);
      },
      onUpstream: availabilityReporter(params.model),
      // The level goes on in the session's requests no more; say which it was.
      onThinkingRefused: () =>
        params.callbacks?.onThinkingFallback?.({ level: params.effort ?? null }),
    });
    return await runSteps(params, proxy.model, thinking, dispatcher, modelWatch);
  } catch (error) {
    if (params.signal?.aborted) return { finalText: "", steps: 0, stopReason: "aborted" };
    // The proxy saw what a status alone does not say: a refused connection,
    // an overload streamed after a 200, every key rate-limited.
    const seen = proxy?.lastUnavailability();
    throw seen ? markModelUnavailable(error, seen) : error;
  } finally {
    await proxy?.close();
    await dispatcher.destroy().catch(() => {});
  }
}

/** An OpenAI reasoning model, on an API key or a ChatGPT sign-in, gets its reasoning back encrypted. */
function keepsReasoning(wire: ReturnType<typeof modelThinkingProfile>["wire"]): boolean {
  return wire === "openai" || wire === "codex";
}

function adapterFor(provider: TurnModel["provider"]): ModelAdapter {
  if (provider === "anthropic") return anthropicMessages;
  if (provider === "openai") return openaiResponses;
  return chatCompletions;
}

/** The reply ceiling a request asks for; null leaves the provider's own. */
export function outputLimit(model: Pick<TurnModel, "provider" | "id" | "contextWindow">, thinking: ThinkingRequest): number | null {
  if (model.provider === "openai") return null;
  if (model.provider === "anthropic" && /^claude-3-(opus|sonnet|haiku)-/.test(model.id)) return 4096;
  if (model.provider === "custom" && model.contextWindow)
    return Math.min(CUSTOM_MODEL_OUTPUT_LIMIT, Math.floor(model.contextWindow / 4));
  return Math.max(8192, thinking.outputLimit ?? 0);
}

async function runSteps(
  params: HarnessTurnParams,
  model: TurnModel,
  thinking: ThinkingRequest,
  dispatcher: Agent,
  modelWatch: ModelTurnWatch | undefined,
): Promise<HarnessTurnResult> {
  const callbacks = params.callbacks;
  const adapter = adapterFor(model.provider);
  const { tools, resolve } = turnTools(params.registry);
  const cap = toolResultCap(model.contextWindow);
  const base = {
    baseURL: model.baseURL ?? "",
    token: model.apiKey,
    modelId: model.id,
    system: params.system,
    tools,
    maxOutputTokens: outputLimit(model, thinking),
    thinking: thinking.options,
    keepReasoning: model.provider === "openai" && keepsReasoning(modelThinkingProfile(params.model).wire),
    signal: params.signal,
    dispatcher,
  };
  let messages: HarnessMessage[] = [{ role: "user", parts: historyParts(params.messages) }];
  const recent: string[] = [];
  let steps = 0;
  let nudges = 0;
  let promptTokens = 0;
  let overflowHandled = false;
  for (;;) {
    if (params.signal?.aborted) return { finalText: "", steps, stopReason: "aborted" };
    if (params.maxSteps !== null && steps >= params.maxSteps)
      return { finalText: "", steps, stopReason: "max_steps" };
    const window = model.contextWindow;
    if (window && promptTokens >= window * COMPACT_AT) {
      messages = await makeRoom({
        adapter,
        base,
        messages,
        promptTokens,
        window,
        signedThinking: model.provider === "anthropic" && holdsSignedThinking(messages),
        callbacks,
        modelWatch,
      });
      promptTokens = 0;
    }
    let reply: AdapterReply;
    try {
      reply = await requestWithRetries(
        adapter,
        { ...base, messages, toolChoice: "auto", sink: replySink(callbacks) },
        callbacks,
        params.signal,
      );
    } catch (error) {
      // The provider counted more than the window: summarize once and try again.
      if (!overflowHandled && isContextOverflow(error) && messages.length > 1) {
        overflowHandled = true;
        modelWatch?.setCompacting(true);
        try {
          const summarized = await summarizeTurn({
            adapter,
            request: { ...base, sink: replySink(undefined) },
            messages,
            budgetTokens: summaryBudget({ window, lastPrompt: promptTokens, system: params.system, messages }),
          });
          messages = summarized.messages;
          callbacks?.onCompact?.({ ...summarized.info, reason: "overflow" });
        } finally {
          modelWatch?.setCompacting(false);
        }
        continue;
      }
      throw error;
    }
    // A request that fit again may summarize again later; only an overflow
    // straight after a summary ends the turn.
    overflowHandled = false;
    steps += 1;
    if (reply.usage) {
      promptTokens = reply.usage.input;
      callbacks?.onUsage?.({ inputTokens: reply.usage.input, outputTokens: reply.usage.output });
      callbacks?.onContextUsage?.(contextUsage(reply.usage.input, model.contextWindow));
    }
    if (reply.calls.length === 0) {
      const stopReason = reply.stop === "length" ? "length" : "end_turn";
      if (
        params.maxSteps === null &&
        stopReason === "end_turn" &&
        !reply.text.trim() &&
        nudges < SILENT_STOP_NUDGES
      ) {
        nudges += 1;
        callbacks?.onSilentStop?.();
        messages.push({ role: "assistant", text: reply.text, calls: [], replay: reply.replay });
        messages.push({ role: "user", parts: [{ type: "text", text: SILENT_STOP_NUDGE }] });
        continue;
      }
      return { finalText: reply.text, steps, stopReason };
    }
    messages.push({ role: "assistant", text: reply.text, calls: reply.calls, replay: reply.replay });
    const results: ToolOutcome[] = [];
    // One call at a time, in the order the model made them: company tools keep
    // their ordered side effects.
    for (const call of reply.calls) {
      const signature = `${call.name}\u0000${call.arguments}`;
      recent.push(signature);
      if (recent.length > REPEAT_LIMIT) recent.shift();
      const repeated = recent.length === REPEAT_LIMIT && recent.every((s) => s === signature);
      const refusal = params.signal?.aborted
        ? "The turn has ended."
        : repeated
          ? "This exact call was just made several times in a row. Do something different."
          : null;
      const result = refusal ? refuseTool(call, refusal, callbacks) : await runTool(call, resolve, callbacks);
      const notice = registryResultNotice(params.registry);
      results.push({
        callId: call.id,
        name: call.name,
        content: `${bounded(result.content, cap)}${notice ? `\n\n${notice}` : ""}`,
        isError: result.isError === true,
        images: result.images ?? [],
      });
    }
    messages.push({ role: "tool", results });
  }
}

/**
 * The tools a turn offers the AI Model — the registry's resident set, under
 * names every provider accepts — and how a name the model uses finds its tool:
 * by that name, its own, or a deferred tool's, so a model that names one it
 * found with `find_tools` reaches it.
 */
export function turnTools(registry: ToolRegistry): {
  tools: WireTool[];
  resolve(name: string): AgentTool | undefined;
} {
  const offered = registry.resident;
  const names = wireToolNames(offered.map((tool) => tool.name));
  const byWireName = new Map(offered.map((tool) => [names.get(tool.name)!, tool]));
  return {
    tools: offered.map((tool) => ({
      name: names.get(tool.name)!,
      description: tool.description,
      parameters: { ...tool.inputSchema, type: "object" },
    })),
    resolve: (name) => byWireName.get(name) ?? registry.resolve(name),
  };
}

/** Where a reply's words go: the surface's callbacks, unless it withholds this reply's prose. */
function replySink(callbacks: StreamCallbacks | undefined): StreamSink {
  // A surface may withhold prose written before a required read; decided once
  // per reply, at its start.
  const visible = callbacks?.shouldStreamText?.() ?? true;
  return {
    text: (delta) => {
      if (visible) callbacks?.onText?.(delta);
    },
    reasoning: (delta, block) => {
      if (visible) callbacks?.onReasoning?.(delta, block);
    },
    reasoningEnd: (block) => {
      if (visible) callbacks?.onReasoningEnd?.(block);
    },
  };
}

/**
 * Try a request again after a transient failure — a rate limit, a server
 * error, an overload, a dropped connection — with growing waits, or the wait
 * the provider asked for. The model proxy has already waited out a self-hosted
 * server's outage inside each attempt.
 */
async function requestWithRetries(
  adapter: ModelAdapter,
  request: AdapterRequest,
  callbacks: StreamCallbacks | undefined,
  signal: AbortSignal | undefined,
): Promise<AdapterReply> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await adapter(request);
    } catch (error) {
      if (signal?.aborted || attempt > MAX_RETRIES || !isRetryable(error)) throw error;
      const asked = (error as { retryAfterMs?: unknown }).retryAfterMs;
      const delayMs =
        typeof asked === "number"
          ? Math.min(asked, RETRY_LONGEST_MS)
          : Math.min(RETRY_FIRST_MS * 2 ** (attempt - 1) * (1 + Math.random() * 0.25), RETRY_LONGEST_MS);
      callbacks?.onModelRetry?.({
        attempt: attempt + 1,
        maxAttempts: MAX_RETRIES + 1,
        delayMs: Math.round(delayMs),
        reason: retryReason(error),
      });
      await sleep(delayMs, undefined, { signal });
      // A retried reply starts over; its words are streamed again.
      request = { ...request, sink: replySink(callbacks) };
    }
  }
}

function retryReason(error: unknown): string {
  const status = (error as { status?: unknown }).status;
  if (typeof status === "number") return `HTTP ${status}`;
  return (error as { providerDetail?: unknown }).providerDetail ? "The answer failed partway" : "Connection failed";
}

/**
 * How many tokens the record a summary is written from may take: most of what
 * is known to fit — the window, or the last prompt that went through, the
 * smaller — less the system prompt and the turn's opening request, which are
 * sent with it.
 */
function summaryBudget(args: {
  window: number | null | undefined;
  lastPrompt: number;
  system: string;
  messages: HarnessMessage[];
}): number {
  const known = [args.window ?? 0, args.lastPrompt].filter((tokens) => tokens > 0);
  const room = known.length > 0 ? Math.min(...known) : UNKNOWN_ROOM;
  const sentWithIt =
    Math.ceil(args.system.length / 4) + (args.messages[0] ? estimateTokens(args.messages[0]) : 0);
  return Math.max(LEAST_SUMMARY_BUDGET, Math.floor(room * 0.6) - sentWithIt);
}

async function makeRoom(args: {
  adapter: ModelAdapter;
  base: Omit<AdapterRequest, "messages" | "toolChoice" | "sink">;
  messages: HarnessMessage[];
  promptTokens: number;
  window: number;
  /** Claude's thinking is in the turn: old results stay as they were sent (`holdsSignedThinking`). */
  signedThinking: boolean;
  callbacks: StreamCallbacks | undefined;
  modelWatch: ModelTurnWatch | undefined;
}): Promise<HarnessMessage[]> {
  if (!args.signedThinking) {
    const pruned = pruneToolResults(args.messages, args.promptTokens, args.window * SUMMARIZE_AT);
    if (pruned.evicted > 0)
      args.callbacks?.onCompact?.({ evicted: pruned.evicted, freedTokens: pruned.freed, reason: "budget" });
    if (args.promptTokens - pruned.freed < args.window * SUMMARIZE_AT) return args.messages;
  }
  args.modelWatch?.setCompacting(true);
  try {
    const summarized = await summarizeTurn({
      adapter: args.adapter,
      request: { ...args.base, sink: replySink(undefined) },
      messages: args.messages,
      budgetTokens: summaryBudget({
        window: args.window,
        lastPrompt: args.promptTokens,
        system: args.base.system,
        messages: args.messages,
      }),
    });
    args.callbacks?.onCompact?.(summarized.info);
    return summarized.messages;
  } catch (error) {
    // A summary that fails leaves the turn as it was, results emptied or not;
    // the next request may still fit.
    if (args.base.signal?.aborted) throw error;
    return args.messages;
  } finally {
    args.modelWatch?.setCompacting(false);
  }
}

function bounded(content: string, cap: number): string {
  if (content.length <= cap) return content;
  return `${content.slice(0, cap)}\n… [${content.length - cap} more characters were cut. Ask for a narrower result.]`;
}

/** A call the harness will not run, recorded like any other so the transcript shows it. */
function refuseTool(call: ToolCall, reason: string, callbacks?: StreamCallbacks): ToolResult {
  const result = { content: reason, isError: true };
  callbacks?.onToolUse?.(call.name, parseArguments(call.arguments) ?? {}, call.id);
  callbacks?.onToolResult?.(call.name, result, call.id);
  return result;
}

async function runTool(
  call: ToolCall,
  resolve: (name: string) => AgentTool | undefined,
  callbacks?: StreamCallbacks,
): Promise<ToolResult> {
  const input = parseArguments(call.arguments);
  if (!input) {
    const result = {
      content: `The arguments for ${call.name} were not valid JSON. Call it again with a JSON object.`,
      isError: true,
    };
    callbacks?.onToolUse?.(call.name, {}, call.id);
    callbacks?.onToolResult?.(call.name, result, call.id);
    return result;
  }
  const tool = resolve(call.name);
  if (!tool) {
    const result = {
      content: `There is no tool named ${call.name}. Use find_tools to look one up.`,
      isError: true,
    };
    callbacks?.onToolUse?.(call.name, input, call.id);
    callbacks?.onToolResult?.(call.name, result, call.id);
    return result;
  }
  let described = { name: tool.name, input };
  try {
    described = tool.describeCall?.(input) ?? described;
  } catch {
    // Logging metadata must not prevent the authorized tool call.
  }
  callbacks?.onToolUse?.(described.name, described.input, call.id);
  let result: ToolResult;
  try {
    result = await tool.run(input);
  } catch (error) {
    result = { content: error instanceof Error ? error.message : "The tool failed.", isError: true };
  }
  callbacks?.onToolResult?.(described.name, result, call.id);
  return result;
}
