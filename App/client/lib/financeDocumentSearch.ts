import { foldSearchText, queryTokens } from "./searchText";

/**
 * The search box on Finance → Invoices and Finance → Estimates.
 *
 * Both lists arrive whole, so the box narrows the rows the page already holds
 * rather than asking the server again. A document matches when every word
 * typed appears, in any order, in what names it: its number, its customer's
 * name or email, and — for an invoice a recurring invoice created — that
 * schedule's name. Case and accents don't matter, so "societe" finds
 * "Société Générale".
 *
 * Numbers are prefixed and zero-padded (`ACME-CORP-INV-0012`), but people type
 * the number they have in mind: "INV-12", "inv12", "#12". So a word that isn't
 * in the number as typed is tried again with its punctuation and leading zeros
 * taken out, its digits read as a whole number: "INV-12" and "#12" find
 * INV-0012, not INV-0120 or INV-0112. A word typed with leading zeros ("0012",
 * "inv0010") means them, and only loses its punctuation, so the exact number
 * never also finds INV-0100. Digits typed alone still find every number they
 * appear in, as typed.
 *
 * Notes, footers and line items are left out. Notes are mostly the same
 * payment terms on every document, so a word from them would match nearly all
 * of them, and the list rows don't carry line items at all.
 */

/**
 * What the search reads off a row. Invoices' and Estimates' list rows both
 * carry it, so a rename on either breaks at the page that passes them in.
 */
export type SearchableFinanceDocument = {
  /** Empty on a draft, which has no number until it is issued. */
  number: string;
  customer: { name: string; email?: string | null } | null;
  /** The recurring invoice schedule that created an invoice. */
  recurringInvoice?: { name: string } | null;
};

/** One word of a query, in each form a number is compared in. */
type Term = {
  folded: string;
  /** Typed with leading zeros, which it then means. */
  padded: boolean;
  /** Punctuation out, and leading zeros too unless they were typed. */
  loose: string;
};

/** A query prepared once per keystroke, rather than once per row. */
export type FinanceDocumentQuery = {
  /** The folded words, space-separated: equal for queries that match the same rows. */
  key: string;
  terms: Term[];
};

/** Punctuation and spaces out: "acme-corp-inv-0012" → "acmecorpinv0012". */
function squash(folded: string): string {
  return folded.replace(/[^\p{L}\p{N}]+/gu, "");
}

/** Leading zeros out as well: "acme-corp-inv-0012" → "acmecorpinv12". */
function bare(folded: string): string {
  return squash(folded.replace(/(^|\D)0+(?=\d)/g, "$1"));
}

/** A run of digits that starts with a zero: the person typed the padding. */
const PADDED = /(^|\D)0\d/;

/** The query's words, ready to compare; null when the box is blank. */
export function financeDocumentQuery(text: string): FinanceDocumentQuery | null {
  const words = [...new Set(queryTokens(foldSearchText(text)))];
  if (words.length === 0) return null;
  return {
    key: words.join(" "),
    terms: words.map((folded) => {
      const padded = PADDED.test(folded);
      return { folded, padded, loose: padded ? squash(folded) : bare(folded) };
    }),
  };
}

type Haystack = {
  /** The names, folded, one per line, so no word can match across two of them. */
  names: string;
  number: string;
  squashedNumber: string;
  bareNumber: string;
};

/**
 * Each row's folded text, kept for as long as the row object lives. The pages
 * replace a row rather than change it, so a cached one can't go stale, and a
 * list of thousands is folded once instead of on every keystroke.
 */
const haystacks = new WeakMap<SearchableFinanceDocument, Haystack>();

function haystackOf(doc: SearchableFinanceDocument): Haystack {
  const cached = haystacks.get(doc);
  if (cached) return cached;
  const number = foldSearchText(doc.number);
  const haystack: Haystack = {
    names: [doc.customer?.name, doc.customer?.email, doc.recurringInvoice?.name]
      .filter((name): name is string => !!name)
      .map(foldSearchText)
      .join("\n"),
    number,
    squashedNumber: squash(number),
    bareNumber: bare(number),
  };
  haystacks.set(doc, haystack);
  return haystack;
}

/**
 * Does `hay` contain `word`, its digits read as whole numbers? "inv12" is in
 * "acmecorpinv12" but not in "acmecorpinv120", and "12" is not in "inv112".
 */
function hasWholeNumber(hay: string, word: string): boolean {
  // `indexOf("")` finds a match at every position, forever.
  if (!word) return false;
  const digitFirst = /^\d/.test(word);
  const digitLast = /\d$/.test(word);
  for (let at = hay.indexOf(word); at !== -1; at = hay.indexOf(word, at + 1)) {
    if (digitFirst && /\d/.test(hay.charAt(at - 1))) continue;
    if (digitLast && /\d/.test(hay.charAt(at + word.length))) continue;
    return true;
  }
  return false;
}

function numberHas(haystack: Haystack, term: Term): boolean {
  if (!haystack.number) return false;
  if (haystack.number.includes(term.folded)) return true;
  return term.padded
    ? haystack.squashedNumber.includes(term.loose)
    : hasWholeNumber(haystack.bareNumber, term.loose);
}

/** Does a document answer to the query? Every document does when there is none. */
export function matchesFinanceDocument(
  doc: SearchableFinanceDocument,
  query: FinanceDocumentQuery | null,
): boolean {
  if (!query) return true;
  const haystack = haystackOf(doc);
  return query.terms.every(
    (term) => haystack.names.includes(term.folded) || numberHas(haystack, term),
  );
}
