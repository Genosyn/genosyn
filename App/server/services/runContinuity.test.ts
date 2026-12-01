import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, beforeEach, test } from "node:test";

import { AIEmployee } from "../db/entities/AIEmployee.js";
import { Company } from "../db/entities/Company.js";
import { Routine } from "../db/entities/Routine.js";
import { Run } from "../db/entities/Run.js";
import { closeTestDb, initTestDb, insert, resetTestDb } from "../test/dbHarness.js";
import {
  composeLastRunBlock,
  lastConcludedRun,
  renderLastRunBlock,
} from "./runContinuity.js";
import { routineBriefForSystem, SYSTEM_BRIEF_MAX_CHARS } from "./runner.js";
import { workSummaryLogLine } from "./runWorkSummary.js";

/**
 * A Run opens with what the last Run of its Routine concluded — its own report,
 * what it left unfinished and what it meant to do next — as words to check,
 * not facts to act on. And its brief stays in its system prompt, so a long
 * conversation compacted to fit the model's window keeps it.
 */

before(initTestDb);
after(closeTestDb);

let routine: Routine;
const hour = 60 * 60_000;

beforeEach(async () => {
  await resetTestDb();
  const company = await insert(Company, { name: "Seller", slug: "seller", ownerId: "owner" });
  const employee = await insert(AIEmployee, {
    companyId: company.id,
    name: "Jo",
    slug: "jo",
    role: "Sales",
    soulBody: "",
  });
  routine = await insert(Routine, {
    employeeId: employee.id,
    name: "Daily inbox review",
    slug: "daily-inbox-review",
    cronExpr: "0 9 * * *",
    body: "Review the sales inbox and follow up on open threads.",
    acceptanceCriteria: "Every thread from the last day has a reply or a note.",
  });
});

async function finishedRun(overrides: Partial<Run> = {}): Promise<Run> {
  return insert(Run, {
    routineId: routine.id,
    employeeId: routine.employeeId,
    startedAt: new Date(Date.now() - 20 * hour),
    finishedAt: new Date(Date.now() - 19 * hour),
    status: "completed",
    triggerKind: "schedule",
    logContent: [
      "[2026-11-30T09:00:00.000Z] run started",
      "[tool] search_mail {}",
      "Reviewed 14 threads. Bigburger's MSA is fully signed; Northwind still owes the security questionnaire.",
      "Left Acme's pricing question for tomorrow.",
      "[tokens] in=1200 out=300",
      workSummaryLogLine("Reviewed 14 threads."),
    ].join("\n"),
    ...overrides,
  });
}

test("the brief carries the last Run's own report, unfinished work and next step", async () => {
  await finishedRun({
    checkpointJson: JSON.stringify({
      state: "continue",
      completed: "Threads up to Thursday.",
      remaining: "Acme's pricing question.",
      resume: "Answer Acme from the pricing sheet.",
      progressKey: "thread-14",
    }),
    status: "failed",
    outcomeVerdict: "unclear",
  });
  const block = await composeLastRunBlock({ id: randomUUID(), routineId: routine.id, triggerKind: "schedule" });
  assert.ok(block);
  assert.match(block, /^## Where the last Run left off/);
  assert.match(block, /ended with work unfinished; it was graded unclear against its criteria\./);
  assert.match(block, /> Reviewed 14 threads\. Bigburger's MSA is fully signed/);
  assert.doesNotMatch(block, /\[work-summary\]|\[tokens\]/, "runtime lines are not the report");
  assert.match(block, /Left unfinished: Acme's pricing question\./);
  assert.match(block, /It meant to go on with: Answer Acme from the pricing sheet\./);
  assert.match(block, /check anything time-sensitive at its source/);
});

test("the last Run is the newest that concluded: a hand-off or a skip is not one", async () => {
  const concluded = await finishedRun();
  await finishedRun({ status: "continued", finishedAt: new Date(Date.now() - 2 * hour) });
  await finishedRun({ status: "skipped", finishedAt: new Date(Date.now() - hour) });
  const current = await insert(Run, {
    routineId: routine.id,
    employeeId: routine.employeeId,
    startedAt: new Date(),
    status: "running",
    triggerKind: "schedule",
    logContent: "",
  });
  assert.equal((await lastConcludedRun(routine.id, current.id))?.id, concluded.id);
});

test("a first Run, and a continuation, open without the block", async () => {
  assert.equal(
    await composeLastRunBlock({ id: randomUUID(), routineId: routine.id, triggerKind: "schedule" }),
    null,
  );
  await finishedRun();
  assert.equal(
    await composeLastRunBlock({ id: randomUUID(), routineId: routine.id, triggerKind: "continuation" }),
    null,
    "a continuation has its parent's checkpoint instead",
  );
});

test("a Run that left nothing to say leaves no block", async () => {
  const silent = await finishedRun({ logContent: "[tool] search_mail {}" });
  assert.equal(renderLastRunBlock(silent), null);
});

test("the report is redacted and bounded", async () => {
  const run = await finishedRun({
    logContent: `Done. The vault password: hunter2-very-secret. ${"More detail. ".repeat(400)}`,
  });
  const block = renderLastRunBlock(run) ?? "";
  assert.doesNotMatch(block, /hunter2-very-secret/);
  assert.ok(block.length < 2_600, `bounded, was ${block.length}`);
});

test("the system prompt repeats the brief, bounded, with what to do after compaction", () => {
  const section = routineBriefForSystem(routine);
  assert.match(section, /^## This Run's brief/);
  assert.match(section, /Routine "Daily inbox review"/);
  assert.match(section, /Review the sales inbox and follow up on open threads\./);
  assert.match(section, /Acceptance criteria:\nEvery thread from the last day has a reply or a note\./);
  assert.match(section, /never stop to ask for clarification/);
  const long = routineBriefForSystem({ ...routine, body: "word ".repeat(5_000) });
  assert.ok(long.length < SYSTEM_BRIEF_MAX_CHARS + 1_500);
  assert.match(long, /\(the rest opened this conversation\)/);
});
