import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { fieldsMatchWords, searchWords } from "./listSearch";

describe("searchWords", () => {
  test("a blank box has no words", () => {
    assert.deepEqual(searchWords(""), []);
    assert.deepEqual(searchWords("   \n\t "), []);
  });

  test("folds case and accents, splits on whitespace, and drops repeats", () => {
    assert.deepEqual(searchWords("  Société   GÉNÉRALE société "), ["societe", "generale"]);
  });
});

describe("fieldsMatchWords", () => {
  const vendor = ["Amazon Web Services", "billing@aws.example", "US-123456789"];

  test("with no words, every row matches", () => {
    assert.equal(fieldsMatchWords(vendor, []), true);
    assert.equal(fieldsMatchWords([], []), true);
  });

  test("needs every word, in any order, each from any field", () => {
    assert.equal(fieldsMatchWords(vendor, searchWords("web amazon")), true);
    assert.equal(fieldsMatchWords(vendor, searchWords("amazon billing@aws")), true);
    assert.equal(fieldsMatchWords(vendor, searchWords("123456")), true);
    assert.equal(fieldsMatchWords(vendor, searchWords("amazon google")), false);
  });

  test("ignores case and accents in the fields too", () => {
    assert.equal(fieldsMatchWords(["Café Müller"], searchWords("cafe muller")), true);
  });

  test("a word never runs from one field into the next", () => {
    // "services" ends the name and "billing" starts the email.
    assert.equal(fieldsMatchWords(vendor, searchWords("servicesbilling")), false);
  });

  test("skips fields that are empty or missing", () => {
    assert.equal(fieldsMatchWords(["6100", "Rent", null, undefined, ""], searchWords("rent 61")), true);
    assert.equal(fieldsMatchWords([null, undefined], searchWords("rent")), false);
  });
});
