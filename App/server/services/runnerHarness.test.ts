import assert from "node:assert/strict";
import { after, afterEach, before, beforeEach, test } from "node:test";
import { createServer, type Server } from "node:http";
import { config } from "../../config.js";
import { createApp } from "../app.js";
import { AIEmployee } from "../db/entities/AIEmployee.js";
import { Company } from "../db/entities/Company.js";
import { Routine } from "../db/entities/Routine.js";
import { encryptSecret } from "../lib/secret.js";
import { addMember } from "../test/accessFixtures.js";
import { closeTestDb, initTestDb, insert, resetTestDb } from "../test/dbHarness.js";
import { insertEmployeeModel } from "../test/modelFixtures.js";
import { stopCron } from "./cron.js";
import { resetModelAvailabilityForTests } from "./modelAvailability.js";
import { resetModelRunSlotsForTests } from "./modelRunCapacity.js";
import { resumeRoutineQueue, waitForRoutineQueueIdle } from "./routineQueue.js";
import { resetRunPausesForTests } from "./runPause.js";
import { startRoutineRun } from "./runner.js";
import { overrideRuntimeSettingsForTests } from "./runtimeSettings.js";
import { stopStanddowns } from "./standdowns.js";

/**
 * A whole Routine Run on a custom model through Genosyn's harness — the real
 * runner, the real company tools behind the Run's token, and the real Run log.
 */

let server: Server;
let app: Server;
let port = 0;
let baseURL = "";
const requests: Array<Record<string, unknown>> = [];

before(async () => {
  await initTestDb();
  // Company tools reach the API over loopback, at the configured port.
  port = config.port;
  app = createApp().listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => app.once("listening", () => resolve()));
  // Boot config is read-only by type; this test points loopback calls at its own server.
  (config as { port: number }).port = (app.address() as { port: number }).port;
  server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(Buffer.from(chunk));
    const body = JSON.parse(Buffer.concat(chunks).toString()) as Record<string, unknown>;
    requests.push(body);
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    const send = (delta: Record<string, unknown>, finish: string | null = null, usage?: object) =>
      res.write(
        `data: ${JSON.stringify({ id: "c", object: "chat.completion.chunk", created: 1, model: "qwen", choices: [{ index: 0, delta, finish_reason: finish }], ...(usage ? { usage } : {}) })}\n\n`,
      );
    send({ role: "assistant", content: "" });
    const prior = (body.messages as Array<{ role: string }>).filter((m) => m.role === "tool").length;
    if (prior === 0) {
      send({ reasoning_content: "I should save my progress first." });
      send({ content: "Saving progress.\n" });
      send({
        tool_calls: [
          {
            index: 0,
            id: "call_checkpoint",
            type: "function",
            function: {
              name: "save_run_checkpoint",
              arguments: JSON.stringify({
                state: "complete",
                completed: "Reconciled March and April.",
                remaining: "",
                resume: "",
                progressKey: "2026-04",
              }),
            },
          },
        ],
      });
      send({}, "tool_calls", { prompt_tokens: 4_000, completion_tokens: 60, total_tokens: 4_060 });
    } else {
      send({ content: "Reconciled March and April." });
      send({}, "stop", { prompt_tokens: 4_200, completion_tokens: 12, total_tokens: 4_212 });
    }
    res.end("data: [DONE]\n\n");
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  baseURL = `http://127.0.0.1:${(server.address() as { port: number }).port}/v1`;
});
beforeEach(async () => {
  stopCron();
  await waitForRoutineQueueIdle();
  stopStanddowns();
  resetModelRunSlotsForTests();
  resetRunPausesForTests();
  resetModelAvailabilityForTests();
  await resetTestDb();
  await resumeRoutineQueue();
  requests.length = 0;
});
afterEach(async () => {
  await waitForRoutineQueueIdle();
  overrideRuntimeSettingsForTests(null);
});
after(async () => {
  await waitForRoutineQueueIdle();
  stopStanddowns();
  server.closeAllConnections();
  await new Promise<void>((resolve) => server.close(() => resolve()));
  app.closeAllConnections();
  await new Promise<void>((resolve) => app.close(() => resolve()));
  (config as { port: number }).port = port;
  await closeTestDb();
});

test("a Routine Run on a custom model works its tools through the harness and finishes", async () => {
  overrideRuntimeSettingsForTests({
    network: { privateHostAllowlist: ["127.0.0.1"] },
  });
  const company = await insert(Company, { name: "Acme", slug: "acme", ownerId: "owner" });
  await addMember(company.id, "owner");
  const employee = await insert(AIEmployee, {
    companyId: company.id,
    name: "Avery",
    slug: "avery",
    role: "Operations",
  });
  await insertEmployeeModel({
    employeeId: employee.id,
    provider: "custom",
    model: "qwen",
    authMode: "customEndpoint",
    isActive: true,
    connectedAt: new Date(),
    contextWindow: 262_144,
    configJson: JSON.stringify({
      baseURLEncrypted: encryptSecret(baseURL, company.id),
      baseURLPreview: "127.0.0.1",
      modelId: "qwen",
    }),
  });
  const routine = await insert(Routine, {
    employeeId: employee.id,
    name: "Nightly Ledger Sweep",
    slug: "nightly-ledger-sweep",
    cronExpr: "0 9 * * *",
    timeoutSec: 3600,
    body: "Reconcile the ledger, saving progress as you go.",
  });

  const { completion } = await startRoutineRun(routine, { triggerKind: "manual" });
  const run = await completion;

  assert.equal(run.status, "completed", run.logContent);
  assert.equal(requests.length, 2, "one request to call the tool, one to report");
  // Company tools go to the model under their own names.
  const offered = (requests[0].tools as Array<{ function: { name: string } }>).map(
    (tool) => tool.function.name,
  );
  assert.ok(offered.includes("save_run_checkpoint"), offered.join(", "));
  assert.ok(!offered.some((name) => name.startsWith("genosyn_")));
  // The real tool ran under the Run's own authority and recorded its progress.
  assert.match(run.checkpointJson ?? "", /"progressKey":"2026-04"/);
  assert.match(run.logContent, /\[tool\] save_run_checkpoint/);
  assert.match(run.logContent, /Reconciled March and April\./);
  assert.match(run.logContent, /\[tool:save_run_checkpoint\] ok/);
  assert.equal(run.tokensIn, 8_200);
  assert.equal(run.tokensOut, 72);
  // The tool result went back to the model as a tool message.
  const toolMessage = (requests[1].messages as Array<{ role: string; content: string }>).find(
    (message) => message.role === "tool",
  );
  assert.ok(toolMessage, "the second request carries the tool's result");
});
