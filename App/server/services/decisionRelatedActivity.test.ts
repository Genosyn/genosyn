import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, beforeEach, test } from "node:test";

import { AppDataSource } from "../db/datasource.js";
import { AIEmployee } from "../db/entities/AIEmployee.js";
import { Company } from "../db/entities/Company.js";
import { Decision } from "../db/entities/Decision.js";
import { EmployeeMailAccountGrant } from "../db/entities/EmployeeMailAccountGrant.js";
import { MailAccount } from "../db/entities/MailAccount.js";
import { MailMessage } from "../db/entities/MailMessage.js";
import { MailThread } from "../db/entities/MailThread.js";
import { Membership } from "../db/entities/Membership.js";
import { User } from "../db/entities/User.js";
import { closeTestDb, initTestDb, insert, resetTestDb } from "../test/dbHarness.js";
import { raiseDecision, type RaiseDecisionParams } from "./decisionIntake.js";
import {
  clearDecisionActivityCache,
  relatedActivityHoldNote,
  type DecisionRelatedActivity,
} from "./decisionRelatedActivity.js";
import type { DecisionScreenOutcome, screenDecision } from "./decisionScreening.js";
import { getDecision } from "./decisions.js";
import { getEmployeeDecisionDetail } from "./proactive/decisionInbox.js";
import { indexMailboxAddresses } from "./mail/addressIndex.js";

/**
 * A question about people the mailbox has news of is held once, with the news,
 * before it reaches anyone; the card and the employee's own read show the same
 * news while it waits. Nothing is answered, cancelled or hidden by it.
 */

before(initTestDb);
after(closeTestDb);

let company: Company;
let employee: AIEmployee;
let mailbox: MailAccount;

beforeEach(async () => {
  await resetTestDb();
  clearDecisionActivityCache();
  const owner = await insert(User, { email: "owner@seller.test", name: "Owner", passwordHash: "x" });
  company = await insert(Company, { name: "Seller", slug: "seller", ownerId: owner.id });
  await insert(Membership, { companyId: company.id, userId: owner.id, role: "owner" });
  employee = await insert(AIEmployee, {
    companyId: company.id,
    name: "Jo",
    slug: "jo",
    role: "Sales",
    soulBody: "",
  });
  mailbox = await insert(MailAccount, {
    companyId: company.id,
    connectionId: randomUUID(),
    address: "owner@seller.test",
  });
});

const allowed: DecisionScreenOutcome = {
  outcome: "allowed",
  reason: "A signature commits the company.",
  instructionNumber: null,
  instruction: null,
};

function screenSpy() {
  let calls = 0;
  const screen = (async () => {
    calls++;
    return allowed;
  }) as unknown as typeof screenDecision;
  return { screen, calls: () => calls };
}

function params(overrides: Partial<RaiseDecisionParams> = {}): RaiseDecisionParams {
  return {
    companyId: company.id,
    employeeId: employee.id,
    title: "Who signs the buyer's MSA?",
    summary: "The buyer needs our signatory's name, title and email to send the DocuSign.",
    recommendation: "The owner signs: his details are already in the thread.",
    body: "Rob (rob@buyer.test) asked for our signatory on 17 Nov.",
    humanDecisionReason: "Naming who signs a large contract is a legal-authority choice I cannot make.",
    options: [
      { label: "Owner signs", detail: "I send his details.", tone: "primary" },
      { label: "Someone else", detail: "Put their details in the note." },
    ],
    checkRelatedActivity: true,
    ...overrides,
  };
}

const activity: DecisionRelatedActivity = {
  parties: ["buyer.test"],
  signatures: [],
  threads: [],
  accountFacts: [],
  attention: false,
};

test("a first ask with related activity is held: nothing created, no model called", async () => {
  const spy = screenSpy();
  const result = await raiseDecision(params(), {
    screen: spy.screen,
    relatedActivity: async () => activity,
  });
  assert.equal(result.outcome, "check_related_activity");
  assert.equal(spy.calls(), 0);
  assert.equal((await AppDataSource.getRepository(Decision).find()).length, 0);
});

test("the second ask, after checking, is stacked as before", async () => {
  const spy = screenSpy();
  const result = await raiseDecision(params({ checkRelatedActivity: false }), {
    screen: spy.screen,
    relatedActivity: async () => activity,
  });
  assert.equal(result.outcome, "stacked");
  assert.equal(spy.calls(), 1);
});

test("no activity, or a lookup that fails, lets the question through", async () => {
  const none = await raiseDecision(params(), {
    screen: screenSpy().screen,
    relatedActivity: async () => null,
  });
  assert.equal(none.outcome, "stacked");
  const failing = await raiseDecision(
    params({ title: "Renew the buyer's support plan for three years?" }),
    {
      screen: screenSpy().screen,
      relatedActivity: async () => {
        throw new Error("index unavailable");
      },
    },
  );
  assert.equal(failing.outcome, "stacked");
});

/** The buyer's DocuSign completed in its own thread, from the service's address. */
async function completedEnvelope() {
  const completed = await insert(MailThread, {
    companyId: company.id,
    accountId: mailbox.id,
    gmailThreadId: `thread-${randomUUID()}`,
    subject: "Completed: Master Services Agreement",
    snippet: "",
    labelIds: " INBOX ",
    messageCount: 1,
    lastMessageAt: new Date(Date.now() - 2 * 24 * 60 * 60_000),
  });
  await insert(MailMessage, {
    companyId: company.id,
    accountId: mailbox.id,
    threadId: completed.id,
    gmailMessageId: `message-${randomUUID()}`,
    gmailThreadId: completed.gmailThreadId,
    gmailDraftId: "",
    fromName: "Dana Gwin via Docusign",
    fromEmail: "dse@docusign.net",
    toEmails: "owner@seller.test",
    ccEmails: "",
    bccEmails: "",
    subject: completed.subject,
    snippet: "Your document has been completed",
    bodyText:
      "Your document has been completed. Dana Gwin dgwin@buyer.test All parties have signed the envelope 'Master Services Agreement'.",
    labelIds: " INBOX ",
    sentAt: completed.lastMessageAt,
  });
  await indexMailboxAddresses(mailbox, { now: new Date(Date.now() + 60 * 60_000) });
  return completed;
}

test("end to end: the employee is shown the completed envelope before anyone is asked", async () => {
  await completedEnvelope();
  await insert(EmployeeMailAccountGrant, {
    employeeId: employee.id,
    accountId: mailbox.id,
    accessLevel: "read",
  });
  const spy = screenSpy();
  const held = await raiseDecision(params(), { screen: spy.screen });
  assert.equal(held.outcome, "check_related_activity");
  if (held.outcome !== "check_related_activity") return;
  assert.equal(held.activity.signatures[0]?.status, "completed");
  assert.equal(held.activity.signatures[0]?.document, "Master Services Agreement");
  assert.equal(held.activity.attention, true);
  const note = relatedActivityHoldNote(held.activity);
  assert.match(note, /"Master Services Agreement" completed: every party signed/);
  assert.match(note, /relatedActivityChecked: true/);
  assert.equal(spy.calls(), 0);
});

test("an employee without a mailbox Grant is never held, and its read carries no mail", async () => {
  await completedEnvelope();
  const result = await raiseDecision(params(), { screen: screenSpy().screen });
  assert.equal(result.outcome, "stacked");
  if (result.outcome !== "stacked") return;
  const detail = await getEmployeeDecisionDetail({
    companyId: company.id,
    employeeId: employee.id,
    decisionId: result.decision.id,
  });
  assert.equal("relatedActivity" in detail, false);
});

test("a waiting card, and the employee's own read, show the activity", async () => {
  await completedEnvelope();
  const stacked = await raiseDecision(params({ checkRelatedActivity: false }), {
    screen: screenSpy().screen,
  });
  assert.equal(stacked.outcome, "stacked");
  if (stacked.outcome !== "stacked") return;

  const card = await getDecision({ companyId: company.id, decisionId: stacked.decision.id });
  assert.ok(card?.relatedActivity);
  assert.deepEqual(card.relatedActivity.parties, ["buyer.test"]);
  assert.equal(card.relatedActivity.signatures[0]?.status, "completed");
  assert.equal(card.relatedActivity.signatures[0]?.afterAsked, false);
  assert.equal(card.relatedActivity.attention, true, "an ended envelope needs a look");

  await insert(EmployeeMailAccountGrant, {
    employeeId: employee.id,
    accountId: mailbox.id,
    accessLevel: "read",
  });
  const detail = await getEmployeeDecisionDetail({
    companyId: company.id,
    employeeId: employee.id,
    decisionId: stacked.decision.id,
  });
  assert.ok("relatedActivity" in detail && detail.relatedActivity);
  assert.equal(detail.relatedActivity.signatures[0]?.status, "completed");
  assert.match(detail.guidance, /cancel_decision/);

  await AppDataSource.getRepository(Decision).update(stacked.decision.id, { status: "cancelled" });
  clearDecisionActivityCache();
  const closed = await getDecision({ companyId: company.id, decisionId: stacked.decision.id });
  assert.equal(closed?.relatedActivity, null, "answered and closed rows carry none");
});

/** One recent thread with the buyer; `ours` decides who wrote last. */
async function buyerThread(ours: boolean) {
  const row = await insert(MailThread, {
    companyId: company.id,
    accountId: mailbox.id,
    gmailThreadId: `thread-${randomUUID()}`,
    subject: "Re: MSA",
    snippet: "",
    labelIds: ours ? " INBOX SENT " : " INBOX ",
    messageCount: 1,
    lastMessageAt: new Date(Date.now() - 24 * 60 * 60_000),
  });
  await insert(MailMessage, {
    companyId: company.id,
    accountId: mailbox.id,
    threadId: row.id,
    gmailMessageId: `message-${randomUUID()}`,
    gmailThreadId: row.gmailThreadId,
    gmailDraftId: "",
    fromName: ours ? "Owner" : "Rob",
    fromEmail: ours ? "owner@seller.test" : "rob@buyer.test",
    toEmails: ours ? "rob@buyer.test" : "owner@seller.test",
    ccEmails: "",
    bccEmails: "",
    subject: row.subject,
    snippet: ours ? "Owner Person, VP of Sales, owner@seller.test" : "Who signs on your side?",
    bodyText: ours ? "Owner Person\nVP of Sales\nowner@seller.test" : "Who signs on your side?",
    labelIds: ours ? " SENT " : " INBOX ",
    sentAt: row.lastMessageAt,
  });
  await indexMailboxAddresses(mailbox, { now: new Date(Date.now() + 60 * 60_000) });
  return row;
}

async function grantRead() {
  await insert(EmployeeMailAccountGrant, {
    employeeId: employee.id,
    accountId: mailbox.id,
    accessLevel: "read",
  });
}

// Each test indexes its mail once: the indexer walks by (arrival time, id), and
// the tests skip its settle window, so a second pass in the same second could
// pass over a message — which a live mailbox's two-minute settle never does.
test("their own latest message doesn't hold a question", async () => {
  await grantRead();
  await buyerThread(false);
  const theirs = await raiseDecision(params(), { screen: screenSpy().screen });
  assert.equal(theirs.outcome, "stacked", "they wrote last: that is most likely why it asks");
});

test("a thread where we wrote last holds it: the answer may already be given", async () => {
  await grantRead();
  const ours = await buyerThread(true);
  const held = await raiseDecision(params(), { screen: screenSpy().screen });
  assert.equal(held.outcome, "check_related_activity");
  if (held.outcome !== "check_related_activity") return;
  assert.ok(held.activity.threads.some((thread) => thread.threadId === ours.id));
});

test("the thread the employee was handed is its own context, not news", async () => {
  await grantRead();
  const ours = await buyerThread(true);
  const result = await raiseDecision(params({ mailThreadId: ours.id }), {
    screen: screenSpy().screen,
  });
  assert.equal(result.outcome, "stacked");
});
