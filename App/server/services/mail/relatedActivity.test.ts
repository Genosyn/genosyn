import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, beforeEach, test } from "node:test";

import { AppDataSource } from "../../db/datasource.js";
import { MailAccount } from "../../db/entities/MailAccount.js";
import { MailMessage } from "../../db/entities/MailMessage.js";
import { MailThread } from "../../db/entities/MailThread.js";
import { closeTestDb, initTestDb, insert, resetTestDb, testCompanyId } from "../../test/dbHarness.js";
import { indexMailboxAddresses } from "./addressIndex.js";
import { readMailThreadForAgent } from "./agentReads.js";
import {
  findEsignEnvelopes,
  findRelatedThreads,
  isAutomatedAddress,
  loadCompanySelf,
  outsidePartiesOf,
  relatedActivityForThread,
} from "./relatedActivity.js";

let companyId: string;
let mailbox: MailAccount;

before(initTestDb);
after(closeTestDb);

beforeEach(async () => {
  await resetTestDb();
  companyId = testCompanyId();
  mailbox = await insert(MailAccount, {
    companyId,
    connectionId: randomUUID(),
    address: "owner@seller.test",
  });
});

const at = (day: number, hour = 9, minute = 0) => new Date(Date.UTC(2026, 10, day, hour, minute));

async function thread(subject: string, labels = " INBOX ", lastMessageAt: Date | null = null) {
  return insert(MailThread, {
    companyId,
    accountId: mailbox.id,
    gmailThreadId: `thread-${randomUUID()}`,
    subject,
    snippet: "",
    labelIds: labels,
    messageCount: 1,
    lastMessageAt,
  });
}

async function message(
  owner: MailThread,
  fields: {
    from: string;
    fromName?: string;
    to?: string;
    subject?: string;
    body?: string;
    sentAt: Date | null;
    labels?: string;
    draft?: boolean;
    createdAt?: Date;
  },
) {
  const row = await insert(MailMessage, {
    companyId,
    accountId: mailbox.id,
    threadId: owner.id,
    gmailMessageId: `message-${randomUUID()}`,
    gmailThreadId: owner.gmailThreadId,
    gmailDraftId: fields.draft ? `draft-${randomUUID()}` : "",
    fromName: fields.fromName ?? "",
    fromEmail: fields.from,
    toEmails: fields.to ?? "",
    ccEmails: "",
    bccEmails: "",
    subject: fields.subject ?? owner.subject,
    snippet: (fields.body ?? "").slice(0, 100),
    bodyText: fields.body ?? "",
    labelIds: fields.labels ?? " INBOX ",
    sentAt: fields.sentAt,
  });
  if (fields.createdAt) {
    await AppDataSource.getRepository(MailMessage).update(row.id, { createdAt: fields.createdAt });
    row.createdAt = fields.createdAt;
  }
  return row;
}

/** The buyer asks for our signatory; we answer; their DocuSign follows and completes elsewhere. */
async function dealWithSignature() {
  const deal = await thread("Master services agreement", " INBOX SENT ", at(17, 16, 2));
  await message(deal, {
    from: "rob@buyer.test",
    fromName: "Rob",
    to: "owner@seller.test",
    body: "We need the person who is signing from your side, their title, and their email address.",
    sentAt: at(17, 15, 45),
  });
  await message(deal, {
    from: "owner@seller.test",
    to: "rob@buyer.test",
    body: "Owner Person\nVP of Sales\nowner@seller.test",
    sentAt: at(17, 16, 2),
    labels: " SENT ",
  });

  const request = await thread("Order Form - CLEAN", " INBOX ", at(18, 20, 43));
  await message(request, {
    from: "dse_na2@docusign.net",
    fromName: "Dana Gwin via Docusign",
    to: "Owner Person <owner@seller.test>",
    body: "Dana Gwin sent you a document to review and sign. Review Document Dana Gwin dgwin@buyer.test",
    sentAt: at(18, 20, 43),
  });
  const completed = await thread("Completed: Order Form - CLEAN", " INBOX ", at(19, 22, 24));
  await message(completed, {
    from: "dse_na2@docusign.net",
    fromName: "Dana Gwin via Docusign",
    to: "Owner Person <owner@seller.test>",
    body: "Your document has been completed. Dana Gwin dgwin@buyer.test All parties have signed the envelope 'Order Form - CLEAN'.",
    sentAt: at(19, 22, 24),
  });
  const marketing = await thread("Your signature, backed by the law", " INBOX ", at(20));
  await message(marketing, {
    from: "news@docusign.com",
    fromName: "Docusign",
    to: "owner@seller.test",
    body: "Signature requests made easy for dgwin@buyer.test and everyone.",
    sentAt: at(20),
  });

  const newer = await thread("Invoice question", " INBOX ", at(21));
  await message(newer, {
    from: "ap@buyer.test",
    fromName: "Accounts Payable",
    to: "owner@seller.test",
    body: "Where do we send the PO?",
    sentAt: at(21),
  });
  const binned = await thread("Old chatter", " TRASH ", at(22));
  await message(binned, { from: "rob@buyer.test", to: "owner@seller.test", sentAt: at(22) });
  const elsewhere = await thread("Unrelated", " INBOX ", at(23));
  await message(elsewhere, { from: "pat@other.test", to: "owner@seller.test", sentAt: at(23) });

  await indexMailboxAddresses(mailbox, { now: new Date(Date.now() + 60 * 60_000) });
  return { deal, request, completed, newer, binned, elsewhere };
}

test("a deal thread's read finds the e-signature envelope that completed elsewhere", async () => {
  const { deal, newer } = await dealWithSignature();
  const activity = await relatedActivityForThread({ thread: deal });
  assert.ok(activity);
  assert.deepEqual(activity.outsideParties, ["buyer.test"]);

  assert.equal(activity.signatureNotices.length, 1, "marketing from the service is not a notice");
  const [envelope] = activity.signatureNotices;
  assert.equal(envelope.provider, "docusign");
  assert.equal(envelope.document, "Order Form - CLEAN");
  assert.equal(envelope.status, "completed");
  assert.deepEqual(envelope.parties, ["dgwin@buyer.test"]);
  assert.deepEqual(
    envelope.timeline.map((step) => step.status),
    ["requested", "completed"],
  );

  assert.deepEqual(
    activity.newerThreads.map((row) => row.threadId),
    [newer.id],
    "only newer, visible threads with the same people; the read thread itself is left out",
  );
  assert.equal(activity.newerThreads[0].lastFrom?.side, "them");
});

test("envelopes filter by party and by words of the document's name", async () => {
  await dealWithSignature();
  const self = await loadCompanySelf(companyId);
  const base = { companyId, accountIds: [mailbox.id], self, limit: 5 };
  assert.equal((await findEsignEnvelopes({ ...base, parties: ["buyer.test"] })).envelopes.length, 1);
  assert.equal((await findEsignEnvelopes({ ...base, parties: ["dgwin@buyer.test"] })).envelopes.length, 1);
  assert.equal((await findEsignEnvelopes({ ...base, parties: ["other.test"] })).envelopes.length, 0);
  assert.equal((await findEsignEnvelopes({ ...base, documentQuery: "order form" })).envelopes.length, 1);
  assert.equal((await findEsignEnvelopes({ ...base, documentQuery: "lease" })).envelopes.length, 0);
  assert.equal(
    (await findEsignEnvelopes({ ...base, accountIds: [] })).envelopes.length,
    0,
    "no mailbox, no evidence",
  );
});

test("related threads keep to the reader's mailboxes and skip trash", async () => {
  const { deal, binned } = await dealWithSignature();
  const self = await loadCompanySelf(companyId);
  const rows = await findRelatedThreads({
    companyId,
    accountIds: [mailbox.id],
    parties: ["buyer.test"],
    self,
    limit: 10,
  });
  const ids = rows.map((row) => row.threadId);
  assert.ok(ids.includes(deal.id));
  assert.ok(!ids.includes(binned.id));
  assert.equal(rows.find((row) => row.threadId === deal.id)?.lastFrom?.side, "us");
  assert.deepEqual(
    await findRelatedThreads({
      companyId,
      accountIds: [randomUUID()],
      parties: ["buyer.test"],
      self,
      limit: 10,
    }),
    [],
  );
});

test("outside parties leave out the company, e-signature services, machines and free-mail domains", () => {
  const self = { domains: new Set(["seller.test"]), addresses: new Set(["founder@gmail.com"]) };
  assert.deepEqual(
    outsidePartiesOf(
      [
        "owner@seller.test",
        "ops@eu.seller.test",
        "founder@gmail.com",
        "dse@docusign.net",
        "noreply@buyer.test",
        "Rob <rob@mail.buyer.test>",
        "pat@gmail.com",
        "ann@buyer.test",
      ],
      self,
    ),
    ["buyer.test", "pat@gmail.com"],
  );
  assert.equal(isAutomatedAddress("notifications@github.com"), true);
  assert.equal(isAutomatedAddress("sales@buyer.test"), false);
});

test("a draft is marked overtaken once someone on our side sends on its thread", async () => {
  const owner = await thread("Re: pricing", " INBOX SENT DRAFT ", at(10, 12));
  await message(owner, {
    from: "rob@buyer.test",
    to: "owner@seller.test",
    body: "Can you share pricing?",
    sentAt: at(10, 9),
  });
  const stale = await message(owner, {
    from: "owner@seller.test",
    to: "rob@buyer.test",
    body: "Draft: here is our pricing.",
    sentAt: null,
    labels: " DRAFT ",
    draft: true,
    createdAt: at(10, 10),
  });
  await message(owner, {
    from: "owner@seller.test",
    to: "rob@buyer.test",
    body: "Pricing attached. Owner",
    sentAt: at(10, 12),
    labels: " SENT ",
  });
  const read = await readMailThreadForAgent(owner, { messageLimit: 10 });
  const draft = read.messages.find((row) => row.messageId === stale.id);
  assert.ok(draft && "supersededBy" in draft && draft.supersededBy);
  assert.equal(draft.supersededBy.sentAt, at(10, 12).toISOString());

  const fresh = await message(owner, {
    from: "owner@seller.test",
    to: "rob@buyer.test",
    body: "Draft: follow-up written after the reply.",
    sentAt: null,
    labels: " DRAFT ",
    draft: true,
    createdAt: at(10, 13),
  });
  const again = await readMailThreadForAgent(owner, { messageLimit: 10 });
  const later = again.messages.find((row) => row.messageId === fresh.id);
  assert.ok(later && !("supersededBy" in later), "a draft written after the reply stands");
});
