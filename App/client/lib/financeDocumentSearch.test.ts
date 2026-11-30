import assert from "node:assert/strict";
import { describe, test } from "node:test";

import {
  financeDocumentQuery,
  matchesFinanceDocument,
  type SearchableFinanceDocument,
} from "./financeDocumentSearch";

function doc(overrides: Partial<SearchableFinanceDocument> = {}): SearchableFinanceDocument {
  return {
    number: "ACME-CORP-INV-0012",
    customer: { name: "Acme Corp", email: "ap@acme.example" },
    recurringInvoice: null,
    ...overrides,
  };
}

function matches(text: string, document: SearchableFinanceDocument = doc()): boolean {
  return matchesFinanceDocument(document, financeDocumentQuery(text));
}

/** The numbers, of those given, that a query finds. */
function found(text: string, numbers: string[]): string[] {
  return numbers.filter((number) => matches(text, doc({ number })));
}

describe("financeDocumentQuery", () => {
  test("a blank box is no query, and no query keeps every document", () => {
    assert.equal(financeDocumentQuery(""), null);
    assert.equal(financeDocumentQuery("   \t "), null);
    assert.equal(matchesFinanceDocument(doc(), null), true);
  });

  test("queries that find the same documents share a key", () => {
    assert.equal(financeDocumentQuery("  Acme   CORP ")?.key, "acme corp");
    assert.equal(financeDocumentQuery("acme acme corp")?.key, "acme corp");
    assert.notEqual(financeDocumentQuery("acme")?.key, financeDocumentQuery("acme corp")?.key);
  });
});

describe("matchesFinanceDocument", () => {
  test("finds a document by its customer's name, in any case and without accents", () => {
    assert.equal(matches("acme"), true);
    assert.equal(matches("ACME CORP"), true);
    assert.equal(matches("globex"), false);
    const french = doc({ customer: { name: "Société Générale", email: "" } });
    assert.equal(matches("societe generale", french), true);
    assert.equal(matches("Générale", french), true);
  });

  test("needs every word, in any order, each from any field", () => {
    assert.equal(matches("corp acme"), true);
    assert.equal(matches("acme 0012"), true, "a customer word and a number word");
    assert.equal(matches("acme globex"), false);
  });

  test("finds a document by its customer's email", () => {
    assert.equal(matches("ap@acme.example"), true);
    assert.equal(matches("acme.example"), true);
  });

  test("finds an invoice by the recurring invoice that created it", () => {
    const retainer = doc({ recurringInvoice: { name: "Monthly retainer" } });
    assert.equal(matches("retainer", retainer), true);
    assert.equal(matches("retainer"), false);
  });

  test("a word can't run from one name into the next", () => {
    // "corp" ends the name and "ap" starts the email.
    assert.equal(matches("corpap"), false);
    assert.equal(matches("corp ap"), true);
  });

  test("finds a number however it is typed", () => {
    for (const text of [
      "ACME-CORP-INV-0012",
      "acme-corp-inv-0012",
      "INV-0012",
      "inv0012",
      "0012",
      "12",
      "INV-12",
      "inv12",
      "inv 12",
      "#12",
      "#0012",
    ]) {
      assert.equal(matches(text), true, `"${text}" finds ACME-CORP-INV-0012`);
    }
    assert.equal(matches("INV-0013"), false);
    assert.equal(matches("INV-13"), false);
  });

  test("a number typed without its padding names that number", () => {
    const numbers = [
      "ACME-CORP-INV-0012",
      "ACME-CORP-INV-0120",
      "ACME-CORP-INV-0112",
      "ACME-CORP-INV-0001",
      "ACME-CORP-INV-1200",
    ];
    assert.deepEqual(found("inv12", numbers), ["ACME-CORP-INV-0012"]);
    assert.deepEqual(found("#12", numbers), ["ACME-CORP-INV-0012"]);
    // INV-1200 has "INV-12" in it as typed, and what is typed always counts.
    assert.deepEqual(found("INV-12", numbers), ["ACME-CORP-INV-0012", "ACME-CORP-INV-1200"]);
    assert.deepEqual(found("INV-1", numbers), ["ACME-CORP-INV-0001", "ACME-CORP-INV-1200"]);
    // Digits alone find every number they appear in.
    assert.deepEqual(found("12", numbers), [
      "ACME-CORP-INV-0012",
      "ACME-CORP-INV-0120",
      "ACME-CORP-INV-0112",
      "ACME-CORP-INV-1200",
    ]);
  });

  test("a number typed with its padding means those zeros", () => {
    const numbers = ["ACME-CORP-INV-0010", "ACME-CORP-INV-0100", "ACME-CORP-INV-0101"];
    assert.deepEqual(found("INV-0010", numbers), ["ACME-CORP-INV-0010"]);
    assert.deepEqual(found("inv0010", numbers), ["ACME-CORP-INV-0010"]);
    // Typing it out narrows one digit at a time.
    assert.deepEqual(found("INV-01", numbers), ["ACME-CORP-INV-0100", "ACME-CORP-INV-0101"]);
    assert.deepEqual(found("INV-00", numbers), ["ACME-CORP-INV-0010"]);
  });

  test("an estimate's number works the same way", () => {
    const estimate: SearchableFinanceDocument = {
      number: "GLOBEX-EST-0003",
      customer: { name: "Globex", email: "billing@globex.example" },
    };
    assert.equal(matches("EST-3", estimate), true);
    assert.equal(matches("globex est 0003", estimate), true);
    assert.equal(matches("INV-3", estimate), false);
  });

  test("a word of punctuation alone matches only where it is written", () => {
    assert.equal(matches("-"), true, "the number has dashes in it");
    assert.equal(matches("#"), false);
    assert.equal(matches("--"), false);
  });

  test("a draft has no number to match, only its customer", () => {
    const draft = doc({ number: "" });
    assert.equal(matches("acme", draft), true);
    assert.equal(matches("0012", draft), false);
    assert.equal(matches("inv", draft), false);
  });

  test("a document with no customer is still found by its number", () => {
    const orphan = doc({ customer: null });
    assert.equal(matches("INV-12", orphan), true);
    // The number carries the customer's slug it was issued to.
    assert.equal(matches("acme corp", orphan), true);
    assert.equal(matches("ap@acme.example", orphan), false);
  });

  test("finds a bill by its vendor, or by the vendor's own number for it", () => {
    const bill: SearchableFinanceDocument = {
      number: "AWS-BILL-0007",
      vendorRef: "INV-2026-000451",
      vendor: { name: "Amazon Web Services" },
    };
    assert.equal(matches("amazon", bill), true);
    assert.equal(matches("web services", bill), true);
    // The vendor's reference is a number like ours: padded, or not.
    assert.equal(matches("INV-2026-000451", bill), true);
    assert.equal(matches("000451", bill), true);
    assert.equal(matches("451", bill), true);
    assert.equal(matches("inv-2026-451", bill), true);
    assert.equal(matches("BILL-7", bill), true);
    assert.equal(matches("google", bill), false);
  });

  test("finds a credit by the vendor's email", () => {
    const credit: SearchableFinanceDocument = {
      number: "AWS-VC-0001",
      vendor: { name: "Amazon Web Services", email: "billing@aws.example" },
    };
    assert.equal(matches("billing@aws", credit), true);
    assert.equal(matches("VC-1", credit), true);
  });

  test("finds a recurring invoice schedule by its name or customer", () => {
    const schedule: SearchableFinanceDocument = {
      name: "Monthly retainer",
      customer: { name: "Acme Corp", email: "ap@acme.example" },
    };
    assert.equal(matches("retainer", schedule), true);
    assert.equal(matches("acme monthly", schedule), true);
    // A schedule has no number to match.
    assert.equal(matches("12", schedule), false);
  });

  test("a replaced row is read afresh", () => {
    const before = doc();
    assert.equal(matches("example", before), true);
    const renamed = { ...before, customer: { name: "Initech", email: "" } };
    assert.equal(matches("example", renamed), false);
    assert.equal(matches("initech", renamed), true);
  });
});
