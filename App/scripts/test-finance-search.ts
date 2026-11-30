/**
 * Real Chrome coverage for the search box on Finance → Invoices and Finance →
 * Estimates, on the real App against a deterministic API: typing narrows the
 * list to the documents whose number, customer or recurring invoice match,
 * every status tab counts what matches, and the line beside the box says how
 * many do; a number finds its document however it is typed, and notes are
 * left out; nothing matching on screen says whether anything elsewhere does,
 * and clears in one click; a figure's view and the search narrow together,
 * the address keeps both, and opening that address brings them back; a new
 * search clears a selection and Escape empties the box; and it fits a phone
 * and reads in the dark.
 * Run with `npm run test:finance-search`.
 */
import assert from "node:assert/strict";
import type { Page } from "playwright-core";
import type { EstimateListItem, InvoiceListItem } from "../client/lib/api";
import type { EstimateStats, InvoiceStats } from "../shared/financeStats";
import {
  API,
  hoursAgo,
  noSidewaysScroll,
  startApp,
  waitForFocus,
  type ApiRoute,
  type AppView,
} from "./appFixture";

const app = await startApp("Finance search — Invoices and Estimates");

// The fixture's clock reads 2026-10-09 09:00 UTC.
const TODAY = "2026-10-09";
const day = (date: string) => `${date}T00:00:00.000Z`;

// ───────────────────────────── fixtures ─────────────────────────────

const ACME = { id: "acct-acme", name: "Acme Corp", slug: "acme-corp", email: "ap@acme.example" };
const GLOBEX = { id: "acct-globex", name: "Globex", slug: "globex", email: "billing@globex.example" };
const SOCIETE = {
  id: "acct-sg",
  name: "Société Générale",
  slug: "societe-generale",
  email: "compta@sg.example",
};
type Customer = typeof ACME;

/** On every invoice, so a word from it would match them all. */
const NOTES = "Payment due within 30 days. Thank you for your business.";

type InvoiceSeed = {
  number: string;
  customer: Customer;
  status: InvoiceListItem["status"];
  issued: string;
  due: string;
  totalCents: number;
  archived?: boolean;
  /** The recurring invoice that created it. */
  schedule?: string;
};

function invoice(id: string, seed: InvoiceSeed): InvoiceListItem {
  const paid = seed.status === "paid" ? seed.totalCents : 0;
  const schedule = seed.schedule
    ? { id: `schedule-${id}`, name: seed.schedule, slug: `schedule-${id}` }
    : null;
  return {
    id,
    companyId: "company",
    customerId: seed.customer.id,
    subsidiaryId: null,
    issuerSnapshot: null,
    slug: seed.number ? seed.number.toLowerCase() : `draft-${id}`,
    numberSeq: 1,
    number: seed.number,
    status: seed.status,
    issueDate: day(seed.issued),
    dueDate: day(seed.due),
    currency: "USD",
    exchangeRate: seed.status === "draft" ? null : 1,
    subtotalCents: seed.totalCents,
    discountPercent: 0,
    discountAmountCents: 0,
    discountCents: 0,
    taxCents: 0,
    totalCents: seed.totalCents,
    paidCents: paid,
    creditedCents: 0,
    writtenOffCents: 0,
    balanceCents: seed.status === "void" ? 0 : seed.totalCents - paid,
    notes: NOTES,
    footer: "",
    sentAt: seed.status === "draft" ? null : day(seed.issued),
    paidAt: seed.status === "paid" ? hoursAgo(200) : null,
    voidedAt: seed.status === "void" ? hoursAgo(100) : null,
    archivedAt: seed.archived ? hoursAgo(50) : null,
    recurringInvoiceId: schedule?.id ?? null,
    createdById: "viewer",
    createdAt: day(seed.issued),
    updatedAt: day(seed.issued),
    customer: seed.customer,
    recurringInvoice: schedule,
    linesCount: 1,
    paymentsCount: paid > 0 ? 1 : 0,
  };
}

// Newest first, as the server lists them.
const INVOICES: InvoiceListItem[] = [
  invoice("inv-draft", {
    number: "",
    customer: GLOBEX,
    status: "draft",
    issued: "2026-10-08",
    due: "2026-10-22",
    totalCents: 50_000,
  }),
  invoice("inv-acme-120", {
    number: "ACME-CORP-INV-0120",
    customer: ACME,
    status: "sent",
    issued: "2026-10-01",
    due: "2026-12-01",
    totalCents: 300_000,
  }),
  invoice("inv-acme-12", {
    number: "ACME-CORP-INV-0012",
    customer: ACME,
    status: "paid",
    issued: "2026-09-01",
    due: "2026-10-01",
    totalCents: 120_000,
    schedule: "Acme monthly retainer",
  }),
  invoice("inv-sg-1", {
    number: "SOCIETE-GENERALE-INV-0001",
    customer: SOCIETE,
    status: "paid",
    issued: "2026-08-20",
    due: "2026-09-20",
    totalCents: 80_000,
    archived: true,
  }),
  invoice("inv-globex-3", {
    number: "GLOBEX-INV-0003",
    customer: GLOBEX,
    status: "sent",
    issued: "2026-07-26",
    due: "2026-08-25",
    totalCents: 120_000,
  }),
  invoice("inv-globex-2", {
    number: "GLOBEX-INV-0002",
    customer: GLOBEX,
    status: "paid",
    issued: "2026-07-01",
    due: "2026-07-31",
    totalCents: 150_000,
  }),
  invoice("inv-globex-1", {
    number: "GLOBEX-INV-0001",
    customer: GLOBEX,
    status: "void",
    issued: "2026-06-15",
    due: "2026-07-15",
    totalCents: 77_700,
  }),
  invoice("inv-acme-1", {
    number: "ACME-CORP-INV-0001",
    customer: ACME,
    status: "sent",
    issued: "2026-06-01",
    due: "2026-07-01",
    totalCents: 450_000,
  }),
];

/** Everything not void or archived: what the list opens on. */
const ACTIVE = [
  "DRAFT",
  "ACME-CORP-INV-0120",
  "ACME-CORP-INV-0012",
  "GLOBEX-INV-0003",
  "GLOBEX-INV-0002",
  "ACME-CORP-INV-0001",
];

const docs = (ids: string[], amountCents: number) => ({ count: ids.length, amountCents, ids });

const INVOICE_STATS: InvoiceStats = {
  currency: "USD",
  timeZone: "Europe/London",
  today: TODAY,
  issuedInvoices: 7,
  outstanding: { ...docs(["inv-acme-120", "inv-globex-3", "inv-acme-1"], 870_000), customers: 2 },
  ageing: [
    { bucket: "current", ...docs(["inv-acme-120"], 300_000) },
    { bucket: "1-30", ...docs([], 0) },
    { bucket: "31-60", ...docs(["inv-globex-3"], 120_000) },
    { bucket: "61-90", ...docs([], 0) },
    { bucket: "90+", ...docs(["inv-acme-1"], 450_000) },
  ],
  overdue: {
    ...docs(["inv-acme-1", "inv-globex-3"], 570_000),
    oldest: { id: "inv-acme-1", number: "ACME-CORP-INV-0001", slug: "acme-corp-inv-0001", daysLate: 100 },
  },
  dueSoon: { ...docs([], 0), days: 30 },
  paid: { ...docs(["inv-acme-12"], 120_000), days: 30, previousCents: 0, previousCount: 0 },
  daysToPay: { days: 90, averageDays: 20, count: 2, ids: ["inv-acme-12", "inv-globex-2"] },
  largestCustomer: {
    id: ACME.id,
    name: ACME.name,
    slug: ACME.slug,
    ...docs(["inv-acme-120", "inv-acme-1"], 750_000),
  },
  converted: [],
  unconverted: [],
};

type EstimateSeed = {
  number: string;
  customer: Customer;
  status: EstimateListItem["status"];
  issued: string;
  validUntil: string;
  totalCents: number;
  archived?: boolean;
};

function estimate(id: string, seed: EstimateSeed): EstimateListItem {
  return {
    id,
    companyId: "company",
    customerId: seed.customer.id,
    subsidiaryId: null,
    issuerSnapshot: null,
    slug: seed.number ? seed.number.toLowerCase() : `edraft-${id}`,
    numberSeq: 1,
    number: seed.number,
    status: seed.status,
    issueDate: day(seed.issued),
    validUntil: day(seed.validUntil),
    currency: "USD",
    subtotalCents: seed.totalCents,
    discountPercent: 0,
    discountAmountCents: 0,
    discountCents: 0,
    taxCents: 0,
    totalCents: seed.totalCents,
    notes: NOTES,
    footer: "",
    sentAt: seed.status === "draft" ? null : day(seed.issued),
    acceptedAt: seed.status === "accepted" ? hoursAgo(720) : null,
    declinedAt: seed.status === "declined" ? hoursAgo(300) : null,
    voidedAt: null,
    invoiceId: null,
    convertedAt: null,
    archivedAt: seed.archived ? hoursAgo(20) : null,
    createdById: "viewer",
    createdAt: day(seed.issued),
    updatedAt: day(seed.issued),
    customer: { ...seed.customer, billingAddress: "" },
    invoice: null,
    linesCount: 1,
  };
}

const ESTIMATES: EstimateListItem[] = [
  estimate("est-draft", {
    number: "",
    customer: ACME,
    status: "draft",
    issued: "2026-10-08",
    validUntil: "2026-11-08",
    totalCents: 400_000,
  }),
  estimate("est-globex-2", {
    number: "GLOBEX-EST-0002",
    customer: GLOBEX,
    status: "sent",
    issued: "2026-10-01",
    validUntil: "2026-11-30",
    totalCents: 100_000,
  }),
  estimate("est-sg-1", {
    number: "SOCIETE-GENERALE-EST-0001",
    customer: SOCIETE,
    status: "sent",
    issued: "2026-09-15",
    validUntil: "2026-10-15",
    totalCents: 50_000,
  }),
  estimate("est-acme-2", {
    number: "ACME-CORP-EST-0002",
    customer: ACME,
    status: "accepted",
    issued: "2026-09-01",
    validUntil: "2026-10-01",
    totalCents: 70_000,
  }),
  estimate("est-acme-1", {
    number: "ACME-CORP-EST-0001",
    customer: ACME,
    status: "declined",
    issued: "2026-08-15",
    validUntil: "2026-09-15",
    totalCents: 15_000,
    archived: true,
  }),
];

/** Nothing issued to sum up, so the list leads with no figures. */
const NO_ESTIMATE_FIGURES: EstimateStats = {
  currency: "USD",
  timeZone: "Europe/London",
  today: TODAY,
  issuedEstimates: 0,
  open: { ...docs([], 0), customers: 0 },
  expiringSoon: { ...docs([], 0), days: 14, firstValidUntil: null },
  acceptedNotInvoiced: { ...docs([], 0), oldestDaysWaiting: null },
  recent: {
    days: 90,
    outcomes: [],
    acceptance: { accepted: 0, decided: 0, ids: [] },
    lost: { ...docs([], 0), declined: 0, expired: 0 },
  },
  largestCustomer: null,
  converted: [],
  unconverted: [],
};

const invoiceRoutes = (): ApiRoute[] => [
  ["GET", `${API}/invoices/stats`, () => INVOICE_STATS],
  ["GET", `${API}/invoices`, () => INVOICES],
];

const estimateRoutes = (): ApiRoute[] => [
  ["GET", `${API}/estimates/stats`, () => NO_ESTIMATE_FIGURES],
  ["GET", `${API}/estimates`, () => ESTIMATES],
];

// ───────────────────────────── helpers ─────────────────────────────

const INVOICE_TABS = ["Active", "Drafts", "Sent", "Overdue", "Paid", "Credited", "Written off", "Void", "Archived"];
const ESTIMATE_TABS = ["All", "Drafts", "Sent", "Expired", "Accepted", "Declined", "Invoiced", "Void", "Archived"];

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

function searchBox(page: Page, noun: "invoices" | "estimates" = "invoices") {
  return page.getByRole("searchbox", { name: `Search ${noun}` });
}

/** The numbers of the rows the list shows, in order. */
function shownNumbers(page: Page): Promise<string[]> {
  return page.locator("tbody tr td.font-mono a:first-child").allTextContents();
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

/** The line beside the box that says how many match. */
async function matchLine(page: Page): Promise<string> {
  return ((await page.locator('[role="search"] + [role="status"]').textContent()) ?? "").trim();
}

/** The line above the list naming a figure's view. */
async function viewLine(page: Page): Promise<string> {
  const text = await page.locator('p[role="status"]').textContent();
  return (text ?? "").replace(/\s+/g, " ").trim();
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

// ───────────────────────────── invoices ─────────────────────────────

await app.check("Typing narrows the invoices to a customer's, and every tab counts what matches", async () => {
  const view = await open("/c/acme/finance/invoices", invoiceRoutes());
  const { page } = view;
  const figures = page.getByRole("region", { name: "Invoice figures" });
  await figures.waitFor();
  const outstanding = await figures.locator("p.text-3xl").textContent();
  await eventually(() => shownNumbers(page), ACTIVE, "the list opens on Active");
  assert.equal(await matchLine(page), "", "nothing to count before a search");

  await searchBox(page).fill("Globex");
  await eventually(() => shownNumbers(page), ["DRAFT", "GLOBEX-INV-0003", "GLOBEX-INV-0002"]);
  await eventually(() => tabCounts(page, INVOICE_TABS), {
    Active: 3,
    Drafts: 1,
    Sent: 0,
    Overdue: 1,
    Paid: 1,
    Credited: 0,
    "Written off": 0,
    Void: 1,
    Archived: 0,
  });
  assert.equal(await matchLine(page), "4 invoices match", "the void one counts too");
  await view.landedOn("/c/acme/finance/invoices?q=Globex");
  assert.equal(
    await figures.locator("p.text-3xl").textContent(),
    outstanding,
    "the figures are the books', not the search's",
  );
  await app.shot(page, "finance-search-invoices-desktop");

  // A recurring invoice's name finds the invoices it created.
  await searchBox(page).fill("retainer");
  await eventually(() => shownNumbers(page), ["ACME-CORP-INV-0012"]);
  assert.equal(await matchLine(page), "1 invoice matches");
  await close(view);
});

await app.check("A number finds its invoice however it is typed, and notes are left out", async () => {
  const view = await open("/c/acme/finance/invoices", invoiceRoutes());
  const { page } = view;
  await eventually(() => shownNumbers(page), ACTIVE);
  for (const typed of ["ACME-CORP-INV-0012", "INV-0012", "0012", "INV-12", "inv12", "#12"]) {
    await searchBox(page).fill(typed);
    await eventually(() => shownNumbers(page), ["ACME-CORP-INV-0012"], `"${typed}" finds invoice 12`);
  }
  // Every word must match, each in any field.
  await searchBox(page).fill("acme inv-1");
  await eventually(() => shownNumbers(page), ["ACME-CORP-INV-0001"]);

  // The same payment terms are on every invoice, so they aren't searched.
  await searchBox(page).fill("business");
  await page.getByRole("heading", { name: "No invoices match “business”" }).waitFor();
  await page.getByText("Search finds invoices by number, or by the customer’s name or email.").waitFor();
  assert.equal(await matchLine(page), "No invoices match");
  await close(view);
});

await app.check("Nothing matching on screen says where matches are, and clears in one click", async () => {
  const view = await open("/c/acme/finance/invoices", invoiceRoutes());
  const { page } = view;
  await eventually(() => shownNumbers(page), ACTIVE);

  // Accents don't matter, and the one match is archived.
  await searchBox(page).fill("societe");
  await page.getByRole("heading", { name: "No invoices in this view match “societe”" }).waitFor();
  await page.getByText("1 other invoice matches — the counts on the tabs show where.").waitFor();
  assert.equal(await matchLine(page), "1 invoice matches");
  await eventually(async () => (await tabCounts(page, ["Archived"])).Archived, 1);
  await view.click(page.getByRole("button", { name: /^Archived\s*\d+$/ }));
  await eventually(() => shownNumbers(page), ["SOCIETE-GENERALE-INV-0001"]);

  await view.click(page.getByRole("button", { name: /^Active\s*\d+$/ }));
  await page.getByRole("heading", { name: "No invoices in this view match “societe”" }).waitFor();
  await view.click(page.getByRole("button", { name: "Clear search" }).last());
  await eventually(() => shownNumbers(page), ACTIVE);
  assert.equal(await searchBox(page).inputValue(), "");
  await waitForFocus(searchBox(page), "the cursor is back in the box, ready for the next search");
  await view.landedOn("/c/acme/finance/invoices");
  assert.equal(await matchLine(page), "");
  await close(view);
});

await app.check("A figure's view and the search narrow together, and the address keeps both", async () => {
  const view = await open("/c/acme/finance/invoices", invoiceRoutes());
  const { page } = view;
  const figures = page.getByRole("region", { name: "Invoice figures" });
  await searchBox(page).fill("acme");
  await view.landedOn("/c/acme/finance/invoices?q=acme");
  await eventually(() => shownNumbers(page), ["ACME-CORP-INV-0120", "ACME-CORP-INV-0012", "ACME-CORP-INV-0001"]);

  await view.click(figures.getByRole("button", { name: /^Overdue/ }));
  await view.landedOn("/c/acme/finance/invoices?q=acme&show=overdue");
  await eventually(() => shownNumbers(page), ["ACME-CORP-INV-0001"]);
  await eventually(() => viewLine(page), "Overdue · 1 invoice");

  // Show all ends the figure's view, not the search.
  await view.click(page.getByRole("button", { name: "Show all" }));
  await view.landedOn("/c/acme/finance/invoices?q=acme");
  await eventually(() => shownNumbers(page), ["ACME-CORP-INV-0120", "ACME-CORP-INV-0012", "ACME-CORP-INV-0001"]);
  await close(view);

  // A link, a reload or the way back opens the list as it was left.
  const linked = await open("/c/acme/finance/invoices?show=overdue&q=globex", invoiceRoutes());
  assert.equal(await searchBox(linked.page).inputValue(), "globex");
  await eventually(() => shownNumbers(linked.page), ["GLOBEX-INV-0003"]);
  await eventually(() => viewLine(linked.page), "Overdue · 1 invoice");
  assert.equal(await matchLine(linked.page), "4 invoices match");
  await close(linked);
});

await app.check("A new search clears a selection, and Escape empties the box", async () => {
  const view = await open("/c/acme/finance/invoices", invoiceRoutes());
  const { page } = view;
  await eventually(() => shownNumbers(page), ACTIVE);
  const row = page.locator("tbody tr", { hasText: "ACME-CORP-INV-0012" });
  await view.click(row.getByRole("checkbox"));
  await page.getByText("1 selected").waitFor();

  // The ticked invoice is still on screen, but it was ticked in another list.
  await searchBox(page).fill("acme");
  await eventually(() => shownNumbers(page), ["ACME-CORP-INV-0120", "ACME-CORP-INV-0012", "ACME-CORP-INV-0001"]);
  await eventually(() => page.getByText("1 selected").count(), 0, "the selection is cleared");
  assert.equal(await row.getByRole("checkbox").isChecked(), false);

  await searchBox(page).press("Escape");
  await eventually(() => searchBox(page).inputValue(), "");
  await eventually(() => shownNumbers(page), ACTIVE);
  await view.landedOn("/c/acme/finance/invoices");
  await close(view);
});

// ───────────────────────────── estimates ─────────────────────────────

await app.check("Estimates search by customer and by number the same way", async () => {
  const view = await open("/c/acme/finance/estimates", estimateRoutes());
  const { page } = view;
  await eventually(() => shownNumbers(page), [
    "DRAFT",
    "GLOBEX-EST-0002",
    "SOCIETE-GENERALE-EST-0001",
    "ACME-CORP-EST-0002",
  ]);

  await searchBox(page, "estimates").fill("acme corp");
  await eventually(() => shownNumbers(page), ["DRAFT", "ACME-CORP-EST-0002"]);
  await eventually(() => tabCounts(page, ESTIMATE_TABS), {
    All: 2,
    Drafts: 1,
    Sent: 0,
    Expired: 0,
    Accepted: 1,
    Declined: 0,
    Invoiced: 0,
    Void: 0,
    Archived: 1,
  });
  assert.equal(await matchLine(page), "3 estimates match");
  await view.landedOn("/c/acme/finance/estimates?q=acme+corp");
  await app.shot(page, "finance-search-estimates-desktop");

  await searchBox(page, "estimates").fill("EST-2");
  await eventually(() => shownNumbers(page), ["GLOBEX-EST-0002", "ACME-CORP-EST-0002"]);
  await searchBox(page, "estimates").fill("ap@acme.example est-1");
  await page.getByRole("heading", { name: "No estimates in this view match “ap@acme.example est-1”" }).waitFor();
  await view.click(page.getByRole("button", { name: /^Archived\s*\d+$/ }));
  await eventually(() => shownNumbers(page), ["ACME-CORP-EST-0001"]);
  await close(view);
});

// ───────────────────────────── fit ─────────────────────────────

await app.check("On a phone the box spans the page, and in the dark it reads", async () => {
  const phone = await open("/c/acme/finance/invoices", invoiceRoutes(), { touch: true });
  await eventually(() => shownNumbers(phone.page), ACTIVE);
  await searchBox(phone.page).fill("globex");
  await eventually(() => shownNumbers(phone.page), ["DRAFT", "GLOBEX-INV-0003", "GLOBEX-INV-0002"]);
  const box = await phone.page.getByRole("search").boundingBox();
  assert.ok(box, "the box is on screen");
  // The page's own 16px padding either side, and nothing else beside it.
  assert.ok(box.width >= 390 - 2 * 16 - 1, `the box spans the page (${box.width}px)`);
  await noSidewaysScroll(phone.page, "Invoices on a phone, searching");
  // The figures fill the first screen; show the box with the tabs and rows under it.
  await phone.page.getByRole("search").evaluate((el) => el.scrollIntoView({ block: "start" }));
  await app.shot(phone.page, "finance-search-invoices-mobile");
  await close(phone);

  const dark = await open("/c/acme/finance/estimates", estimateRoutes(), { scheme: "dark" });
  await searchBox(dark.page, "estimates").fill("nothing like this");
  await dark.page.getByRole("heading", { name: "No estimates match “nothing like this”" }).waitFor();
  await app.shot(dark.page, "finance-search-estimates-dark");
  await close(dark);
});

await app.finish();
