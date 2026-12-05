import assert from "node:assert/strict";
import { after, afterEach, before, describe, test } from "node:test";
import { createServer, type Server, type ServerResponse } from "node:http";
import { Agent } from "undici";
import type { TurnModel } from "../modelConfig.js";
import { serveModelProxy } from "../modelProxy.js";
import { anthropicMessages } from "./anthropicMessages.js";
import { chatCompletions } from "./chatCompletions.js";
import { summarizeTurn } from "./compaction.js";
import type { AdapterRequest, HarnessMessage, ModelAdapter, StreamSink } from "./conversation.js";
import { openaiResponses } from "./openaiResponses.js";
import type { ModelRequestError } from "./requestError.js";

/**
 * Each provider adapter through the real model proxy, against a fake server
 * that streams the way the provider does: what the request body carries —
 * caching, thinking, tools, the previous reply sent back — and how the stream
 * is read back into a reply.
 */

type Respond = (body: Record<string, unknown>, res: ServerResponse, index: number) => void;

let server: Server;
let baseURL = "";
let respond: Respond = (_body, res) => res.writeHead(500).end();
const bodies: Array<Record<string, unknown>> = [];
const dispatcher = new Agent({ pipelining: 0 });

before(async () => {
  server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(Buffer.from(chunk));
    const body = JSON.parse(Buffer.concat(chunks).toString()) as Record<string, unknown>;
    bodies.push(body);
    respond(body, res, bodies.length - 1);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  baseURL = `http://127.0.0.1:${(server.address() as { port: number }).port}/v1`;
});
afterEach(() => {
  bodies.length = 0;
});
after(async () => {
  server.closeAllConnections();
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await dispatcher.destroy();
});

function sse(res: ServerResponse, events: Array<[string | null, unknown]>) {
  res.writeHead(200, { "Content-Type": "text/event-stream" });
  for (const [event, data] of events)
    res.write(`${event ? `event: ${event}\n` : ""}data: ${typeof data === "string" ? data : JSON.stringify(data)}\n\n`);
  res.end();
}

function recordingSink() {
  const seen = { text: "", reasoning: "", ended: 0 };
  const sink: StreamSink = {
    text: (delta) => (seen.text += delta),
    reasoning: (delta) => (seen.reasoning += delta),
    reasoningEnd: () => (seen.ended += 1),
  };
  return { seen, sink };
}

/** One request through a fresh proxy for `provider`, as the harness sends it. */
async function send(
  adapter: ModelAdapter,
  provider: TurnModel["provider"],
  overrides: Partial<AdapterRequest> = {},
) {
  const proxy = await serveModelProxy(
    { id: "fixture-model", provider, apiKey: "sk-fixture-key-123456", baseURL, contextWindow: 200_000 },
    undefined,
    {},
  );
  const { seen, sink } = recordingSink();
  try {
    const reply = await adapter({
      baseURL: proxy.model.baseURL!,
      token: proxy.model.apiKey,
      modelId: "fixture-model",
      system: "You are a test employee.",
      messages: [{ role: "user", parts: [{ type: "text", text: "Do the work." }] }],
      tools: [
        {
          name: "record_note",
          description: "Record a note.",
          parameters: { type: "object", properties: { text: { type: "string" } } },
        },
      ],
      toolChoice: "auto",
      maxOutputTokens: 8192,
      thinking: {},
      keepReasoning: false,
      dispatcher,
      sink,
      ...overrides,
    });
    return { reply, seen };
  } finally {
    await proxy.close();
  }
}

describe("Anthropic Messages", () => {
  const toolTurn: Respond = (_body, res) =>
    sse(res, [
      ["message_start", { type: "message_start", message: { usage: { input_tokens: 10, cache_creation_input_tokens: 200, cache_read_input_tokens: 4_000, output_tokens: 1 } } }],
      ["content_block_start", { type: "content_block_start", index: 0, content_block: { type: "thinking", thinking: "", signature: "" } }],
      ["content_block_delta", { type: "content_block_delta", index: 0, delta: { type: "thinking_delta", thinking: "Check the " } }],
      ["content_block_delta", { type: "content_block_delta", index: 0, delta: { type: "thinking_delta", thinking: "ledger." } }],
      ["content_block_delta", { type: "content_block_delta", index: 0, delta: { type: "signature_delta", signature: "sig-abc" } }],
      ["content_block_stop", { type: "content_block_stop", index: 0 }],
      ["content_block_start", { type: "content_block_start", index: 1, content_block: { type: "text", text: "" } }],
      ["content_block_delta", { type: "content_block_delta", index: 1, delta: { type: "text_delta", text: "Noting it." } }],
      ["content_block_stop", { type: "content_block_stop", index: 1 }],
      ["content_block_start", { type: "content_block_start", index: 2, content_block: { type: "tool_use", id: "toolu_1", name: "record_note", input: {} } }],
      ["content_block_delta", { type: "content_block_delta", index: 2, delta: { type: "input_json_delta", partial_json: '{"text":' } }],
      ["content_block_delta", { type: "content_block_delta", index: 2, delta: { type: "input_json_delta", partial_json: '"March"}' } }],
      ["content_block_stop", { type: "content_block_stop", index: 2 }],
      ["message_delta", { type: "message_delta", delta: { stop_reason: "tool_use" }, usage: { output_tokens: 42 } }],
      ["message_stop", { type: "message_stop" }],
    ]);

  test("a summary shows Claude the turn as a record, replaying none of its thinking", async () => {
    respond = (_body, res) =>
      sse(res, [
        ["message_start", { type: "message_start", message: { usage: { input_tokens: 50, output_tokens: 1 } } }],
        ["content_block_start", { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } }],
        ["content_block_delta", { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "Noted March." } }],
        ["content_block_stop", { type: "content_block_stop", index: 0 }],
        ["message_delta", { type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 5 } }],
        ["message_stop", { type: "message_stop" }],
      ]);
    // Claude binds each thinking block to everything sent before it: a summary
    // that replayed them around an emptied result would be refused.
    const history: HarnessMessage[] = [
      { role: "user", parts: [{ type: "text", text: "Do the work." }] },
      {
        role: "assistant",
        text: "Noting it.",
        calls: [{ id: "toolu_1", name: "record_note", arguments: '{"text":"March"}' }],
        replay: [
          { type: "thinking", thinking: "Check the ledger.", signature: "sig-abc" },
          { type: "text", text: "Noting it." },
          { type: "tool_use", id: "toolu_1", name: "record_note", input: { text: "March" } },
        ],
      },
      {
        role: "tool",
        results: [{ callId: "toolu_1", name: "record_note", content: "Noted: March", isError: false, images: [] }],
      },
    ];
    let carried = "";
    await send(async (request) => {
      const summarized = await summarizeTurn({
        adapter: anthropicMessages,
        request,
        messages: history,
        budgetTokens: 10_000,
      });
      carried = JSON.stringify(summarized.messages);
      return { text: "", calls: [], stop: "end_turn", usage: null };
    }, "anthropic");
    const body = bodies[0] as {
      messages: Array<{ role: string; content: Array<{ type: string }> }>;
      tools?: unknown;
      tool_choice?: unknown;
    };
    assert.equal(body.tools, undefined, "a summary is offered no tools");
    assert.equal(body.messages.length, 1);
    assert.deepEqual([...new Set(body.messages[0].content.map((block) => block.type))], ["text"]);
    const asked = JSON.stringify(body.messages);
    assert.doesNotMatch(asked, /sig-abc|Check the ledger/, "no thinking is replayed");
    assert.match(asked, /record_note returned: Noted: March/);
    assert.match(carried, /Noted March\./);
  });

  test("reads thinking, text, a tool call and the cached prompt's full size", async () => {
    respond = toolTurn;
    const { reply, seen } = await send(anthropicMessages, "anthropic");
    assert.equal(reply.text, "Noting it.");
    assert.deepEqual(reply.calls, [{ id: "toolu_1", name: "record_note", arguments: '{"text":"March"}' }]);
    assert.equal(reply.stop, "tool_calls");
    assert.deepEqual(reply.usage, { input: 4_210, output: 42 }, "cached spans count toward the prompt");
    assert.equal(seen.reasoning, "Check the ledger.");
    assert.equal(seen.text, "Noting it.");
    const body = bodies[0];
    assert.deepEqual(body.system, [{ type: "text", text: "You are a test employee.", cache_control: { type: "ephemeral" } }]);
    const tools = body.tools as Array<Record<string, unknown>>;
    assert.deepEqual(tools[0].input_schema, { type: "object", properties: { text: { type: "string" } } });
    assert.deepEqual(tools.at(-1)?.cache_control, { type: "ephemeral" });
    assert.deepEqual(body.tool_choice, { type: "auto" });
    assert.equal(body.max_tokens, 8192);
    assert.equal(body.stream, true);
  });

  test("sends the signed thinking back with the call it led to, and the results as tool_result", async () => {
    respond = toolTurn;
    const first = await send(anthropicMessages, "anthropic");
    bodies.length = 0;
    respond = (_body, res) =>
      sse(res, [
        ["message_start", { type: "message_start", message: { usage: { input_tokens: 50, output_tokens: 1 } } }],
        ["content_block_start", { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } }],
        ["content_block_delta", { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "Done." } }],
        ["content_block_stop", { type: "content_block_stop", index: 0 }],
        ["message_delta", { type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 3 } }],
        ["message_stop", { type: "message_stop" }],
      ]);
    const messages: HarnessMessage[] = [
      { role: "user", parts: [{ type: "text", text: "Do the work." }] },
      { role: "assistant", text: first.reply.text, calls: first.reply.calls, replay: first.reply.replay },
      {
        role: "tool",
        results: [{ callId: "toolu_1", name: "record_note", content: "Noted.", isError: false, images: [] }],
      },
    ];
    const { reply } = await send(anthropicMessages, "anthropic", { messages });
    assert.equal(reply.text, "Done.");
    assert.equal(reply.stop, "end_turn");
    const sent = bodies[0].messages as Array<{ role: string; content: Array<Record<string, unknown>> }>;
    assert.deepEqual(
      sent[1].content.map((block) => block.type),
      ["thinking", "text", "tool_use"],
    );
    assert.equal(sent[1].content[0].signature, "sig-abc");
    assert.equal(sent[1].content[0].thinking, "Check the ledger.");
    assert.deepEqual(sent[1].content[2].input, { text: "March" });
    assert.equal(sent[2].role, "user");
    assert.equal(sent[2].content[0].type, "tool_result");
    assert.equal(sent[2].content[0].tool_use_id, "toolu_1");
    // The two latest messages end on a cache breakpoint; thinking never carries one.
    assert.equal(sent[1].content[0].cache_control, undefined);
    assert.deepEqual(sent[1].content[2].cache_control, { type: "ephemeral" });
    assert.deepEqual(sent[2].content[0].cache_control, { type: "ephemeral" });
  });

  test("writes a thinking budget on top of the reply's ceiling, and an effort as output_config", async () => {
    respond = (_body, res) =>
      sse(res, [
        ["message_start", { type: "message_start", message: { usage: { input_tokens: 5, output_tokens: 1 } } }],
        ["message_delta", { type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 1 } }],
        ["message_stop", { type: "message_stop" }],
      ]);
    await send(anthropicMessages, "anthropic", {
      thinking: { effort: "high", thinking: { type: "enabled", budgetTokens: 16_384 } },
    });
    assert.deepEqual(bodies[0].thinking, { type: "enabled", budget_tokens: 16_384 });
    assert.deepEqual(bodies[0].output_config, { effort: "high" });
    assert.equal(bodies[0].max_tokens, 8192 + 16_384);
    bodies.length = 0;
    await send(anthropicMessages, "anthropic", {
      thinking: { thinking: { type: "adaptive", display: "summarized" }, effort: "low" },
    });
    assert.deepEqual(bodies[0].thinking, { type: "adaptive", display: "summarized" });
    assert.equal(bodies[0].max_tokens, 8192);
  });

  test("an overload streamed after a 200 fails with the provider's words", async () => {
    respond = (_body, res) =>
      sse(res, [
        ["message_start", { type: "message_start", message: { usage: { input_tokens: 5, output_tokens: 1 } } }],
        ["error", { type: "error", error: { type: "overloaded_error", message: "Overloaded" } }],
      ]);
    await assert.rejects(send(anthropicMessages, "anthropic"), (error: ModelRequestError) => {
      assert.match(error.providerDetail ?? "", /overloaded_error/);
      assert.equal(error.status, undefined);
      return true;
    });
  });
});

describe("OpenAI Responses", () => {
  const toolTurn: Respond = (_body, res) =>
    sse(res, [
      [null, { type: "response.created", response: { id: "resp_1" } }],
      [null, { type: "response.reasoning_summary_text.delta", item_id: "rs_1", delta: "Find the " }],
      [null, { type: "response.reasoning_summary_text.delta", item_id: "rs_1", delta: "note tool." }],
      [null, { type: "response.output_item.done", item: { type: "reasoning", id: "rs_1", encrypted_content: "enc-xyz", summary: [{ type: "summary_text", text: "Find the note tool." }] } }],
      [null, { type: "response.output_text.delta", delta: "On it." }],
      [null, { type: "response.output_item.done", item: { type: "message", id: "msg_1", role: "assistant", content: [{ type: "output_text", text: "On it." }] } }],
      [null, { type: "response.function_call_arguments.delta", delta: '{"text":"April"}' }],
      [null, { type: "response.output_item.done", item: { type: "function_call", id: "fc_1", call_id: "call_1", name: "record_note", arguments: '{"text":"April"}' } }],
      [null, { type: "response.completed", response: { status: "completed", usage: { input_tokens: 900, output_tokens: 60 } } }],
    ]);

  test("reads reasoning, text and a call, and asks for nothing to be stored", async () => {
    respond = toolTurn;
    const { reply, seen } = await send(openaiResponses, "openai", {
      thinking: { reasoningEffort: "high", reasoningSummary: "auto" },
      keepReasoning: true,
      maxOutputTokens: null,
    });
    assert.equal(reply.text, "On it.");
    assert.deepEqual(reply.calls, [{ id: "call_1", name: "record_note", arguments: '{"text":"April"}' }]);
    assert.equal(reply.stop, "tool_calls");
    assert.deepEqual(reply.usage, { input: 900, output: 60 });
    assert.equal(seen.reasoning, "Find the note tool.");
    assert.equal(seen.ended, 1);
    const body = bodies[0];
    assert.equal(body.store, false);
    assert.equal(body.instructions, "You are a test employee.");
    assert.deepEqual(body.reasoning, { effort: "high", summary: "auto" });
    assert.deepEqual(body.include, ["reasoning.encrypted_content"]);
    assert.equal(body.max_output_tokens, undefined);
    assert.deepEqual((body.tools as Array<Record<string, unknown>>)[0], {
      type: "function",
      name: "record_note",
      description: "Record a note.",
      parameters: { type: "object", properties: { text: { type: "string" } } },
      strict: false,
    });
  });

  test("sends the encrypted reasoning back before its call, and each result by call id", async () => {
    respond = toolTurn;
    const first = await send(openaiResponses, "openai", { keepReasoning: true });
    bodies.length = 0;
    respond = (_body, res) =>
      sse(res, [
        [null, { type: "response.output_text.delta", delta: "Noted." }],
        [null, { type: "response.completed", response: { usage: { input_tokens: 950, output_tokens: 4 } } }],
      ]);
    await send(openaiResponses, "openai", {
      keepReasoning: true,
      messages: [
        { role: "user", parts: [{ type: "text", text: "Do the work." }] },
        { role: "assistant", text: first.reply.text, calls: first.reply.calls, replay: first.reply.replay },
        {
          role: "tool",
          results: [{ callId: "call_1", name: "record_note", content: "Noted.", isError: false, images: [] }],
        },
      ],
    });
    const input = bodies[0].input as Array<Record<string, unknown>>;
    assert.deepEqual(input.map((item) => item.type ?? item.role), [
      "user",
      "reasoning",
      "assistant",
      "function_call",
      "function_call_output",
    ]);
    assert.deepEqual(input[1], {
      type: "reasoning",
      id: "rs_1",
      encrypted_content: "enc-xyz",
      summary: [{ type: "summary_text", text: "Find the note tool." }],
    });
    assert.equal(input[3].id, undefined, "nothing is stored, so calls go back by content");
    assert.deepEqual(input[4], { type: "function_call_output", call_id: "call_1", output: "Noted." });
  });

  test("an answer cut off at its ceiling stops as length", async () => {
    respond = (_body, res) =>
      sse(res, [
        [null, { type: "response.output_text.delta", delta: "Partial" }],
        [null, { type: "response.incomplete", response: { incomplete_details: { reason: "max_output_tokens" }, usage: { input_tokens: 10, output_tokens: 100 } } }],
      ]);
    const { reply } = await send(openaiResponses, "openai");
    assert.equal(reply.stop, "length");
    assert.equal(reply.text, "Partial");
  });
});

describe("chat completions", () => {
  test("sends a thinking model's reasoning back with the calls it made, and a level as reasoning_effort", async () => {
    respond = (_body, res, index) =>
      sse(
        res,
        index === 0
          ? [
              [null, { choices: [{ index: 0, delta: { role: "assistant", content: "" } }] }],
              [null, { choices: [{ index: 0, delta: { reasoning_content: "Use the tool." } }] }],
              [null, { choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: "c1", type: "function", function: { name: "record_note", arguments: "{}" } }] } }] }],
              [null, { choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }], usage: { prompt_tokens: 30, completion_tokens: 5 } }],
              [null, "[DONE]"],
            ]
          : [
              [null, { choices: [{ index: 0, delta: { content: "Done." } }] }],
              [null, "[DONE]"],
            ],
      );
    const first = await send(chatCompletions, "custom", { thinking: { reasoningEffort: "low" } });
    assert.equal(bodies[0].reasoning_effort, "low");
    assert.equal(first.seen.reasoning, "Use the tool.");
    await send(chatCompletions, "custom", {
      messages: [
        { role: "user", parts: [{ type: "text", text: "Do the work." }] },
        { role: "assistant", text: "", calls: first.reply.calls, replay: first.reply.replay },
        { role: "tool", results: [{ callId: "c1", name: "record_note", content: "ok", isError: false, images: [] }] },
      ],
    });
    const sent = bodies[1].messages as Array<Record<string, unknown>>;
    assert.equal(sent[2].reasoning_content, "Use the tool.");
    assert.equal(sent[2].content, null);
    assert.deepEqual(sent[3], { role: "tool", tool_call_id: "c1", content: "ok" });
  });
});
