import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { after, before, beforeEach, test } from "node:test";

import express from "express";

import { AppDataSource } from "../db/datasource.js";
import { AccountFact } from "../db/entities/AccountFact.js";
import { AIEmployee } from "../db/entities/AIEmployee.js";
import { Company } from "../db/entities/Company.js";
import { Customer } from "../db/entities/Customer.js";
import { EmployeeMailAccountGrant } from "../db/entities/EmployeeMailAccountGrant.js";
import { EmployeeRevenueGrant } from "../db/entities/EmployeeRevenueGrant.js";
import { MailAccount } from "../db/entities/MailAccount.js";
import { MailMessage } from "../db/entities/MailMessage.js";
import { MailThread } from "../db/entities/MailThread.js";
import { errorHandler } from "../middleware/error.js";
import { deadToolNames } from "../services/agent/tools/grantDead.js";
import { clearAccountNameIndex, recordAccountFact } from "../services/accountFacts.js";
import { issueMcpToken, revokeMcpToken } from "../services/mcpTokens.js";
import { closeTestDb, initTestDb, insert, resetTestDb } from "../test/dbHarness.js";
import { mcpInternalRouter } from "./mcpInternal.js";

/**
 * Account facts through an employee's own tools: read with Revenue read,
 * written with Revenue write, sourced by the server, and carried on a mail
 * thread read with the account's people — only for an employee that may read
 * Revenue.
 */

let server: Server;
let baseUrl = "";
let token = "";
let company: Company;
let employee: AIEmployee;
let buyer: Customer;
let mailbox: MailAccount;

before(async () => {
  await initTestDb();
  const app = express();
  app.use(express.json());
  app.use("/internal/mcp", mcpInternalRouter);
  app.use(errorHandler);
  await new Promise<void>((resolve) => {
    server = app.listen(0, "127.0.0.1", resolve);
  });
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

after(async () => {
  if (token) revokeMcpToken(token);
  await new Promise<void>((resolve, reject) =>
    server.close((error) => (error ? reject(error) : resolve())),
  );
  await closeTestDb();
});

beforeEach(async () => {
  if (token) revokeMcpToken(token);
  await resetTestDb();
  clearAccountNameIndex();
  company = await insert(Company, { name: "Seller", slug: "seller", ownerId: "owner" });
  employee = await insert(AIEmployee, {
    companyId: company.id,
    name: "Jo",
    slug: "jo",
    role: "Sales",
    soulBody: "",
  });
  buyer = await insert(Customer, {
    companyId: company.id,
    name: "Bigburger",
    slug: "bigburger",
    domain: "bigburger.test",
    accountStatus: "customer",
  });
  mailbox = await insert(MailAccount, {
    companyId: company.id,
    connectionId: randomUUID(),
    address: "owner@seller.test",
  });
  token = issueMcpToken(employee.id, company.id, { authority: "employee" });
});

async function call(
  tool: string,
  body: Record<string, unknown>,
): Promise<{ status: number; body: Record<string, unknown> & { error?: string } }> {
  const response = await fetch(`${baseUrl}/internal/mcp/tools/${tool}`, {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  return { status: response.status, body: (await response.json()) as { error?: string } };
}

async function grantRevenue(level: "read" | "write") {
  await insert(EmployeeRevenueGrant, {
    companyId: company.id,
    employeeId: employee.id,
    accessLevel: level,
  });
}

async function buyerThread(): Promise<MailThread> {
  const thread = await insert(MailThread, {
    companyId: company.id,
    accountId: mailbox.id,
    gmailThreadId: `thread-${randomUUID()}`,
    subject: "Re: MSA",
    snippet: "",
    labelIds: " INBOX ",
    messageCount: 1,
    lastMessageAt: new Date(Date.now() - 2 * 24 * 60 * 60_000),
  });
  await insert(MailMessage, {
    companyId: company.id,
    accountId: mailbox.id,
    threadId: thread.id,
    gmailMessageId: `message-${randomUUID()}`,
    gmailThreadId: thread.gmailThreadId,
    gmailDraftId: "",
    fromName: "Rob",
    fromEmail: "rob@bigburger.test",
    toEmails: "owner@seller.test",
    ccEmails: "",
    bccEmails: "",
    subject: thread.subject,
    snippet: "Signed and returned.",
    bodyText: "Signed and returned. Rob",
    labelIds: " INBOX ",
    sentAt: thread.lastMessageAt,
  });
  return thread;
}

test("the fact tools follow Revenue access", async () => {
  const dead = await deadToolNames(employee.id);
  assert.equal(dead.has("get_account_facts"), true);
  assert.equal(dead.has("record_account_fact"), true);
  await grantRevenue("read");
  const read = await deadToolNames(employee.id);
  assert.equal(read.has("get_account_facts"), false);
  // Grant-dead reads only whether a Revenue grant exists; the route holds the level.
  const refused = await call("record_account_fact", {
    accountId: buyer.id,
    subject: "Master services agreement",
    fact: "Fully signed.",
  });
  assert.equal(refused.status, 403);
});

test("an employee records a fact the server sources, and reads it back by domain", async () => {
  await grantRevenue("write");
  const thread = await buyerThread();
  await insert(EmployeeMailAccountGrant, {
    employeeId: employee.id,
    accountId: mailbox.id,
    accessLevel: "read",
  });
  const recorded = await call("record_account_fact", {
    accountId: buyer.id,
    subject: "Master services agreement",
    fact: "Fully signed by both sides.",
    threadId: thread.id,
  });
  assert.equal(recorded.status, 200, recorded.body.error);
  assert.equal(recorded.body.status, "recorded");
  const [row] = await AppDataSource.getRepository(AccountFact).find();
  assert.equal(row.sourceKind, "email");
  assert.equal(row.sourceId, thread.id);
  assert.equal(row.sourceLabel, "Email: Re: MSA");
  assert.equal(row.observedAt.toISOString(), thread.lastMessageAt!.toISOString());

  const again = await call("record_account_fact", {
    accountId: buyer.id,
    subject: "master services agreement",
    fact: "Unsigned.",
    asOf: "2020-01-01",
  });
  assert.equal(again.status, 409, "older news never replaces newer");
  assert.match(again.body.error ?? "", /A newer fact on "Master services agreement"/);

  const read = await call("get_account_facts", { party: "@bigburger.test" });
  assert.equal(read.status, 200, read.body.error);
  const facts = read.body.facts as Array<{ fact: string; recordedBy: string; asOf: string }>;
  assert.deepEqual(
    facts.map((fact) => fact.fact),
    ["Fully signed by both sides."],
  );
  assert.equal(facts[0].recordedBy, "Jo");
});

test("a thread the employee cannot read is not a source it can cite", async () => {
  await grantRevenue("write");
  const thread = await buyerThread();
  const refused = await call("record_account_fact", {
    accountId: buyer.id,
    subject: "Master services agreement",
    fact: "Fully signed by both sides.",
    threadId: thread.id,
  });
  assert.notEqual(refused.status, 200);
  assert.equal(await AppDataSource.getRepository(AccountFact).count(), 0);
});

test("a thread read carries the facts of its people's account, for a Revenue reader only", async () => {
  const thread = await buyerThread();
  await insert(EmployeeMailAccountGrant, {
    employeeId: employee.id,
    accountId: mailbox.id,
    accessLevel: "read",
  });
  await recordAccountFact({
    companyId: company.id,
    customerId: buyer.id,
    subject: "Master services agreement",
    fact: "Fully signed by both sides.",
    observedAt: new Date(),
    source: { kind: "member", id: "owner", label: "Written by a teammate" },
    recordedBy: { userId: "owner" },
  });
  const blind = await call("get_mail_thread", { threadId: thread.id });
  assert.equal(blind.status, 200, blind.body.error);
  assert.equal("accountFacts" in blind.body, false, "no Revenue access, no facts");

  await grantRevenue("read");
  const seen = await call("get_mail_thread", { threadId: thread.id });
  assert.equal(seen.status, 200, seen.body.error);
  const sheets = seen.body.accountFacts as Array<{ account: string; facts: Array<{ fact: string }> }>;
  assert.equal(sheets[0]?.account, "Bigburger");
  assert.equal(sheets[0]?.facts[0]?.fact, "Fully signed by both sides.");
});
