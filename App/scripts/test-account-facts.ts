/**
 * Real Chrome coverage for the Account facts panel on a Revenue account's page:
 * the current facts with their date, source and author; History with the facts
 * newer ones replaced; adding one; removing one, which brings back the fact it
 * replaced — in light, dark and at phone width without sideways scrolling. The
 * API is a deterministic fixture that keeps what it is sent, the way the server
 * would. Run with `npm run test:account-facts`.
 */
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium, type Page } from "playwright-core";
import type { AccountFact } from "../client/lib/api";
import { startBrowserFixture } from "./browserFixture";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const output = path.resolve(root, "../output/playwright");
const BASE = "/api/companies/company/revenue/accounts/account/facts";

function fact(changes: Partial<AccountFact> = {}): AccountFact {
  return {
    id: "fact-signed",
    customerId: "account",
    subject: "Master services agreement",
    fact: "Fully signed by both sides.",
    asOf: "2026-11-19T12:00:00.000Z",
    source: { kind: "email", id: "thread-1", label: "Email: Completed: Acme MSA" },
    recordedBy: { kind: "employee", id: "jamie", name: "Jamie Mallers" },
    recordedAt: "2026-11-19T15:00:00.000Z",
    supersededAt: null,
    supersededById: null,
    ...changes,
  };
}

/** The sheet a server would keep: current facts, and the ones they replaced. */
function sheet() {
  return [
    fact(),
    fact({
      id: "fact-sent",
      fact: "Sent for signature; waiting on the buyer.",
      asOf: "2026-11-12T12:00:00.000Z",
      recordedAt: "2026-11-12T15:00:00.000Z",
      supersededAt: "2026-11-19T15:00:00.000Z",
      supersededById: "fact-signed",
    }),
    fact({
      id: "fact-renewal",
      subject: "Renewal date",
      fact: "Renews on 1 March; 60 days' notice to cancel.",
      asOf: "2026-10-01T12:00:00.000Z",
      source: { kind: "member", id: "olive", label: "Written by a teammate" },
      recordedBy: { kind: "member", id: "olive", name: "Olive Park" },
      recordedAt: "2026-10-01T15:00:00.000Z",
    }),
  ];
}

const browserErrors: string[] = [];
const fixture = await startBrowserFixture("accountFactsHarness.tsx", 0);
const browser = await chromium
  .launch({ channel: process.env.GENOSYN_TEST_BROWSER ?? "chrome", headless: true })
  .catch(async (error) => {
    await fixture.close();
    throw error;
  });

async function open(options: { scheme?: "light" | "dark"; width?: number } = {}) {
  const facts = sheet();
  const writes: Array<{ method: string; path: string; body: unknown }> = [];
  const context = await browser.newContext({
    viewport: { width: options.width ?? 1280, height: 900 },
    colorScheme: options.scheme ?? "light",
  });
  const page = await context.newPage();
  page.setDefaultTimeout(20_000);
  page.on("pageerror", (error) => browserErrors.push(error.message));
  page.on("close", () => void context.close());
  await page.route("**/api/**", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const method = request.method();
    if (url.pathname === BASE && method === "GET") {
      const history = url.searchParams.get("history") === "1";
      return route.fulfill({
        json: { facts: facts.filter((row) => history || !row.supersededAt) },
      });
    }
    if (url.pathname === BASE && method === "POST") {
      const body = request.postDataJSON() as { subject: string; fact: string; asOf: string };
      writes.push({ method, path: url.pathname, body });
      const added = fact({
        id: `fact-${facts.length + 1}`,
        subject: body.subject,
        fact: body.fact,
        asOf: `${body.asOf}T12:00:00.000Z`,
        source: { kind: "member", id: "viewer", label: "Written by a teammate" },
        recordedBy: { kind: "member", id: "viewer", name: "Morgan Lee" },
        recordedAt: new Date().toISOString(),
      });
      facts.unshift(added);
      return route.fulfill({ status: 201, json: { fact: added } });
    }
    const removed = url.pathname.startsWith(`${BASE}/`) && method === "DELETE";
    if (removed) {
      const id = url.pathname.slice(BASE.length + 1);
      writes.push({ method, path: url.pathname, body: null });
      const index = facts.findIndex((row) => row.id === id);
      if (index < 0) return route.fulfill({ status: 404, json: { error: "Fact not found" } });
      // Removing the current fact gives its subject back to the one it replaced.
      for (const older of facts.filter((row) => row.supersededById === id)) {
        older.supersededAt = null;
        older.supersededById = null;
      }
      facts.splice(index, 1);
      return route.fulfill({ json: { ok: true } });
    }
    return route.fulfill({ status: 404, json: { error: `Unexpected ${method} ${url.pathname}` } });
  });
  await page.goto(fixture.origin);
  const panel = page.locator("[data-account-facts]");
  await panel.waitFor();
  return { page, panel, writes };
}

async function noSidewaysScroll(page: Page, label: string) {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  assert.ok(overflow <= 0, `${label} scrolls sideways by ${overflow}px`);
}

async function shot(page: Page, name: string) {
  await page.screenshot({ path: path.join(output, `account-facts-${name}.png`), fullPage: true });
}

let passed = 0;
const failures: string[] = [];
async function check(name: string, run: () => Promise<void>) {
  try {
    await run();
    passed += 1;
    console.log(`  ✓ ${name}`);
  } catch (error) {
    failures.push(name);
    console.error(`  ✗ ${name}`);
    console.error(error);
  }
}

await fs.mkdir(output, { recursive: true });

try {
  console.log("Account facts");

  await check("the sheet shows each current fact with its date, source and author", async () => {
    const { page, panel } = await open();
    const rows = panel.locator("[data-account-fact]");
    await rows.first().waitFor();
    assert.equal(await rows.count(), 2, "only current facts until History is open");
    assert.equal(
      await rows.nth(0).innerText(),
      "Master services agreement — Fully signed by both sides.\n\nAs of 2026-11-19 · Email: Completed: Acme MSA · Jamie Mallers",
    );
    await panel.getByText("As of 2026-10-01 · Written by a teammate · Olive Park").waitFor();
    await shot(page, "desktop");
    await page.close();
  });

  await check("History shows what a newer fact replaced, dimmed and dated", async () => {
    const { page, panel } = await open();
    await panel.getByRole("button", { name: "History" }).click();
    await panel.getByText(/Sent for signature; waiting on the buyer\./).waitFor();
    const replaced = panel.locator("[data-account-fact]").filter({ hasText: "replaced 2026-11-19" });
    assert.equal(await replaced.count(), 1);
    assert.match((await replaced.getAttribute("class")) ?? "", /opacity-60/);
    await panel.getByRole("button", { name: "Hide history" }).waitFor();
    await page.close();
  });

  await check("adding a fact posts its subject, words and date, and shows it", async () => {
    const { page, panel, writes } = await open();
    await panel.getByRole("button", { name: "Add" }).click();
    const dialog = page.getByRole("dialog", { name: "Add an account fact" });
    await dialog.getByLabel("Subject").fill("Security review");
    await dialog.getByLabel("Fact").fill("Their security team approved us on 20 November.");
    await dialog.getByLabel("As of").fill("2026-11-20");
    await dialog.getByRole("button", { name: "Add fact" }).click();
    await dialog.waitFor({ state: "hidden" });
    await panel.getByText("Their security team approved us on 20 November.", { exact: false }).waitFor();
    assert.deepEqual(writes, [
      {
        method: "POST",
        path: BASE,
        body: {
          subject: "Security review",
          fact: "Their security team approved us on 20 November.",
          asOf: "2026-11-20",
        },
      },
    ]);
    await page.close();
  });

  await check("removing the current fact brings back the one it replaced", async () => {
    const { page, panel, writes } = await open();
    await panel
      .getByRole("button", { name: "Remove the fact on Master services agreement" })
      .click();
    await panel.getByText(/Sent for signature; waiting on the buyer\./).waitFor();
    assert.equal(await panel.getByText("Fully signed by both sides.", { exact: false }).count(), 0);
    assert.deepEqual(
      writes.map((write) => `${write.method} ${write.path}`),
      [`DELETE ${BASE}/fact-signed`],
    );
    await page.close();
  });

  await check("dark mode and phone width: the panel fits, nothing scrolls sideways", async () => {
    for (const variant of [
      { scheme: "dark" as const, width: 1280, name: "dark" },
      { scheme: "light" as const, width: 375, name: "phone" },
    ]) {
      const { page, panel } = await open(variant);
      await panel.locator("[data-account-fact]").first().waitFor();
      await panel.getByRole("button", { name: "History" }).click();
      await panel.getByText(/replaced 2026-11-19/).waitFor();
      await noSidewaysScroll(page, variant.name);
      await shot(page, variant.name);
      await page.close();
    }
  });

  assert.deepEqual(browserErrors, [], `browser errors: ${browserErrors.join("\n")}`);
} finally {
  await browser.close();
  await fixture.close();
}

console.log(`\n${passed} passed, ${failures.length} failed`);
if (failures.length) {
  console.error(`Failed: ${failures.join("; ")}`);
  process.exit(1);
}
