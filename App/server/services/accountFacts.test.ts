import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";

import { AppDataSource } from "../db/datasource.js";
import { AccountFact } from "../db/entities/AccountFact.js";
import { AIEmployee } from "../db/entities/AIEmployee.js";
import { Company } from "../db/entities/Company.js";
import { Contact } from "../db/entities/Contact.js";
import { Customer } from "../db/entities/Customer.js";
import { Decision } from "../db/entities/Decision.js";
import { EmployeeRevenueGrant } from "../db/entities/EmployeeRevenueGrant.js";
import { Membership } from "../db/entities/Membership.js";
import { User } from "../db/entities/User.js";
import { closeTestDb, initTestDb, insert, resetTestDb } from "../test/dbHarness.js";
import {
  ACCOUNT_FACTS_PER_ACCOUNT_MAX,
  AccountFactError,
  accountFactsFor,
  accountsFor,
  clearAccountNameIndex,
  composeRecentAccountFacts,
  listAccountFacts,
  recordAccountFact,
  removeAccountFact,
  type RecordAccountFactInput,
} from "./accountFacts.js";
import { raiseDecision, type RaiseDecisionParams } from "./decisionIntake.js";
import { clearDecisionActivityCache, relatedActivityHoldNote } from "./decisionRelatedActivity.js";
import type { DecisionScreenOutcome, screenDecision } from "./decisionScreening.js";
import { cancelDecision, decideDecision, getDecision } from "./decisions.js";
import { composeRevenueContext } from "./revenue/grants.js";
import { mergeRevenueAccounts } from "./revenue/accounts.js";
import { rollbackRevenueOperation } from "./revenue/operations.js";

/**
 * What the company knows about a customer is kept on the customer, dated and
 * sourced, and reaches every employee that may read it: newer news replaces
 * older, a person's answer about one account is kept on it, and a question an
 * account's facts may settle is held once with them.
 */

before(initTestDb);
after(closeTestDb);

let company: Company;
let owner: User;
let employee: AIEmployee;
let buyer: Customer;

beforeEach(async () => {
  await resetTestDb();
  clearAccountNameIndex();
  clearDecisionActivityCache();
  owner = await insert(User, { email: "owner@seller.test", name: "Olive", passwordHash: "x" });
  company = await insert(Company, { name: "Seller", slug: "seller", ownerId: owner.id });
  await insert(Membership, { companyId: company.id, userId: owner.id, role: "owner" });
  employee = await insert(AIEmployee, {
    companyId: company.id,
    name: "Jo",
    slug: "jo",
    role: "Sales",
    soulBody: "",
  });
  buyer = await insert(Customer, {
    companyId: company.id,
    name: "Bigburger Inc.",
    slug: "bigburger",
    domain: "bigburger.test",
    accountStatus: "customer",
  });
});

const day = 24 * 60 * 60_000;

function fact(overrides: Partial<RecordAccountFactInput> = {}): RecordAccountFactInput {
  return {
    companyId: company.id,
    customerId: buyer.id,
    subject: "Master services agreement",
    fact: "Sent for signature; waiting on the buyer.",
    observedAt: new Date(Date.now() - 3 * day),
    source: { kind: "run", id: null, label: "Jo's Routine Run" },
    recordedBy: { employeeId: employee.id },
    ...overrides,
  };
}

test("newer news on a subject replaces the older fact, which stays as history", async () => {
  const first = await recordAccountFact(fact());
  assert.equal(first.status, "recorded");
  const second = await recordAccountFact(
    fact({ fact: "Fully signed by both sides.", observedAt: new Date(Date.now() - day) }),
  );
  assert.equal(second.status, "recorded");
  if (second.status !== "recorded" || first.status !== "recorded") return;
  assert.equal(second.superseded?.id, first.fact.id);

  const current = await listAccountFacts(company.id, buyer.id);
  assert.deepEqual(
    current.map((row) => row.body),
    ["Fully signed by both sides."],
  );
  const all = await listAccountFacts(company.id, buyer.id, { includeSuperseded: true });
  assert.equal(all.length, 2);
  assert.equal(all.find((row) => row.id === first.fact.id)?.supersededById, second.fact.id);
});

test("an employee cannot replace a newer fact with an older one; a person can", async () => {
  await recordAccountFact(fact({ fact: "Fully signed by both sides.", observedAt: new Date(Date.now() - day) }));
  const stale = await recordAccountFact(fact({ fact: "Unsigned.", observedAt: new Date(Date.now() - 5 * day) }));
  assert.equal(stale.status, "older_than_current");

  const person = await recordAccountFact(
    fact({
      fact: "Cancelled: the buyer withdrew before signing.",
      observedAt: new Date(Date.now() - 5 * day),
      recordedBy: { userId: owner.id },
      source: { kind: "member", id: owner.id, label: "Written by a teammate" },
    }),
  );
  assert.equal(person.status, "recorded", "a person's word always stands");
});

test("the same words again change nothing, and the sheet has a ceiling", async () => {
  await recordAccountFact(fact());
  const again = await recordAccountFact(fact({ fact: "sent for signature;  waiting on the buyer" }));
  assert.equal(again.status, "unchanged");
  for (let index = 1; index < ACCOUNT_FACTS_PER_ACCOUNT_MAX; index++) {
    await recordAccountFact(fact({ subject: `Subject ${index}` }));
  }
  await assert.rejects(
    recordAccountFact(fact({ subject: "One too many" })),
    (error: unknown) => error instanceof AccountFactError && error.status === 409,
  );
  await assert.rejects(
    recordAccountFact(fact({ observedAt: new Date(Date.now() + 3 * day) })),
    AccountFactError,
    "a fact cannot be dated in the future",
  );
});

test("removing the current fact gives its subject back to the one it replaced", async () => {
  const first = await recordAccountFact(fact());
  const second = await recordAccountFact(
    fact({ fact: "Fully signed.", observedAt: new Date(Date.now() - day) }),
  );
  if (first.status !== "recorded" || second.status !== "recorded") throw new Error("not recorded");
  await removeAccountFact(company.id, buyer.id, second.fact.id);
  const current = await listAccountFacts(company.id, buyer.id);
  assert.deepEqual(
    current.map((row) => row.id),
    [first.fact.id],
  );
});

test("an account is found by its domain, a Contact's address, or its name in a sentence", async () => {
  const other = await insert(Customer, {
    companyId: company.id,
    name: "Northwind",
    slug: "northwind",
    accountStatus: "prospect",
  });
  await insert(Contact, {
    companyId: company.id,
    name: "Pat",
    email: "pat@gmail.com",
    customerId: other.id,
  });
  assert.deepEqual(
    (await accountsFor({ companyId: company.id, parties: ["bigburger.test"] })).map((row) => row.via),
    ["domain"],
  );
  assert.deepEqual(
    (await accountsFor({ companyId: company.id, parties: ["pat@gmail.com"] })).map((row) => row.id),
    [other.id],
  );
  assert.deepEqual(
    (await accountsFor({ companyId: company.id, text: "Bigburger $3M MSA: who signs?" })).map(
      (row) => row.name,
    ),
    ["Bigburger Inc."],
  );
  assert.equal(
    (await accountsFor({ companyId: company.id, text: "A burger for lunch" })).length,
    0,
    "a name matches as whole words only",
  );
  await recordAccountFact(fact());
  const sheets = await accountFactsFor({ companyId: company.id, text: "Bigburger renewal" });
  assert.equal(sheets[0]?.account, "Bigburger Inc.");
  assert.equal(sheets[0]?.facts[0]?.recordedBy, "Jo");
});

test("every brief with Revenue access carries the week's new facts", async () => {
  await insert(EmployeeRevenueGrant, {
    companyId: company.id,
    employeeId: employee.id,
    accessLevel: "read",
  });
  assert.doesNotMatch(await composeRevenueContext(employee.id), /Account facts recorded this week/);
  await recordAccountFact(fact({ fact: "Fully signed by both sides." }));
  const context = await composeRevenueContext(employee.id);
  assert.match(context, /### Account facts recorded this week/);
  assert.match(context, /Bigburger Inc\. · Master services agreement: Fully signed by both sides\./);
  assert.match(context, /get_account_facts/);
  assert.doesNotMatch(context, /record it with `record_account_fact`/, "read access only reads");
  await AppDataSource.getRepository(AccountFact).update(
    { companyId: company.id },
    { createdAt: new Date(Date.now() - 8 * day) },
  );
  assert.equal(await composeRecentAccountFacts(company.id), "", "older news is on the sheet only");
});

const allowed: DecisionScreenOutcome = {
  outcome: "allowed",
  reason: "A signature commits the company.",
  instructionNumber: null,
  instruction: null,
};
const screen = (async () => allowed) as unknown as typeof screenDecision;

function question(overrides: Partial<RaiseDecisionParams> = {}): RaiseDecisionParams {
  return {
    companyId: company.id,
    employeeId: employee.id,
    title: "Bigburger MSA: who signs?",
    humanDecisionReason: "Naming who signs a large contract is a legal-authority choice I cannot make.",
    options: [
      { label: "The owner signs", tone: "primary" },
      { label: "Someone else" },
    ],
    ...overrides,
  };
}

async function stacked(overrides: Partial<RaiseDecisionParams> = {}): Promise<Decision> {
  const raised = await raiseDecision(question(overrides), { screen });
  if (raised.outcome !== "stacked") throw new Error(`not stacked: ${raised.outcome}`);
  return raised.decision;
}

test("a person's answer about one account is kept on that account", async () => {
  const decision = await stacked();
  await decideDecision({
    companyId: company.id,
    decisionId: decision.id,
    userId: owner.id,
    role: "owner",
    optionId: JSON.parse(decision.optionsJson)[0].id,
    note: "Use my details.",
  });
  const [kept] = await listAccountFacts(company.id, buyer.id);
  assert.equal(kept?.subject, "Bigburger MSA: who signs?");
  assert.equal(kept?.body, "Olive decided: The owner signs. Their note: Use my details.");
  assert.equal(kept?.sourceKind, "decision");
  assert.equal(kept?.sourceId, decision.id);
  assert.equal(kept?.recordedByUserId, owner.id);
});

test("a dismissal as already done is kept; one that says nothing about the account is not", async () => {
  const done = await stacked();
  await cancelDecision({
    companyId: company.id,
    decisionId: done.id,
    userId: owner.id,
    role: "owner",
    reasonCode: "already_done",
    reason: "DocuSign completed on the 19th",
  });
  const [kept] = await listAccountFacts(company.id, buyer.id);
  assert.equal(
    kept?.body,
    "Already done, Olive said when dismissing the question: DocuSign completed on the 19th",
  );

  const minor = await stacked({ title: "Bigburger: send the deck again?" });
  await cancelDecision({
    companyId: company.id,
    decisionId: minor.id,
    userId: owner.id,
    role: "owner",
    reasonCode: "not_worth_asking",
  });
  assert.equal((await listAccountFacts(company.id, buyer.id)).length, 1);
});

test("an answer about two accounts is kept on neither", async () => {
  await insert(Customer, {
    companyId: company.id,
    name: "Northwind",
    slug: "northwind",
    accountStatus: "prospect",
  });
  const both = await stacked({ title: "Bigburger or Northwind first for the pilot?" });
  await decideDecision({
    companyId: company.id,
    decisionId: both.id,
    userId: owner.id,
    role: "owner",
    optionId: JSON.parse(both.optionsJson)[0].id,
  });
  assert.equal(await AppDataSource.getRepository(AccountFact).count(), 0);
});

test("a question an account's facts may settle is held once, for a reader of Revenue", async () => {
  await recordAccountFact(fact({ fact: "Fully signed by both sides." }));
  const blind = await raiseDecision(question({ checkRelatedActivity: true }), { screen });
  assert.equal(blind.outcome, "stacked", "no Revenue access, no facts, nothing to hold for");

  await insert(EmployeeRevenueGrant, {
    companyId: company.id,
    employeeId: employee.id,
    accessLevel: "read",
  });
  const held = await raiseDecision(
    question({ title: "Bigburger renewal: offer a multi-year discount?", checkRelatedActivity: true }),
    { screen },
  );
  assert.equal(held.outcome, "check_related_activity");
  if (held.outcome !== "check_related_activity") return;
  assert.equal(held.activity.accountFacts[0]?.facts[0]?.fact, "Fully signed by both sides.");
  assert.match(relatedActivityHoldNote(held.activity), /Colleagues recorded a fact about Bigburger Inc\./);
});

test("the card shows the account's facts to the person answering", async () => {
  const decision = await stacked();
  // Timestamps here are to the second; the question was asked a minute ago.
  await AppDataSource.getRepository(Decision).update(decision.id, {
    createdAt: new Date(Date.now() - 60_000),
  });
  await recordAccountFact(fact({ fact: "Fully signed by both sides." }));
  clearDecisionActivityCache();
  const card = await getDecision({ companyId: company.id, decisionId: decision.id });
  const sheet = card?.relatedActivity?.accountFacts[0];
  assert.equal(sheet?.account, "Bigburger Inc.");
  assert.equal(sheet?.facts[0]?.afterAsked, true, "recorded after the question was asked");
  assert.equal(card?.relatedActivity?.attention, true);
});

test("merging a duplicate account brings its facts to the survivor, and undo takes them back", async () => {
  const duplicate = await insert(Customer, {
    companyId: company.id,
    name: "Bigburger (old)",
    slug: "bigburger-old",
    accountStatus: "prospect",
  });
  await recordAccountFact(fact({ customerId: duplicate.id, subject: "Renewal date" }));
  const merged = await mergeRevenueAccounts(company.id, duplicate.id, buyer.id, duplicate.name, {
    userId: owner.id,
  });
  assert.deepEqual(
    (await listAccountFacts(company.id, buyer.id)).map((row) => row.subject),
    ["Renewal date"],
  );
  await rollbackRevenueOperation(company.id, merged.operationId!);
  assert.equal((await listAccountFacts(company.id, buyer.id)).length, 0);
  assert.equal((await listAccountFacts(company.id, duplicate.id)).length, 1);
});
