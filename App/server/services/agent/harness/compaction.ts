import type { CompactionInfo } from "../types.js";
import type { AdapterRequest, HarnessMessage, ModelAdapter, UserPart } from "./conversation.js";

/** How full the context may get before the harness makes room. */
export const COMPACT_AT = 0.8;
/** Above this after old tool results are emptied, the turn so far is summarized. */
export const SUMMARIZE_AT = 0.7;
/** Tool results this recent are never emptied: the model is working from them. */
export const KEEP_RECENT_RESULTS = 4;

const EMPTIED = "[Emptied to keep this work inside the AI Model's context window.]";

export const SUMMARY_REQUEST =
  "Stop working for a moment: your context window is nearly full. Write a summary of this turn so far for yourself to continue from — it will replace the steps above. Keep every fact you still need: what you have done, with the exact names, ids, numbers and results that matter; what you found; what remains, in order; and anything you promised or must not repeat. Do not call any tools. Write only the summary.";

/** Starts the summary a turn continues from, so the next summary replaces it rather than stacking. */
export const SUMMARY_HEADING =
  "What this turn has done so far — the earlier steps were summarized to stay within the AI Model's context window:";

/** A tool result or call this long is cut in the record a summary is written from. */
const LONGEST_ENTRY = 4_000;
/** Below this, entries are not cut further: the oldest are left out instead. */
const SHORTEST_ENTRY = 250;

/**
 * Empty the oldest tool results, never the most recent few, until the prompt
 * is estimated back under `target` tokens. The provider's own count corrects
 * the estimate on the next request.
 */
export function pruneToolResults(
  messages: HarnessMessage[],
  promptTokens: number,
  target: number,
): { evicted: number; freed: number } {
  const results = messages.flatMap((message) => (message.role === "tool" ? message.results : []));
  let excess = promptTokens - target;
  let evicted = 0;
  let freed = 0;
  for (const result of results.slice(0, Math.max(0, results.length - KEEP_RECENT_RESULTS))) {
    if (excess <= 0) break;
    if (result.content === EMPTIED) continue;
    // About four characters a token, and an image's worth for each image.
    const tokens = Math.ceil(result.content.length / 4) + result.images.length * 1_500;
    result.content = EMPTIED;
    result.images = [];
    excess -= tokens;
    freed += tokens;
    evicted += 1;
  }
  return { evicted, freed };
}

/**
 * Whether the turn holds Claude's thinking. Claude binds each thinking block
 * to everything sent before it and refuses one replayed after an earlier
 * message changed, so such a turn makes room by summarizing — which replays
 * none of it — never by emptying old results in place.
 */
export function holdsSignedThinking(messages: HarnessMessage[]): boolean {
  return messages.some(
    (message) =>
      message.role === "assistant" &&
      Array.isArray(message.replay) &&
      (message.replay as Array<{ type?: unknown }>).some(
        (block) => block?.type === "thinking" || block?.type === "redacted_thinking",
      ),
  );
}

/**
 * The turn's steps as plain text, for the model to summarize: what it wrote,
 * each call and what came back. Long entries are cut until the record fits
 * `budgetChars`; if it still does not, the oldest entries are left out.
 */
export function turnRecord(steps: HarnessMessage[], budgetChars: number): string {
  for (let longest = LONGEST_ENTRY; ; longest = Math.floor(longest / 2)) {
    const entries = recordEntries(steps, longest);
    const length = entries.reduce((sum, entry) => sum + entry.length + 2, 0);
    if (length <= budgetChars) return entries.join("\n\n");
    if (longest <= SHORTEST_ENTRY) return latestEntries(entries, budgetChars);
  }
}

function recordEntries(steps: HarnessMessage[], longest: number): string[] {
  return steps.flatMap((message): string[] => {
    if (message.role === "user")
      return message.parts.map((part) =>
        part.type === "text" ? `Genosyn: ${cut(part.text, longest)}` : "Genosyn: [an image]",
      );
    if (message.role === "assistant")
      return [
        ...(message.text.trim() ? [`You wrote: ${cut(message.text.trim(), longest)}`] : []),
        ...message.calls.map((call) => `You called ${call.name} with ${cut(call.arguments || "{}", longest)}`),
      ];
    return message.results.map(
      (result) =>
        `${result.name} ${result.isError ? "failed" : "returned"}: ${cut(result.content, longest)}${
          result.images.length ? ` [${result.images.length} image${result.images.length === 1 ? "" : "s"}]` : ""
        }`,
    );
  });
}

function latestEntries(entries: string[], budgetChars: number): string {
  let start = entries.length;
  let length = 0;
  while (start > 0 && length + entries[start - 1].length + 2 <= budgetChars) {
    start -= 1;
    length += entries[start].length + 2;
  }
  const kept = entries.slice(start);
  return start > 0
    ? [`[The ${start} earliest entries were left out to fit.]`, ...kept].join("\n\n")
    : kept.join("\n\n");
}

function cut(text: string, longest: number): string {
  return text.length <= longest ? text : `${text.slice(0, longest)} … [${text.length - longest} more characters]`;
}

/**
 * Replace the turn's steps with a summary the model writes of them. The model
 * is shown the steps as a plain record cut to `budgetTokens` — not replayed —
 * so the request fits even after the provider refused the full conversation,
 * and replays no thinking. The turn's request — the brief and the conversation
 * it came with — is kept as it was, and the system prompt is sent on every
 * request anyway, so both survive; an earlier summary is folded into this one.
 */
export async function summarizeTurn(args: {
  adapter: ModelAdapter;
  request: Omit<AdapterRequest, "messages" | "toolChoice">;
  messages: HarnessMessage[];
  budgetTokens: number;
}): Promise<{ messages: HarnessMessage[]; info: CompactionInfo }> {
  const [first, ...steps] = args.messages;
  const opening: UserPart[] = first?.role === "user" ? first.parts : [];
  // About three characters a token, so the record errs on the short side.
  const record = turnRecord(steps, Math.max(0, args.budgetTokens) * 3);
  const reply = await args.adapter({
    ...args.request,
    tools: [],
    messages: [
      {
        role: "user",
        parts: [
          ...opening,
          {
            type: "text",
            text: `\n\nThe steps of this turn so far:\n\n${record || "(none)"}\n\n${SUMMARY_REQUEST}`,
          },
        ],
      },
    ],
    toolChoice: "none",
    // A summary's words reach nobody but the model.
    sink: { text: () => {}, reasoning: () => {}, reasoningEnd: () => {} },
  });
  const summary = reply.text.trim() || "(The summary came back empty. Check the current state before continuing.)";
  const brief = opening.filter((part) => !(part.type === "text" && part.text.includes(SUMMARY_HEADING)));
  const freed = steps.reduce((sum, message) => sum + estimateTokens(message), 0);
  return {
    messages: [
      {
        role: "user",
        parts: [
          ...brief,
          { type: "text", text: `\n\n${SUMMARY_HEADING}\n${summary}\n\nContinue the work from here.` },
        ],
      },
    ],
    info: { evicted: steps.length, freedTokens: freed, reason: "budget" },
  };
}

/** About four characters a token, and an image's worth for each image. */
export function estimateTokens(message: HarnessMessage): number {
  if (message.role === "user")
    return message.parts.reduce(
      (sum, part) => sum + (part.type === "text" ? Math.ceil(part.text.length / 4) : 1_500),
      0,
    );
  if (message.role === "assistant")
    return Math.ceil(
      (message.text.length + message.calls.reduce((sum, call) => sum + call.arguments.length, 0)) / 4,
    );
  return message.results.reduce(
    (sum, result) => sum + Math.ceil(result.content.length / 4) + result.images.length * 1_500,
    0,
  );
}
