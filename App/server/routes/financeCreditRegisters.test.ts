import { persistTestSession } from "../test/userSession.js";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, beforeEach, describe, test } from "node:test";

import express from "express";

import { Company } from "../db/entities/Company.js";
import { Customer } from "../db/entities/Customer.js";
import { CustomerCredit } from "../db/entities/CustomerCredit.js";
import { Membership, type Role } from "../db/entities/Membership.js";
import { User } from "../db/entities/User.js";
import { Vendor } from "../db/entities/Vendor.js";
import { VendorCredit } from "../db/entities/VendorCredit.js";
import { errorHandler } from "../middleware/error.js";
import { closeTestDb, initTestDb, insert, resetTestDb } from "../test/dbHarness.js";
import { financeRouter } from "./finance.js";

/**
 * Finance → Credit notes and Finance → Vendor credits list every credit the
 * company holds. Each row names who it is for, so the register can say whose
 * each one is and be searched by name.
 */

let server: Server;
let baseUrl = "";
let actingUserId: string | null = null;
let company: Company;

before(async () => {
  await initTestDb();
  const app = express();
  app.use(express.json());
  app.use(async (req, _res, next) => {
    (req as unknown as { session: unknown }).session = actingUserId
      ? { userId: actingUserId, sessionVersion: 0 }
      : null;
    await persistTestSession(req);
    next();
  });
  app.use("/api/companies/:cid", financeRouter);
  app.use(errorHandler);
  await new Promise<void>((resolve) => {
    server = app.listen(0, "127.0.0.1", resolve);
  });
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

after(async () => {
  await new Promise<void>((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()));
  });
  await closeTestDb();
});

beforeEach(async () => {
  await resetTestDb();
  const owner = await insert(User, {
    email: `owner-${randomUUID()}@example.com`,
    name: "Owner",
    passwordHash: "x",
    sessionVersion: 0,
  });
  actingUserId = owner.id;
  company = await insert(Company, {
    name: "Credit registers test",
    slug: `credit-registers-${randomUUID()}`,
    ownerId: owner.id,
  });
  await insert(Membership, { companyId: company.id, userId: owner.id, role: "owner" as Role });
});

type Row = { number: string; openCents: number; customer?: unknown; vendor?: unknown };

async function list(path: string): Promise<Map<string, Row>> {
  const response = await fetch(`${baseUrl}/api/companies/${company.id}${path}`);
  assert.equal(response.status, 200);
  const rows = (await response.json()) as Row[];
  return new Map(rows.map((row) => [row.number, row]));
}

describe("GET /credit-notes", () => {
  async function credit(customerId: string, number: string, appliedCents = 0) {
    return insert(CustomerCredit, {
      companyId: company.id,
      customerId,
      kind: "credit_memo",
      status: "issued",
      numberSeq: Number(number.replace(/\D/g, "")),
      number,
      slug: number.toLowerCase(),
      currency: "USD",
      totalCents: 1000,
      appliedCents,
      issueDate: new Date("2026-09-01T00:00:00Z"),
    });
  }

  test("names the customer each credit note was issued to", async () => {
    const acme = await insert(Customer, {
      companyId: company.id,
      name: "Acme Corp",
      slug: "acme-corp",
      email: "ap@acme.example",
    });
    const globex = await insert(Customer, { companyId: company.id, name: "Globex", slug: "globex" });
    await credit(acme.id, "ACME-CORP-CN-0001", 400);
    await credit(globex.id, "GLOBEX-CN-0001");

    const rows = await list("/credit-notes");
    assert.deepEqual(rows.get("ACME-CORP-CN-0001")?.customer, {
      id: acme.id,
      name: "Acme Corp",
      slug: "acme-corp",
      email: "ap@acme.example",
    });
    assert.equal(rows.get("ACME-CORP-CN-0001")?.openCents, 600, "still says what is open");
    assert.equal((rows.get("GLOBEX-CN-0001")?.customer as { name: string }).name, "Globex");

    // Narrowed to one customer, each row still names them.
    const mine = await list(`/credit-notes?customerId=${globex.id}`);
    assert.deepEqual([...mine.keys()], ["GLOBEX-CN-0001"]);
    assert.equal((mine.get("GLOBEX-CN-0001")?.customer as { slug: string }).slug, "globex");
  });

  test("a customer in another company is never named", async () => {
    const elsewhere = await insert(Company, {
      name: "Elsewhere",
      slug: `elsewhere-${randomUUID()}`,
      ownerId: actingUserId!,
    });
    const stranger = await insert(Customer, {
      companyId: elsewhere.id,
      name: "Stranger Inc",
      slug: "stranger",
    });
    // A row pointing across companies can only be bad data; it reads as no one.
    await credit(stranger.id, "CN-0009");
    assert.equal((await list("/credit-notes")).get("CN-0009")?.customer, null);
  });
});

describe("GET /vendor-credits", () => {
  test("names the vendor each credit came from", async () => {
    const aws = await insert(Vendor, {
      companyId: company.id,
      name: "Amazon Web Services",
      slug: "aws",
      email: "billing@aws.example",
    });
    await insert(VendorCredit, {
      companyId: company.id,
      vendorId: aws.id,
      status: "issued",
      numberSeq: 1,
      number: "AWS-VC-0001",
      slug: "aws-vc-0001",
      totalCents: 2500,
      refundedCents: 500,
      issueDate: new Date("2026-09-01T00:00:00Z"),
    });

    const rows = await list("/vendor-credits");
    assert.deepEqual(rows.get("AWS-VC-0001")?.vendor, {
      id: aws.id,
      name: "Amazon Web Services",
      slug: "aws",
      email: "billing@aws.example",
    });
    assert.equal(rows.get("AWS-VC-0001")?.openCents, 2000, "still says what is open");
  });
});
