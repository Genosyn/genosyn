import assert from "node:assert/strict";
import { after, afterEach, before, describe, test } from "node:test";
import { createServer, type Server } from "node:http";
import type { AIModel } from "../../../db/entities/AIModel.js";
import { encryptSecret } from "../../../lib/secret.js";
import { closeTestDb, initTestDb } from "../../../test/dbHarness.js";
import { overrideRuntimeSettingsForTests } from "../../runtimeSettings.js";
import { agentRuntime } from "../runtime.js";
import { buildRegistry, residentOnlyRegistry } from "../tools/toolRegistry.js";
import type { AgentTool, CompactionInfo, ModelRetryInfo, StreamCallbacks, ToolResult } from "../types.js";
import { SUMMARY_REQUEST } from "./compaction.js";
import { runHarnessTurn, SILENT_STOP_NUDGE, type HarnessTurnParams } from "./turn.js";

/**
 * Genosyn's harness loop against a fake OpenAI-compatible server, through the
 * real model proxy and the real tool registry: the steps, tool dispatch,
 * retries, compaction and stopping a turn. The provider wire formats
 * themselves are pinned in `adapters.test.ts`.
 */

type Delta = Record<string, unknown>;
/** What the fake server answers one request with. */
type Answer = {
  deltas: Delta[];
  finish?: string;
  status?: number;
  body?: string;
  holdMs?: number;
  promptTokens?: number;
  headers?: Record<string, string>;
};

let server: Server;
let baseURL = "";
const requests: Array<Record<string, unknown>> = [];
let script: (request: Record<string, unknown>, index: number) => Answer = () => ({
  deltas: [{ content: "Hello" }],
});

before(async () => {
  await initTestDb();
  server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(Buffer.from(chunk));
    const body = JSON.parse(Buffer.concat(chunks).toString()) as Record<string, unknown>;
    requests.push(body);
    const answer = script(body, requests.length - 1);
    if (answer.status) {
      res
        .writeHead(answer.status, { "Content-Type": "application/json", ...answer.headers })
        .end(answer.body ?? "{}");
      return;
    }
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    const send = (delta: Delta, finish: string | null = null, usage?: object) =>
      res.write(
        `data: ${JSON.stringify({ id: "c", object: "chat.completion.chunk", created: 1, model: "fixture", choices: [{ index: 0, delta, finish_reason: finish }], ...(usage ? { usage } : {}) })}\n\n`,
      );
    send({ role: "assistant", content: "" });
    if (answer.holdMs) await new Promise((resolve) => setTimeout(resolve, answer.holdMs));
    for (const delta of answer.deltas) send(delta);
    const prompt = answer.promptTokens ?? 120;
    send({}, answer.finish ?? "stop", { prompt_tokens: prompt, completion_tokens: 7, total_tokens: prompt + 7 });
    res.end("data: [DONE]\n\n");
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  baseURL = `http://127.0.0.1:${(server.address() as { port: number }).port}/v1`;
});
afterEach(() => {
  requests.length = 0;
  overrideRuntimeSettingsForTests(null);
});
after(async () => {
  server.closeAllConnections();
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await closeTestDb();
});

function customModel(contextWindow = 32_000): AIModel {
  return {
    id: "model-1",
    companyId: "co-1",
    provider: "custom",
    model: "fixture",
    authMode: "customEndpoint",
    contextWindow,
    configJson: JSON.stringify({
      baseURLEncrypted: encryptSecret(baseURL, "co-1"),
      baseURLPreview: "127.0.0.1",
      modelId: "fixture",
    }),
  } as AIModel;
}

function params(overrides: Partial<HarnessTurnParams> = {}): HarnessTurnParams {
  // The fake server listens on loopback, which outbound URLs refuse unless allowed.
  overrideRuntimeSettingsForTests({ network: { privateHostAllowlist: ["127.0.0.1"] } });
  return {
    model: customModel(),
    system: "You are a test employee.",
    messages: [{ role: "user", content: [{ type: "text", text: "Do the work." }] }],
    registry: residentOnlyRegistry([]),
    maxSteps: null,
    // A chat-length turn: an unreachable fake fails at once instead of waiting.
    waitForModel: false,
    ...overrides,
  };
}

function recorder() {
  const seen = {
    text: "",
    reasoning: "",
    tools: [] as string[],
    results: [] as ToolResult[],
    usage: 0,
    retries: [] as ModelRetryInfo[],
    compactions: [] as CompactionInfo[],
  };
  const callbacks: StreamCallbacks = {
    onText: (delta) => (seen.text += delta),
    onReasoning: (delta) => (seen.reasoning += delta),
    onToolUse: (name, input) => seen.tools.push(`${name} ${JSON.stringify(input)}`),
    onToolResult: (_name, result) => seen.results.push(result),
    onUsage: (usage) => (seen.usage += usage.inputTokens),
    onModelRetry: (info) => seen.retries.push(info),
    onCompact: (info) => seen.compactions.push(info),
  };
  return { seen, callbacks };
}

function noteTool(calls: Array<Record<string, unknown>>, output = (input: Record<string, unknown>) => `Noted: ${String(input.text)}`): AgentTool {
  return {
    name: "record_note",
    description: "Record a note.",
    inputSchema: { type: "object", properties: { text: { type: "string" } }, required: ["text"] },
    run: async (input) => {
      calls.push(input);
      return { content: output(input) };
    },
  };
}

const toolCall = (name: string, args: string, index = 0, id = `call_${index}`): Delta => ({
  tool_calls: [{ index, id, type: "function", function: { name, arguments: args } }],
});

describe("a turn", () => {
  test("streams a reply and its thinking, and reports what it cost", async () => {
    script = () => ({
      deltas: [{ reasoning_content: "Let me " }, { reasoning_content: "think." }, { content: "All " }, { content: "done." }],
    });
    const { seen, callbacks } = recorder();
    const result = await runHarnessTurn(params({ callbacks }));
    assert.deepEqual(result, { finalText: "All done.", steps: 1, stopReason: "end_turn" });
    assert.equal(seen.text, "All done.");
    assert.equal(seen.reasoning, "Let me think.");
    assert.equal(seen.usage, 120);
    const messages = requests[0].messages as Array<{ role: string; content: unknown }>;
    assert.deepEqual(messages[0], { role: "system", content: "You are a test employee." });
    assert.match(String(messages[1].content), /Current request:\n\nDo the work\./);
  });

  test("is what the shared runtime boundary runs", () => {
    assert.equal(agentRuntime.run, runHarnessTurn);
  });

  test("runs the registry's tools in order and gives the model their results", async () => {
    const calls: Array<Record<string, unknown>> = [];
    script = (_request, index) =>
      index === 0
        ? {
            deltas: [
              toolCall("record_note", '{"text":"fir', 0),
              { tool_calls: [{ index: 0, function: { arguments: 'st"}' } }] },
              toolCall("record_note", '{"text":"second"}', 1),
            ],
            finish: "tool_calls",
          }
        : { deltas: [{ content: "Both noted." }] };
    const registry = residentOnlyRegistry([noteTool(calls)]);
    registry.resultNotice = () => "Time check: plenty left.";
    const { seen, callbacks } = recorder();
    const result = await runHarnessTurn(params({ registry, callbacks }));
    assert.equal(result.finalText, "Both noted.");
    assert.equal(result.steps, 2);
    assert.deepEqual(calls, [{ text: "first" }, { text: "second" }]);
    assert.deepEqual(seen.tools, ['record_note {"text":"first"}', 'record_note {"text":"second"}']);
    const followUp = requests[1].messages as Array<Record<string, unknown>>;
    assert.deepEqual(
      followUp.filter((message) => message.role === "tool").map((message) => message.content),
      ["Noted: first\n\nTime check: plenty left.", "Noted: second\n\nTime check: plenty left."],
    );
  });

  test("reaches a deferred tool by name, and tells the model about one that does not exist", async () => {
    const calls: Array<Record<string, unknown>> = [];
    script = (_request, index) =>
      index === 0
        ? {
            deltas: [toolCall("record_note", '{"text":"deferred"}', 0), toolCall("no_such_tool", "{}", 1)],
            finish: "tool_calls",
          }
        : { deltas: [{ content: "Done." }] };
    const registry = buildRegistry({ resident: [], deferred: [noteTool(calls)], aliases: [], domains: [], fromSkills: [] });
    const { seen, callbacks } = recorder();
    await runHarnessTurn(params({ registry, callbacks }));
    assert.deepEqual(calls, [{ text: "deferred" }]);
    assert.equal(seen.results[1].isError, true);
    assert.match(seen.results[1].content, /There is no tool named no_such_tool/);
    assert.equal(requests[0].tools, undefined, "a deferred tool is not on the wire");
  });

  test("feeds back arguments that are not JSON instead of failing the turn", async () => {
    script = (_request, index) =>
      index === 0
        ? { deltas: [toolCall("record_note", '{"text": broken')], finish: "tool_calls" }
        : { deltas: [{ content: "Fixed it." }] };
    const { seen, callbacks } = recorder();
    const result = await runHarnessTurn(params({ registry: residentOnlyRegistry([noteTool([])]), callbacks }));
    assert.equal(result.finalText, "Fixed it.");
    assert.match(seen.results[0].content, /not valid JSON/);
  });

  test("cuts a tool result to what the context window can hold", async () => {
    script = (_request, index) =>
      index === 0
        ? { deltas: [toolCall("record_note", '{"text":"big"}')], finish: "tool_calls" }
        : { deltas: [{ content: "Read it." }] };
    await runHarnessTurn(
      params({ registry: residentOnlyRegistry([noteTool([], () => "x".repeat(100_000))]) }),
    );
    const result = (requests[1].messages as Array<Record<string, unknown>>).find((m) => m.role === "tool");
    const content = String(result?.content);
    assert.ok(content.length < 30_000, String(content.length));
    assert.match(content, /more characters were cut\. Ask for a narrower result\./);
  });

  test("stops at its step limit, and asks once more after a silent stop", async () => {
    script = () => ({ deltas: [toolCall("record_note", '{"text":"again"}')], finish: "tool_calls" });
    const limited = await runHarnessTurn(params({ registry: residentOnlyRegistry([noteTool([])]), maxSteps: 2 }));
    assert.equal(limited.stopReason, "max_steps");
    assert.equal(limited.steps, 2);

    requests.length = 0;
    script = (_request, index) =>
      index === 0 ? { deltas: [{ reasoning_content: "Hmm." }] } : { deltas: [{ content: "Report." }] };
    let nudged = 0;
    const result = await runHarnessTurn(params({ callbacks: { onSilentStop: () => (nudged += 1) } }));
    assert.equal(nudged, 1);
    assert.equal(result.finalText, "Report.");
    assert.ok(JSON.stringify(requests[1].messages).includes(SILENT_STOP_NUDGE.slice(0, 40)));
  });

  test("refuses the same call made again and again, and records the refusal", async () => {
    const calls: Array<Record<string, unknown>> = [];
    script = (_request, index) =>
      index < 4
        ? { deltas: [toolCall("record_note", '{"text":"loop"}')], finish: "tool_calls" }
        : { deltas: [{ content: "Stopped." }] };
    const { seen, callbacks } = recorder();
    await runHarnessTurn(params({ registry: residentOnlyRegistry([noteTool(calls)]), callbacks }));
    assert.equal(calls.length, 2, "the third identical call never ran");
    assert.match(seen.results.at(-1)?.content ?? "", /exact call was just made several times/);
  });

  test("ends quietly when the turn is stopped mid-stream", async () => {
    script = () => ({ deltas: [{ content: "partial" }], holdMs: 2_000 });
    const controller = new AbortController();
    setTimeout(() => controller.abort(), 200);
    const result = await runHarnessTurn(params({ signal: controller.signal }));
    assert.equal(result.stopReason, "aborted");
  });

  test("a reply cut off at its ceiling ends as length", async () => {
    script = () => ({ deltas: [{ content: "Half a repo" }], finish: "length" });
    const result = await runHarnessTurn(params());
    assert.equal(result.stopReason, "length");
  });
});

describe("a model that fails", () => {
  test("is asked again after a transient failure, waiting what it asks", async () => {
    script = (_request, index) =>
      index < 2
        ? { deltas: [], status: 529, body: JSON.stringify({ error: { type: "overloaded_error", message: "Overloaded" } }), headers: { "retry-after-ms": "10" } }
        : { deltas: [{ content: "Back." }] };
    const { seen, callbacks } = recorder();
    const result = await runHarnessTurn(params({ callbacks }));
    assert.equal(result.finalText, "Back.");
    assert.equal(requests.length, 3);
    assert.deepEqual(
      seen.retries.map((retry) => [retry.attempt, retry.reason, retry.delayMs]),
      [
        [2, "HTTP 529", 10],
        [3, "HTTP 529", 10],
      ],
    );
  });

  test("fails at once on a refusal of the request, with its status for the error formatter", async () => {
    script = () => ({ deltas: [], status: 400, body: JSON.stringify({ error: { message: "max_tokens is too large" } }) });
    await assert.rejects(runHarnessTurn(params()), (error: Error & { status?: number; providerDetail?: string }) => {
      assert.equal(error.status, 400);
      assert.match(error.providerDetail ?? "", /max_tokens is too large/);
      return true;
    });
    assert.equal(requests.length, 1, "no retry");
  });
});

describe("a context window that fills", () => {
  test("empties old tool results first, then summarizes the turn and carries on", async () => {
    const calls: Array<Record<string, unknown>> = [];
    let summarized = false;
    script = (request, index) => {
      const asked = JSON.stringify(request.messages);
      if (asked.includes(SUMMARY_REQUEST.slice(0, 40))) {
        summarized = true;
        assert.equal(request.tools, undefined, "a summary is offered no tools");
        return { deltas: [{ content: "Noted steps 1–6 for March." }] };
      }
      if (summarized) return { deltas: [{ content: "Finished from the summary." }] };
      // Each step reports a fuller prompt until it crosses the ceiling.
      return {
        deltas: [toolCall("record_note", JSON.stringify({ text: `step ${index}` }))],
        finish: "tool_calls",
        promptTokens: index < 6 ? 5_000 : 31_000,
      };
    };
    const { seen, callbacks } = recorder();
    const result = await runHarnessTurn(
      params({ registry: residentOnlyRegistry([noteTool(calls, () => "y".repeat(2_000))]), callbacks }),
    );
    assert.equal(result.finalText, "Finished from the summary.");
    assert.ok(summarized, "the turn was summarized");
    assert.deepEqual(
      seen.compactions.map((info) => info.reason),
      ["budget", "budget"],
      "results emptied, then the turn summarized",
    );
    // The request after the summary carries the brief and the summary, not the old steps.
    const after = requests.at(-1)!.messages as Array<{ role: string; content: unknown }>;
    assert.equal(after.length, 2);
    assert.match(String(after[1].content), /Do the work\./);
    assert.match(String(after[1].content), /Noted steps 1–6 for March\./);
    assert.equal(after[0].role, "system");
  });

  test("summarizes after each overflow the provider reports, but not twice in a row", async () => {
    const calls: Array<Record<string, unknown>> = [];
    const overflow = {
      deltas: [],
      status: 400,
      body: JSON.stringify({ error: { message: "This model's maximum context length is 32000 tokens." } }),
    };
    // Steps, then an overflow; a summary; steps; another overflow; a summary; done.
    const plan = ["tool", "tool", "overflow", "summary", "tool", "overflow", "summary", "done"];
    script = (_request, index) => {
      const step = plan[index];
      if (step === "overflow") return overflow;
      if (step === "summary") return { deltas: [{ content: `Summary ${index}.` }] };
      if (step === "done") return { deltas: [{ content: "Finished." }] };
      return {
        deltas: [toolCall("record_note", JSON.stringify({ text: `step ${index}` }))],
        finish: "tool_calls",
      };
    };
    const { seen, callbacks } = recorder();
    const result = await runHarnessTurn(
      params({ registry: residentOnlyRegistry([noteTool(calls)]), callbacks }),
    );
    assert.equal(result.finalText, "Finished.");
    assert.deepEqual(
      seen.compactions.map((info) => info.reason),
      ["overflow", "overflow"],
    );
    assert.equal(calls.length, 3);

    // An overflow right after a summary means the summary did not help: the turn fails.
    requests.length = 0;
    const again = ["tool", "overflow", "summary", "overflow"];
    script = (_request, index) => {
      const step = again[index];
      if (step === "overflow") return overflow;
      if (step === "summary") return { deltas: [{ content: "Summary." }] };
      return {
        deltas: [toolCall("record_note", JSON.stringify({ text: `step ${index}` }))],
        finish: "tool_calls",
      };
    };
    await assert.rejects(
      runHarnessTurn(params({ registry: residentOnlyRegistry([noteTool([])]) })),
      (error: Error & { status?: number }) => {
        assert.equal(error.status, 400);
        return true;
      },
    );
    assert.equal(requests.length, 4);
  });
});
