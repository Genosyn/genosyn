import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, beforeEach, test } from "node:test";

import { AppDataSource } from "../db/datasource.js";
import { AIEmployee } from "../db/entities/AIEmployee.js";
import { Company } from "../db/entities/Company.js";
import { Decision } from "../db/entities/Decision.js";
import { JournalEntry } from "../db/entities/JournalEntry.js";
import { Membership } from "../db/entities/Membership.js";
import { RunLesson } from "../db/entities/RunLesson.js";
import { User } from "../db/entities/User.js";
import { closeTestDb, initTestDb, insert, resetTestDb } from "../test/dbHarness.js";
import { raiseDecision, recentlyDismissedNote, type RaiseDecisionParams } from "./decisionIntake.js";
import { DISMISSED_QUESTION_MEMORY_MS } from "./decisionDuplicates.js";
import type { DecisionScreenOutcome, screenDecision } from "./decisionScreening.js";
import { cancelDecision } from "./decisions.js";
import { composeLessonsBlock } from "./runLessons.js";
import { discardLesson, dismissalNote, editLesson, firstEdit } from "./peopleFeedback.js";

/**
 * A person's verdict with a reason reaches the employee twice — in its journal
 * and, for Routine work, as a Lesson its next Runs read — and a question a
 * person dismissed can't come straight back.
 */

before(initTestDb);
after(closeTestDb);

let company: Company;
let employee: AIEmployee;
let owner: User;
const routineId = randomUUID();

beforeEach(async () => {
  await resetTestDb();
  owner = await insert(User, { email: "owner@seller.test", name: "Owner", passwordHash: "x" });
  company = await insert(Company, { name: "Seller", slug: "seller", ownerId: owner.id });
  await insert(Membership, { companyId: company.id, userId: owner.id, role: "owner" });
  employee = await insert(AIEmployee, {
    companyId: company.id,
    name: "Jo",
    slug: "jo",
    role: "Sales",
    soulBody: "",
  });
});

const allowed: DecisionScreenOutcome = {
  outcome: "allowed",
  reason: "Big enough.",
  instructionNumber: null,
  instruction: null,
};
const screen = (async () => allowed) as unknown as typeof screenDecision;

function params(overrides: Partial<RaiseDecisionParams> = {}): RaiseDecisionParams {
  return {
    companyId: company.id,
    employeeId: employee.id,
    title: "Who signs the buyer's MSA?",
    humanDecisionReason: "Naming who signs a large contract is a legal-authority choice I cannot make.",
    options: [
      { label: "The owner signs", tone: "primary" },
      { label: "Someone else" },
    ],
    routineId,
    runId: randomUUID(),
    ...overrides,
  };
}

async function stacked(overrides: Partial<RaiseDecisionParams> = {}): Promise<Decision> {
  const raised = await raiseDecision(params(overrides), { screen });
  assert.equal(raised.outcome, "stacked");
  if (raised.outcome !== "stacked") throw new Error("not stacked");
  return raised.decision;
}

test("a dismissal with a reason is said to the employee and taught to its Routine", async () => {
  const decision = await stacked();
  const result = await cancelDecision({
    companyId: company.id,
    decisionId: decision.id,
    userId: owner.id,
    role: "owner",
    reason: "DocuSign completed on the 19th",
    reasonCode: "already_done",
  });
  assert.equal(result.outcome, "cancelled");
  if (result.outcome !== "cancelled") return;
  assert.equal(result.decision.note, "Already done: DocuSign completed on the 19th");

  const [journal] = await AppDataSource.getRepository(JournalEntry).find({
    where: { employeeId: employee.id },
    order: { createdAt: "DESC" },
  });
  assert.match(journal.title, /dismissed the decision "Who signs the buyer's MSA\?": Already done/);

  const lessons = await AppDataSource.getRepository(RunLesson).find({ where: { routineId } });
  assert.equal(lessons.length, 1);
  assert.match(lessons[0].cause, /as already done \("DocuSign completed on the 19th"\)/);
  assert.match(lessons[0].advice, /find_signature_notices/);
  const block = await composeLessonsBlock(routineId);
  assert.match(block, /what people did with your work/);
  assert.match(block, /check it is still open at the source/);
});

test("no reason, or an employee retracting its own question, leaves no Lesson", async () => {
  const plain = await stacked();
  await cancelDecision({ companyId: company.id, decisionId: plain.id, userId: owner.id, role: "owner" });
  const own = await stacked({ title: "Renew the support plan for three years?" });
  await cancelDecision({
    companyId: company.id,
    decisionId: own.id,
    employeeId: employee.id,
    reason: "Settled elsewhere.",
    reasonCode: "already_done",
  });
  assert.equal(await AppDataSource.getRepository(RunLesson).count(), 0);
  const ownRow = await AppDataSource.getRepository(Decision).findOneBy({ id: own.id });
  assert.equal(ownRow?.note, "Settled elsewhere.", "an employee's retraction keeps its own words");
});

test("a question a person dismissed can't come straight back; one the employee withdrew can", async () => {
  const first = await stacked();
  await cancelDecision({
    companyId: company.id,
    decisionId: first.id,
    userId: owner.id,
    role: "owner",
    reasonCode: "already_done",
  });
  const again = await raiseDecision(params({ title: "Who signs the buyer's MSA?" }), { screen });
  assert.equal(again.outcome, "recently_dismissed");
  if (again.outcome === "recently_dismissed") {
    assert.equal(again.dismissed.id, first.id);
    assert.match(recentlyDismissedNote(again.dismissed), /saying "Already done"/);
  }

  const withdrawn = await stacked({ title: "Offer the buyer a pilot discount?" });
  await cancelDecision({ companyId: company.id, decisionId: withdrawn.id, employeeId: employee.id });
  assert.equal(
    (await raiseDecision(params({ title: "Offer the buyer a pilot discount?" }), { screen })).outcome,
    "stacked",
  );
});

test("after the memory window the question may come back", async () => {
  const first = await stacked();
  await cancelDecision({
    companyId: company.id,
    decisionId: first.id,
    userId: owner.id,
    role: "owner",
    reasonCode: "not_worth_asking",
  });
  await AppDataSource.getRepository(Decision).update(first.id, {
    decidedAt: new Date(Date.now() - DISMISSED_QUESTION_MEMORY_MS - 60_000),
  });
  assert.equal((await raiseDecision(params(), { screen })).outcome, "stacked");
});

test("an edit is found sentence by sentence, and every reason has words", () => {
  const edit = firstEdit(
    { subject: "Pricing", bodyText: "Hi Rob. Our price is $10k a month. Let me know!" },
    { subject: "Pricing", bodyText: "Hi Rob. Our price is $9k a month, billed yearly. Let me know!" },
  );
  assert.deepEqual(edit, {
    wrote: "Our price is $10k a month.",
    sent: "Our price is $9k a month, billed yearly.",
    subjectChanged: false,
  });
  assert.equal(firstEdit({ subject: "A", bodyText: "Same." }, { subject: "A", bodyText: "Same." }), null);
  assert.equal(firstEdit({ subject: "A", bodyText: "Same." }, { subject: "B", bodyText: "Same." })?.subjectChanged, true);
  assert.match(editLesson({ subject: "Pricing", edit: edit! }).advice, /You wrote: "Our price is \$10k a month\."/);
  assert.match(discardLesson({ subject: "Re: MSA", reason: "already_answered", note: null }).advice, /already sent/);
  assert.equal(dismissalNote("duplicate", null), "Duplicate");
  assert.equal(dismissalNote(null, "Typed only."), "Typed only.");
});
