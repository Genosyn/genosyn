import assert from "node:assert/strict";
import { describe, test } from "node:test";
import type { Agent } from "undici";
import {
  holdsSignedThinking,
  SUMMARY_HEADING,
  SUMMARY_REQUEST,
  summarizeTurn,
  turnRecord,
} from "./compaction.js";
import type { AdapterRequest, HarnessMessage, ModelAdapter } from "./conversation.js";

/**
 * How the harness makes room in a turn that fills the context window: the
 * record a summary is written from, the summary request, and which turns may
 * not have their old results emptied in place. The loop around it is pinned
 * in `turn.test.ts`, and Claude's summary request on the wire in
 * `adapters.test.ts`.
 */

const step = (index: number, result: string): HarnessMessage[] => [
  {
    role: "assistant",
    text: `Step ${index}.`,
    calls: [{ id: `call_${index}`, name: "read_ledger", arguments: `{"page":${index}}` }],
  },
  {
    role: "tool",
    results: [{ callId: `call_${index}`, name: "read_ledger", content: result, isError: false, images: [] }],
  },
];

const textOf = (message: HarnessMessage | undefined) =>
  message?.role === "user" ? message.parts.map((part) => (part.type === "text" ? part.text : "")).join("") : "";

describe("the record a summary is written from", () => {
  test("shows every step, cutting long results until it fits", () => {
    const record = turnRecord([...step(1, "a".repeat(10_000)), ...step(2, "short")], 3_000);
    assert.ok(record.length <= 3_000);
    assert.match(record, /You wrote: Step 1\./);
    assert.match(record, /You called read_ledger with \{"page":1\}/);
    assert.match(record, /read_ledger returned: a+ … \[\d+ more characters\]/);
    assert.match(record, /read_ledger returned: short/);
  });

  test("leaves out the earliest steps when cutting them is not enough", () => {
    const steps = Array.from({ length: 200 }, (_, index) => step(index + 1, "b".repeat(300))).flat();
    const record = turnRecord(steps, 2_000);
    assert.ok(record.length <= 2_100, "the budget, and a note of what was left out");
    assert.match(record, /^\[The \d+ earliest entries were left out to fit\.\]/);
    assert.match(record, /Step 200\./);
    assert.doesNotMatch(record, /Step 1\./);
  });
});

describe("a turn holding Claude's thinking", () => {
  test("is one with a reply that came back with thinking blocks", () => {
    const reply = (replay: unknown): HarnessMessage => ({ role: "assistant", text: "", calls: [], replay });
    assert.equal(holdsSignedThinking(step(1, "x")), false);
    assert.equal(holdsSignedThinking([reply([{ type: "thinking", thinking: "", signature: "s" }])]), true);
    assert.equal(holdsSignedThinking([reply([{ type: "redacted_thinking", data: "d" }])]), true);
    // OpenAI's encrypted reasoning is not bound to what came before it.
    assert.equal(holdsSignedThinking([reply([{ type: "reasoning", encrypted_content: "e" }])]), false);
  });
});

describe("a summary", () => {
  test("is written from the record without tools, and replaces the summary before it", async () => {
    const requests: AdapterRequest[] = [];
    const adapter: ModelAdapter = async (request) => {
      requests.push(request);
      return { text: `Summary ${requests.length}.`, calls: [], stop: "end_turn", usage: null };
    };
    const base: Omit<AdapterRequest, "messages" | "toolChoice"> = {
      baseURL: "http://127.0.0.1:1/v1",
      token: "proxy-token",
      modelId: "fixture",
      system: "You are a test employee.",
      tools: [{ name: "read_ledger", description: "Read the ledger.", parameters: { type: "object" } }],
      maxOutputTokens: null,
      thinking: {},
      keepReasoning: false,
      dispatcher: undefined as unknown as Agent,
      sink: { text: () => {}, reasoning: () => {}, reasoningEnd: () => {} },
    };
    const brief: HarnessMessage = { role: "user", parts: [{ type: "text", text: "Reconcile March." }] };

    const first = await summarizeTurn({
      adapter,
      request: base,
      messages: [brief, ...step(1, "ledger page 1")],
      budgetTokens: 5_000,
    });
    assert.equal(requests[0].toolChoice, "none");
    assert.deepEqual(requests[0].tools, []);
    assert.equal(requests[0].messages.length, 1, "the steps go as a record, not replayed");
    const asked = textOf(requests[0].messages[0]);
    assert.match(asked, /Reconcile March\./);
    assert.match(asked, /read_ledger returned: ledger page 1/);
    assert.ok(asked.includes(SUMMARY_REQUEST));
    assert.equal(first.info.evicted, 2);

    const second = await summarizeTurn({
      adapter,
      request: base,
      messages: [...first.messages, ...step(2, "ledger page 2")],
      budgetTokens: 5_000,
    });
    // The model saw the first summary while writing the second…
    assert.match(textOf(requests[1].messages[0]), /Summary 1\./);
    // …and the turn carries on from its brief and the newest summary alone.
    assert.equal(second.messages.length, 1);
    const carried = textOf(second.messages[0]);
    assert.match(carried, /Reconcile March\./);
    assert.match(carried, /Summary 2\./);
    assert.doesNotMatch(carried, /Summary 1\./);
    assert.equal(carried.split(SUMMARY_HEADING).length, 2);
  });
});
