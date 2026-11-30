/**
 * Real Chrome coverage for reaching a row on the lists that had no way to,
 * on the real App against a deterministic API. A search box narrows Bills (by
 * number, the vendor's ref or the vendor), Credit notes and Vendor credits —
 * which now name whose each credit is — Recurring invoices, Vendors, the
 * Chart of accounts and Contracts; where a list has tabs, each counts what
 * matches; nothing matching says so and clears in one click. A schedule's
 * name is a link a keyboard reaches. Recorded meetings reads older pages on
 * Load older instead of stopping at the newest 50. Bills scroll sideways on a
 * phone instead of cutting their amounts off. Invoices and Estimates have
 * their own suite, `npm run test:finance-search`.
 * Run with `npm run test:list-search`.
 */
import assert from "node:assert/strict";
import type { Page } from "playwright-core";
import type {
  Account,
  BillListItem,
  CustomerContract,
  CustomerCreditListItem,
  RecurringInvoiceListItem,
  RecurringRevenueMetrics,
  Vendor,
  VendorCreditListItem,
} from "../client/lib/api";
import type { Meeting } from "../client/lib/meetings";
import {
  API,
  hoursAgo,
  noSidewaysScroll,
  startApp,
  waitForFocus,
  type ApiRoute,
  type AppView,
} from "./appFixture";

const app = await startApp("Reaching a row — search on Finance's lists and Contracts, older meetings");

// The fixture's clock reads 2026-10-09 09:00 UTC.
const day = (date: string) => `${date}T00:00:00.000Z`;

// ───────────────────────────── parties ─────────────────────────────

const ACME = { id: "acct-acme", name: "Acme Corp", slug: "acme-corp", email: "ap@acme.example" };
const GLOBEX = { id: "acct-globex", name: "Globex", slug: "globex", email: "billing@globex.example" };
const AWS = { id: "vendor-aws", name: "Amazon Web Services", slug: "aws", email: "billing@aws.example" };
const SUPPLIES = {
  id: "vendor-supplies",
  name: "Globex Supplies",
  slug: "globex-supplies",
  email: "ap@globex-supplies.example",
};
const CAFE = { id: "vendor-cafe", name: "Café Müller", slug: "cafe-muller", email: "" };

// ───────────────────────────── helpers ─────────────────────────────

/** Read until it equals what is expected, so a check never races a render. */
async function eventually<T>(read: () => Promise<T>, expected: T, message?: string): Promise<void> {
  const deadline = Date.now() + 10_000;
  for (;;) {
    const actual = await read();
    try {
      assert.deepEqual(actual, expected, message);
      return;
    } catch (error) {
      if (Date.now() > deadline) throw error;
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

function searchBox(page: Page, noun: string) {
  return page.getByRole("searchbox", { name: `Search ${noun}` });
}

/** The line beside the box that says how many match. */
async function matchLine(page: Page): Promise<string> {
  return ((await page.locator('[role="search"] + [role="status"]').textContent()) ?? "").trim();
}

/** Each status tab's count, by its label. */
async function tabCounts(page: Page, labels: string[]): Promise<Record<string, number>> {
  const counts: Record<string, number> = {};
  for (const label of labels) {
    const tab = page.getByRole("button", { name: new RegExp(`^${label}\\s*\\d+$`) });
    counts[label] = Number(await tab.locator("span.tabular-nums").textContent());
  }
  return counts;
}

function texts(page: Page, selector: string): Promise<string[]> {
  return page
    .locator(selector)
    .allTextContents()
    .then((all) => all.map((text) => text.trim()));
}

async function open(path: string, routes: ApiRoute[], extra: Partial<Parameters<typeof app.open>[0]> = {}) {
  const view = await app.open({ path, routes, ...extra });
  // The machine running these is shared and busy: give every wait room.
  view.page.setDefaultTimeout(60_000);
  return view;
}

async function close(view: AppView) {
  assert.deepEqual(view.unrouted, [], "every request the page made was answered");
  await view.page.close();
}

// ───────────────────────────── bills ─────────────────────────────

type BillSeed = {
  number: string;
  vendorRef?: string;
  vendor: typeof AWS;
  status: BillListItem["status"];
  issued: string;
  due: string;
  totalCents: number;
};

function bill(id: string, seed: BillSeed): BillListItem {
  const paid = seed.status === "paid" ? seed.totalCents : 0;
  return {
    id,
    companyId: "company",
    vendorId: seed.vendor.id,
    slug: seed.number ? seed.number.toLowerCase() : `bdraft-${id}`,
    numberSeq: 1,
    number: seed.number,
    vendorRef: seed.vendorRef ?? "",
    status: seed.status,
    issueDate: day(seed.issued),
    dueDate: day(seed.due),
    currency: "USD",
    exchangeRate: seed.status === "draft" ? null : 1,
    subtotalCents: seed.totalCents,
    taxCents: 0,
    totalCents: seed.totalCents,
    paidCents: paid,
    balanceCents: seed.status === "void" ? 0 : seed.totalCents - paid,
    notes: "",
    receivedAt: null,
    paidAt: seed.status === "paid" ? hoursAgo(100) : null,
    voidedAt: seed.status === "void" ? hoursAgo(50) : null,
    createdById: "viewer",
    createdAt: day(seed.issued),
    updatedAt: day(seed.issued),
    vendor: { id: seed.vendor.id, name: seed.vendor.name, slug: seed.vendor.slug },
    linesCount: 1,
    paymentsCount: paid > 0 ? 1 : 0,
  };
}

const BILLS: BillListItem[] = [
  bill("b-draft", { number: "", vendor: CAFE, status: "draft", issued: "2026-10-08", due: "2026-11-08", totalCents: 9_000 }),
  bill("b-aws-7", {
    number: "AWS-BILL-0007",
    vendorRef: "INV-2026-000451",
    vendor: AWS,
    status: "sent",
    issued: "2026-10-01",
    due: "2026-12-01",
    totalCents: 120_000,
  }),
  bill("b-aws-6", { number: "AWS-BILL-0006", vendor: AWS, status: "paid", issued: "2026-09-01", due: "2026-10-01", totalCents: 110_000 }),
  bill("b-gs-1", {
    number: "GLOBEX-SUPPLIES-BILL-0001",
    vendorRef: "GS-99",
    vendor: SUPPLIES,
    status: "sent",
    issued: "2026-08-01",
    due: "2026-09-01",
    totalCents: 45_000,
  }),
  bill("b-cafe-1", { number: "CAFE-MULLER-BILL-0001", vendor: CAFE, status: "void", issued: "2026-07-01", due: "2026-08-01", totalCents: 3_000 }),
];

const BILL_TABS = ["All", "Drafts", "Awaiting payment", "Overdue", "Paid", "Void"];
const billNumbers = (page: Page) => texts(page, "tbody tr td.font-mono a");

await app.check("Bills: search by vendor, by the vendor's ref, and every tab counts what matches", async () => {
  const view = await open("/c/acme/finance/bills", [["GET", `${API}/bills`, () => BILLS]]);
  const { page } = view;
  await eventually(() => billNumbers(page), [
    "DRAFT",
    "AWS-BILL-0007",
    "AWS-BILL-0006",
    "GLOBEX-SUPPLIES-BILL-0001",
    "CAFE-MULLER-BILL-0001",
  ]);
  await eventually(() => tabCounts(page, BILL_TABS), {
    All: 5,
    Drafts: 1,
    "Awaiting payment": 1,
    Overdue: 1,
    Paid: 1,
    Void: 1,
  });

  await searchBox(page, "bills").fill("amazon");
  await eventually(() => billNumbers(page), ["AWS-BILL-0007", "AWS-BILL-0006"]);
  await eventually(() => tabCounts(page, BILL_TABS), {
    All: 2,
    Drafts: 0,
    "Awaiting payment": 1,
    Overdue: 0,
    Paid: 1,
    Void: 0,
  });
  assert.equal(await matchLine(page), "2 bills match");
  await view.landedOn("/c/acme/finance/bills?q=amazon");

  // The number on the vendor's own invoice, padded or not, and shown on the row.
  for (const typed of ["INV-2026-000451", "000451", "inv-2026-451"]) {
    await searchBox(page, "bills").fill(typed);
    await eventually(() => billNumbers(page), ["AWS-BILL-0007"], `"${typed}" finds the AWS bill`);
  }
  await page.getByText("Their ref: INV-2026-000451").waitFor();

  // Accents don't matter; the void one waits under its own tab.
  await searchBox(page, "bills").fill("muller");
  await eventually(() => billNumbers(page), ["DRAFT", "CAFE-MULLER-BILL-0001"]);
  await view.click(page.getByRole("button", { name: /^Void\s*\d+$/ }));
  await eventually(() => billNumbers(page), ["CAFE-MULLER-BILL-0001"]);
  await searchBox(page, "bills").fill("globex");
  await page.getByRole("heading", { name: "No bills in this view match “globex”" }).waitFor();
  await page.getByText("1 other bill matches — the counts on the tabs show where.").waitFor();
  await app.shot(page, "list-search-bills");
  await close(view);
});

await app.check("Bills: on a phone the table scrolls sideways instead of cutting columns off", async () => {
  const view = await open("/c/acme/finance/bills", [["GET", `${API}/bills`, () => BILLS]], { touch: true });
  const { page } = view;
  await eventually(async () => (await billNumbers(page)).length, 5);
  await noSidewaysScroll(page, "Bills on a phone");
  const wrapper = page.locator("table").locator("xpath=..");
  assert.equal(await wrapper.evaluate((el) => getComputedStyle(el).overflowX), "auto");
  assert.ok(
    await wrapper.evaluate((el) => el.scrollWidth > el.clientWidth),
    "the table is wider than a phone, and its own box scrolls",
  );
  // The tab counts read at 12px, like every other Finance list's.
  const count = page.getByRole("button", { name: /^Paid\s*\d+$/ }).locator("span.tabular-nums");
  assert.equal(await count.evaluate((el) => getComputedStyle(el).fontSize), "12px");
  await close(view);
});

// ─────────────────────────── credit registers ───────────────────────────

function customerCredit(
  id: string,
  seed: { number: string; customer: typeof ACME; kind: CustomerCreditListItem["kind"]; status: CustomerCreditListItem["status"]; totalCents: number; appliedCents?: number },
): CustomerCreditListItem {
  const applied = seed.appliedCents ?? 0;
  return {
    id,
    companyId: "company",
    customerId: seed.customer.id,
    kind: seed.kind,
    status: seed.status,
    numberSeq: 1,
    number: seed.number,
    slug: seed.number ? seed.number.toLowerCase() : `cdraft-${id}`,
    sourceInvoiceId: null,
    currency: "USD",
    subtotalCents: seed.totalCents,
    taxCents: 0,
    totalCents: seed.totalCents,
    appliedCents: applied,
    refundedCents: 0,
    openCents: seed.totalCents - applied,
    reason: "",
    notes: "",
    issueDate: day("2026-09-15"),
    issuedAt: seed.status === "issued" ? hoursAgo(300) : null,
    voidedAt: null,
    createdAt: hoursAgo(300),
    customer: { ...seed.customer },
  };
}

const CREDIT_NOTES: CustomerCreditListItem[] = [
  customerCredit("cn-draft", { number: "", customer: ACME, kind: "credit_memo", status: "draft", totalCents: 5_000 }),
  customerCredit("cn-acme", {
    number: "ACME-CORP-CN-0001",
    customer: ACME,
    kind: "credit_memo",
    status: "issued",
    totalCents: 50_000,
    appliedCents: 20_000,
  }),
  customerCredit("cn-globex", { number: "GLOBEX-CN-0001", customer: GLOBEX, kind: "deposit", status: "issued", totalCents: 30_000 }),
];

const creditNumbers = (page: Page) => texts(page, "tbody tr td.font-mono a");

await app.check("Credit notes name each one's customer, and search by number or customer", async () => {
  const view = await open("/c/acme/finance/credit-notes", [["GET", `${API}/credit-notes`, () => CREDIT_NOTES]]);
  const { page } = view;
  await eventually(() => creditNumbers(page), ["(draft)", "ACME-CORP-CN-0001", "GLOBEX-CN-0001"]);
  await eventually(() => texts(page, "tbody tr td:nth-child(2)"), ["Acme Corp", "Acme Corp", "Globex"]);

  await searchBox(page, "credit notes").fill("globex");
  await eventually(() => creditNumbers(page), ["GLOBEX-CN-0001"]);
  assert.equal(await matchLine(page), "1 credit note matches");
  await searchBox(page, "credit notes").fill("ap@acme");
  await eventually(() => creditNumbers(page), ["(draft)", "ACME-CORP-CN-0001"]);
  await searchBox(page, "credit notes").fill("CN-1");
  await eventually(() => creditNumbers(page), ["ACME-CORP-CN-0001", "GLOBEX-CN-0001"]);

  await searchBox(page, "credit notes").fill("initech");
  await page.getByRole("heading", { name: "No credit notes match “initech”" }).waitFor();
  await page.getByText("Search finds credit notes by number, or by the customer’s name or email.").waitFor();
  await view.click(page.getByRole("button", { name: "Clear search" }).last());
  await eventually(async () => (await creditNumbers(page)).length, 3);
  await waitForFocus(searchBox(page, "credit notes"));
  await app.shot(page, "list-search-credit-notes");
  await close(view);
});

const VENDOR_CREDITS: VendorCreditListItem[] = [
  {
    id: "vc-aws",
    companyId: "company",
    vendorId: AWS.id,
    status: "issued",
    number: "AWS-VC-0001",
    slug: "aws-vc-0001",
    sourceBillId: null,
    currency: "USD",
    subtotalCents: 2_500,
    taxCents: 0,
    totalCents: 2_500,
    appliedCents: 0,
    refundedCents: 500,
    openCents: 2_000,
    reason: "",
    notes: "",
    issueDate: day("2026-09-20"),
    createdAt: hoursAgo(200),
    vendor: { ...AWS },
  },
  {
    id: "vc-supplies",
    companyId: "company",
    vendorId: SUPPLIES.id,
    status: "issued",
    number: "GLOBEX-SUPPLIES-VC-0001",
    slug: "globex-supplies-vc-0001",
    sourceBillId: null,
    currency: "USD",
    subtotalCents: 1_000,
    taxCents: 0,
    totalCents: 1_000,
    appliedCents: 0,
    refundedCents: 0,
    openCents: 1_000,
    reason: "",
    notes: "",
    issueDate: day("2026-09-10"),
    createdAt: hoursAgo(400),
    vendor: { ...SUPPLIES },
  },
];

await app.check("Vendor credits name each one's vendor, and search by number or vendor", async () => {
  const view = await open("/c/acme/finance/vendor-credits", [
    ["GET", `${API}/vendor-credits`, () => VENDOR_CREDITS],
  ]);
  const { page } = view;
  await eventually(() => texts(page, "tbody tr td:nth-child(2)"), ["Amazon Web Services", "Globex Supplies"]);
  await searchBox(page, "vendor credits").fill("billing@aws");
  await eventually(() => creditNumbers(page), ["AWS-VC-0001"]);
  await searchBox(page, "vendor credits").fill("supplies vc-1");
  await eventually(() => creditNumbers(page), ["GLOBEX-SUPPLIES-VC-0001"]);
  await close(view);
});

// ─────────────────────────── recurring invoices ───────────────────────────

function schedule(
  id: string,
  seed: { name: string; customer: typeof ACME; status: RecurringInvoiceListItem["status"]; archived?: boolean },
): RecurringInvoiceListItem {
  return {
    id,
    companyId: "company",
    customerId: seed.customer.id,
    subsidiaryId: null,
    slug: seed.name.toLowerCase().replace(/[^a-z0-9]+/g, "-"),
    name: seed.name,
    cronExpr: "0 9 1 * *",
    frequency: "monthly",
    intervalCount: 1,
    status: seed.status,
    daysUntilDue: 14,
    autoSend: true,
    currency: "USD",
    notes: "",
    footer: "",
    discountPercent: 0,
    discountAmountCents: 0,
    nextRunAt: seed.status === "active" ? "2026-11-01T09:00:00.000Z" : null,
    lastRunAt: null,
    lastInvoiceSlug: "",
    runsCreated: 3,
    maxRuns: null,
    endsOn: null,
    archivedAt: seed.archived ? hoursAgo(30) : null,
    createdById: "viewer",
    createdAt: hoursAgo(2000),
    updatedAt: hoursAgo(2000),
    customer: { ...seed.customer },
    linesCount: 1,
    subtotalCents: 100_000,
    totalCents: 100_000,
    discountCents: 0,
    latestRun: null,
  };
}

const SCHEDULES: RecurringInvoiceListItem[] = [
  schedule("ri-acme", { name: "Acme monthly retainer", customer: ACME, status: "active" }),
  schedule("ri-globex", { name: "Globex annual licence", customer: GLOBEX, status: "paused" }),
  schedule("ri-old", { name: "Old Acme hosting", customer: ACME, status: "ended", archived: true }),
];

const METRICS: RecurringRevenueMetrics = {
  currency: "USD",
  arrCents: 12_000_000,
  mrrCents: 1_000_000,
  activeSchedules: 1,
  activeCustomers: 1,
  cadences: [{ frequency: "monthly", schedules: 1, arrCents: 12_000_000 }],
  largestCustomer: { id: ACME.id, name: ACME.name, slug: ACME.slug, arrCents: 12_000_000 },
  upcoming: { days: 30, invoices: 1, totalCents: 1_000_000 },
  paused: { schedules: 1, arrCents: 1_200_000 },
  ending: { days: 90, schedules: 0, arrCents: 0, firstEndsAt: null },
  converted: [],
  unconverted: [],
};

await app.check("Recurring invoices: search by name or customer, and a name is a link", async () => {
  const view = await open("/c/acme/finance/recurring-invoices", [
    ["GET", `${API}/recurring-invoices/metrics`, () => METRICS],
    ["GET", `${API}/recurring-invoices`, () => SCHEDULES],
    ["GET", `${API}/finance/subsidiaries`, () => []],
  ]);
  const { page } = view;
  const names = () => texts(page, "tbody tr td a");
  await eventually(names, ["Acme monthly retainer", "Globex annual licence"]);

  await searchBox(page, "schedules").fill("acme");
  await eventually(names, ["Acme monthly retainer"]);
  await eventually(() => tabCounts(page, ["All", "Active", "Paused", "Ended", "Archived"]), {
    All: 1,
    Active: 1,
    Paused: 0,
    Ended: 0,
    Archived: 1,
  });
  assert.equal(await matchLine(page), "2 schedules match");
  // The revenue figures are the whole book's, searching or not.
  await page.getByRole("region", { name: "Recurring revenue" }).waitFor();

  await searchBox(page, "schedules").fill("licence");
  await eventually(names, ["Globex annual licence"]);
  const link = page.getByRole("link", { name: "Globex annual licence" });
  assert.equal(await link.getAttribute("href"), "/c/acme/finance/recurring-invoices/globex-annual-licence");
  await link.focus();
  await waitForFocus(link, "a keyboard reaches the schedule by its name");
  await app.shot(page, "list-search-recurring");
  await close(view);
});

// ─────────────────────────── vendors ───────────────────────────

function vendor(seed: typeof AWS & { taxNumber?: string; archived?: boolean }): Vendor {
  return {
    id: seed.id,
    companyId: "company",
    name: seed.name,
    slug: seed.slug,
    email: seed.email,
    phone: "",
    address: "",
    taxNumber: seed.taxNumber ?? "",
    currency: "USD",
    notes: "",
    archivedAt: seed.archived ? hoursAgo(10) : null,
    createdById: "viewer",
    createdAt: hoursAgo(1000),
    updatedAt: hoursAgo(1000),
  };
}

const VENDORS: Vendor[] = [
  vendor({ ...AWS, taxNumber: "US-123456789" }),
  vendor(SUPPLIES),
  vendor(CAFE),
  vendor({ id: "vendor-printer", name: "Old Printer Co", slug: "old-printer", email: "", archived: true }),
];

await app.check("Vendors: search by name, email or tax number, archived ones when shown", async () => {
  const view = await open("/c/acme/finance/vendors", [
    [
      "GET",
      `${API}/vendors`,
      ({ url }) =>
        url.searchParams.get("archived") === "true" ? VENDORS : VENDORS.filter((v) => !v.archivedAt),
    ],
  ]);
  const { page } = view;
  const names = () => texts(page, "tbody tr td:first-child button");
  await eventually(names, ["Amazon Web Services", "Globex Supplies", "Café Müller"]);

  await searchBox(page, "vendors").fill("123456");
  await eventually(names, ["Amazon Web Services"]);
  await searchBox(page, "vendors").fill("supplies.example");
  await eventually(names, ["Globex Supplies"]);
  await searchBox(page, "vendors").fill("cafe");
  await eventually(names, ["Café Müller"]);

  await searchBox(page, "vendors").fill("printer");
  await page.getByRole("heading", { name: "No vendors match “printer”" }).waitFor();
  await page.getByText(/Archived vendors are left out until you tick Show archived\./).waitFor();
  await view.click(page.getByLabel("Show archived"));
  await eventually(names, ["Old Printer Co"]);
  await close(view);
});

// ─────────────────────────── chart of accounts ───────────────────────────

function account(code: string, name: string, type: Account["type"], isSystem = false): Account {
  return {
    id: `acc-${code}`,
    companyId: "company",
    code,
    name,
    type,
    parentId: null,
    isSystem,
    archivedAt: null,
    createdAt: hoursAgo(5000),
    updatedAt: hoursAgo(5000),
  };
}

const ACCOUNTS: Account[] = [
  account("1000", "Cash", "asset", true),
  account("1200", "Accounts Receivable", "asset", true),
  account("2000", "Accounts Payable", "liability", true),
  account("4000", "Sales", "revenue", true),
  account("6100", "Rent", "expense"),
  account("6150", "Storage rent", "expense"),
  account("6200", "Software", "expense"),
];

await app.check("Chart of accounts: search by code, name or type", async () => {
  const view = await open("/c/acme/finance/accounts", [["GET", `${API}/accounts`, () => ACCOUNTS]]);
  const { page } = view;
  const codes = () => texts(page, "table td.font-mono");
  await eventually(codes, ["1000", "1200", "2000", "4000", "6100", "6150", "6200"]);

  await searchBox(page, "accounts").fill("rent");
  await eventually(codes, ["6100", "6150"]);
  // Only the Expense group is left on screen.
  assert.equal(await page.getByRole("heading", { name: "Asset", exact: true }).count(), 0);
  await page.getByRole("heading", { name: "Expense", exact: true }).waitFor();
  assert.equal(await matchLine(page), "2 accounts match");

  await searchBox(page, "accounts").fill("61");
  await eventually(codes, ["6100", "6150"]);
  // Revenue reads as Income, and either word finds it.
  for (const typed of ["income", "revenue"]) {
    await searchBox(page, "accounts").fill(typed);
    await eventually(codes, ["4000"], `"${typed}" finds Sales`);
  }
  await searchBox(page, "accounts").fill("expense software");
  await eventually(codes, ["6200"]);
  await searchBox(page, "accounts").fill("payroll");
  await page.getByRole("heading", { name: "No accounts match “payroll”" }).waitFor();
  await app.shot(page, "list-search-accounts");
  await close(view);
});

// ─────────────────────────── contracts ───────────────────────────

function contract(id: string, title: string, filename: string, customer: typeof ACME | null): CustomerContract {
  return {
    id,
    companyId: "company",
    customerId: customer?.id ?? null,
    title,
    filename,
    mimeType: "application/pdf",
    sizeBytes: 120_000,
    signedAt: day("2026-06-01"),
    notes: "",
    uploadedByUserId: "viewer",
    createdAt: hoursAgo(900),
    updatedAt: hoursAgo(900),
    customer: customer ? { id: customer.id, name: customer.name, slug: customer.slug } : null,
  };
}

const CONTRACTS: CustomerContract[] = [
  contract("k-msa", "Master services agreement", "msa-acme.pdf", ACME),
  contract("k-nda", "Mutual NDA", "nda-globex.pdf", GLOBEX),
  contract("k-pilot", "Pilot order form", "pilot.pdf", null),
];

await app.check("Contracts: search by title, file name or customer, within the customer picked", async () => {
  const view = await open("/c/acme/customers/contracts", [
    ["GET", `${API}/contracts`, () => CONTRACTS],
    [
      "GET",
      `${API}/customers`,
      () => [ACME, GLOBEX].map((c) => ({ ...c, archivedAt: null, domain: "", accountStatus: "customer" })),
    ],
  ]);
  const { page } = view;
  const titles = () => texts(page, "tbody tr td:first-child div.font-medium");
  await eventually(titles, ["Master services agreement", "Mutual NDA", "Pilot order form"]);

  await searchBox(page, "contracts").fill("nda");
  await eventually(titles, ["Mutual NDA"]);
  await searchBox(page, "contracts").fill("acme");
  await eventually(titles, ["Master services agreement"]);
  await searchBox(page, "contracts").fill("pilot.pdf");
  await eventually(titles, ["Pilot order form"]);

  // Within one customer, a search for another's says where it looked.
  await view.click(page.getByRole("combobox", { name: "Filter by customer" }));
  await view.click(page.getByRole("option", { name: /^Globex/ }));
  await searchBox(page, "contracts").fill("agreement");
  await page.getByRole("heading", { name: "No contracts match “agreement”" }).waitFor();
  await page.getByText(/among the ones for the customer picked above/).waitFor();
  await close(view);
});

// ─────────────────────────── recorded meetings ───────────────────────────

function meeting(index: number): Meeting {
  // Newest first: index 0 is today, each one a day earlier.
  const at = new Date(Date.UTC(2026, 9, 9, 9) - index * 86_400_000).toISOString();
  return {
    id: `m-${String(index).padStart(3, "0")}`,
    calendarEventId: null,
    accountId: null,
    title: `Weekly sync #${120 - index}`,
    scheduledStartAt: at,
    scheduledEndAt: new Date(Date.parse(at) + 30 * 60_000).toISOString(),
    startedAt: at,
    endedAt: null,
    conferenceProvider: "meet",
    conferenceUrl: "",
    status: "ready",
    statusMessage: "",
    recordingSource: "notetaker",
    hasRecording: true,
    recordingMime: "video/mp4",
    recordingBytes: 1_000,
    durationMs: 30 * 60_000,
    transcriptState: "ready",
    transcriptError: "",
    summaryText: "",
    actionItems: [],
    notetakerEmployeeId: null,
    linkedAt: null,
    summarisedAt: null,
    customerId: null,
    customerChosen: false,
    customer: null,
    dealId: null,
    createdAt: at,
  };
}

const MEETINGS = Array.from({ length: 120 }, (_, index) => meeting(index));

await app.check("Recorded meetings reach past the newest 50 with Load older", async () => {
  const asked: string[] = [];
  const view = await open("/c/acme/meetings/recorded", [
    [
      "GET",
      `${API}/meetings`,
      ({ url }) => {
        asked.push(url.search);
        const limit = Number(url.searchParams.get("limit"));
        assert.ok(limit > 0, "every read asks for a page");
        const from = Number(url.searchParams.get("cursor") ?? "0");
        const rows = MEETINGS.slice(from, from + limit);
        const next = from + rows.length;
        return {
          meetings: rows,
          total: MEETINGS.length,
          hasMore: next < MEETINGS.length,
          nextCursor: next < MEETINGS.length ? String(next) : null,
        };
      },
    ],
  ]);
  const { page } = view;
  const rows = page.locator('a[href^="/c/acme/meetings/m-"]');
  await eventually(() => rows.count(), 50);
  await page.getByText("Showing 50 of 120").waitFor();

  await view.click(page.getByRole("button", { name: "Load older meetings" }));
  await eventually(() => rows.count(), 100);
  await page.getByText("Showing 100 of 120").waitFor();
  await view.click(page.getByRole("button", { name: "Load older meetings" }));
  await eventually(() => rows.count(), 120);
  assert.equal(await page.getByRole("button", { name: "Load older meetings" }).count(), 0, "nothing older");
  await page.getByText("Weekly sync #1", { exact: true }).waitFor();
  assert.deepEqual(asked, ["?limit=50", "?limit=50&cursor=50", "?limit=50&cursor=100"]);
  await app.shot(page, "list-search-meetings-recorded");
  await close(view);
});

await app.finish();
