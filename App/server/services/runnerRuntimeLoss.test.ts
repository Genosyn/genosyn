import assert from "node:assert/strict";
import { after, afterEach, before, beforeEach, describe, test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { AppDataSource } from "../db/datasource.js";
import { AIEmployee } from "../db/entities/AIEmployee.js";
import { Company } from "../db/entities/Company.js";
import { Notification } from "../db/entities/Notification.js";
import { Routine } from "../db/entities/Routine.js";
import { Run } from "../db/entities/Run.js";
import { addMember } from "../test/accessFixtures.js";
import { closeTestDb, initTestDb, insert, resetTestDb } from "../test/dbHarness.js";
import { insertEmployeeModel } from "../test/modelFixtures.js";
import { agentRuntime } from "./agent/runtime.js";
import { OpenCodeRuntimeLostError } from "./agent/runtimeLoss.js";
import { stopCron } from "./cron.js";
import { isModelAvailable, resetModelAvailabilityForTests } from "./modelAvailability.js";
import { resetModelRunSlotsForTests } from "./modelRunCapacity.js";
import {
  dispatchQueuedRoutineRuns,
  resumeRoutineQueue,
  waitForRoutineQueueIdle,
} from "./routineQueue.js";
import { MAX_RUN_PAUSES, resetRunPausesForTests, restartPauseCount } from "./runPause.js";
import { startRoutineRun } from "./runner.js";
import { overrideRuntimeSettingsForTests } from "./runtimeSettings.js";
import { stopStanddowns } from "./standdowns.js";

/**
 * A Routine Run whose runtime the system ends pauses — it does not fail.
 *
 * On Linux the out-of-memory killer ends the process holding the most memory,
 * often a turn's OpenCode, and the Run used to end as an Error with its work
 * lost. Nobody decided the work should stop, so it takes a restart's pause:
 * back to the queue as the same Run with its transcript and tokens, nothing
 * final recorded, and resumed with a new runtime. A Run cut off again and
 * again ends as an Error that names the memory.
 */

before(initTestDb);
beforeEach(async () => {
  stopCron();
  await waitForRoutineQueueIdle();
  stopStanddowns();
  resetModelRunSlotsForTests();
  resetRunPausesForTests();
  resetModelAvailabilityForTests();
  overrideRuntimeSettingsForTests({ modelAvailability: { resumeIntervalSeconds: 0 } });
  await resetTestDb();
  await resumeRoutineQueue();
});
afterEach(async () => {
  await waitForRoutineQueueIdle();
  resetRunPausesForTests();
  resetModelAvailabilityForTests();
});
after(async () => {
  await waitForRoutineQueueIdle();
  stopStanddowns();
  overrideRuntimeSettingsForTests(null);
  await closeTestDb();
});

type RuntimeParams = Parameters<typeof agentRuntime.run>[0];
type RuntimeResult = Awaited<ReturnType<typeof agentRuntime.run>>;

async function fixture() {
  const company = await insert(Company, { name: "Acme", slug: "acme", ownerId: "owner" });
  await addMember(company.id, "owner");
  const employee = await insert(AIEmployee, {
    companyId: company.id,
    name: "Avery",
    slug: "avery",
    role: "Operations",
  });
  const model = await insertEmployeeModel({
    employeeId: employee.id,
    provider: "anthropic",
    model: "claude-sonnet-4-6",
    authMode: "apikey",
    isActive: true,
    connectedAt: new Date(),
    configJson: "{}",
  });
  const routine = (name: string) =>
    insert(Routine, {
      employeeId: employee.id,
      name,
      slug: name.toLowerCase().replaceAll(" ", "-"),
      cronExpr: "0 9 * * *",
      timeoutSec: 3600,
      body: `${name}: do the work.`,
    });
  return { company, employee, model, routine };
}

/** Grading and lessons go through the runtime too; answer them at once. */
function sideTurn(params: RuntimeParams): RuntimeResult | null {
  if (params.registry.resolve("submit_lesson"))
    return { finalText: "No lesson.", steps: 1, stopReason: "end_turn" };
  if (params.registry.resolve("submit_run_verdict"))
    return { finalText: "No verdict.", steps: 1, stopReason: "end_turn" };
  return null;
}

async function row(runId: string): Promise<Run> {
  return AppDataSource.getRepository(Run).findOneByOrFail({ id: runId });
}

async function waitFor(runId: string, done: (run: Run) => boolean, label: string): Promise<Run> {
  for (let i = 0; i < 800; i++) {
    await waitForRoutineQueueIdle();
    const current = await row(runId);
    if (done(current)) return current;
    await delay(10);
  }
  throw new Error(`Run ${runId} never ${label}.`);
}

const pausedNow = (run: Run) => run.status === "queued" && run.pauseCount > 0;

describe("a Run whose runtime the system ends", () => {
  test("pauses as the same Run, records nothing final, and carries on with a new runtime", async (t) => {
    const { model, routine } = await fixture();
    const sweep = await routine("Nightly Ledger Sweep");
    let turn = 0;
    let resumedBrief = "";
    t.mock.method(agentRuntime, "run", async (params: RuntimeParams) => {
      const side = sideTurn(params);
      if (side) return side;
      turn += 1;
      if (turn === 1) {
        params.callbacks?.onText?.("Reconciled March. Posted 4 entries.\n");
        params.callbacks?.onUsage?.({ inputTokens: 2_000, outputTokens: 200 });
        throw new OpenCodeRuntimeLostError("SIGKILL", true);
      }
      resumedBrief = JSON.stringify(params.messages);
      params.callbacks?.onUsage?.({ inputTokens: 300, outputTokens: 30 });
      params.callbacks?.onText?.("Reconciled April too. Done.");
      return { finalText: "Reconciled March and April.", steps: 2, stopReason: "end_turn" };
    });

    const { run: accepted, completion } = await startRoutineRun(sweep, { triggerKind: "schedule" });
    const paused = await waitFor(accepted.id, pausedNow, "paused");
    assert.equal(paused.status, "queued");
    assert.equal(paused.pauseReason, "runtime");
    assert.equal(paused.pauseCount, 1);
    assert.equal(paused.outagePauses, 0, "not a model outage");
    assert.equal(paused.errorKind, null, "not an Error");
    assert.equal(paused.finishedAt, null);
    assert.equal(paused.retryAt, null, "no retry spent");
    assert.equal(paused.outcomeVerdict, null, "no verdict");
    assert.equal(paused.queueActiveEmployeeId, null);
    assert.equal(paused.tokensIn, 2_000);
    assert.match(paused.logContent, /Reconciled March\. Posted 4 entries\./);
    const remaining = paused.pauseRemainingMs ?? 0;
    assert.ok(remaining > 59 * 60_000 && remaining <= 60 * 60_000, String(remaining));
    assert.ok(isModelAvailable(model), "the model was not marked unavailable");
    assert.equal(restartPauseCount(paused), 1, "it counts toward the restart bound");

    // The scheduler's next pass — or the slot it freed — starts it again.
    await dispatchQueuedRoutineRuns();
    const finished = await completion;
    assert.equal(turn, 2, "one turn lost, one that finished");
    assert.equal(finished.id, accepted.id, "the same Run carried on");
    assert.equal(finished.status, "completed", finished.logContent);
    assert.equal(finished.errorKind, null);
    assert.equal(finished.pauseCount, 1);
    assert.equal(finished.tokensIn, 2_300);
    assert.equal(finished.tokensOut, 230);

    const log = finished.logContent;
    assert.match(
      log,
      /\[paused\] The server ran out of memory, and the system stopped the program running this work \(OpenCode, SIGKILL\)\. This Run keeps its transcript/,
    );
    assert.ok(
      log.indexOf("Posted 4 entries") < log.indexOf("[paused]") &&
        log.indexOf("[paused]") < log.indexOf("[resumed] A new runtime has started") &&
        log.indexOf("[resumed]") < log.indexOf("Reconciled April too"),
      "one transcript, in order",
    );
    assert.match(resumedBrief, /Resume this Run after its runtime was stopped/);
    assert.match(resumedBrief, /Reconciled March\. Posted 4 entries\./, "its transcript");
    assert.equal(await AppDataSource.getRepository(Run).countBy({ routineId: sweep.id }), 1);
    assert.equal(
      await AppDataSource.getRepository(Notification).countBy({ kind: "run_failed" }),
      0,
      "no failure alert",
    );
    assert.equal(
      (await AppDataSource.getRepository(Routine).findOneByOrFail({ id: sweep.id }))
        .consecutiveFailures ?? 0,
      0,
    );
  });

  test("cut off again and again, it ends as an Error that names the memory", async (t) => {
    const { routine } = await fixture();
    const flaky = await routine("Heavy Import");
    let turns = 0;
    t.mock.method(agentRuntime, "run", async (params: RuntimeParams) => {
      const side = sideTurn(params);
      if (side) return side;
      turns += 1;
      throw new OpenCodeRuntimeLostError("SIGKILL", true);
    });
    const { run: accepted, completion } = await startRoutineRun(flaky, { triggerKind: "manual" });
    let ended: Run | null = null;
    void completion.then((run) => {
      ended = run;
    });
    for (let pass = 0; pass <= MAX_RUN_PAUSES + 1 && !ended; pass++) {
      await waitFor(accepted.id, (run) => pausedNow(run) || run.status === "error", "stopped");
      await dispatchQueuedRoutineRuns();
      await waitForRoutineQueueIdle();
    }
    ended = await completion;
    assert.equal(ended.id, accepted.id);
    assert.equal(turns, MAX_RUN_PAUSES + 1, "it resumed as often as a restart may, then stopped");
    assert.equal(ended.status, "error");
    assert.equal(ended.errorKind, "runtime");
    assert.equal(ended.pauseCount, MAX_RUN_PAUSES);
    assert.match(ended.logContent, /has been cut off 6 times, so it stops here rather than resuming again/);
    assert.match(ended.diagnosticsJson ?? "", /The server ran out of memory while running this work\./);
    assert.match(ended.diagnosticsJson ?? "", /Give the Genosyn host or container more memory/);
    const settled = await waitFor(accepted.id, (run) => run.status === "error", "ended");
    assert.ok(settled.finishedAt instanceof Date);
  });
});
