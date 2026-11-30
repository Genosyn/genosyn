import { foldSearchText } from "./searchText";
import { searchWords } from "./listSearch";

/**
 * The search box on Finance's document lists: Invoices, Estimates, Bills,
 * Credit notes, Vendor credits and Recurring invoices.
 *
 * Each list arrives whole, so the box narrows the rows the page already holds
 * rather than asking the server again. A document matches when every word
 * typed appears, in any order, in what names it: its number, its customer's or
 * vendor's name or email, a bill's reference from its vendor, a schedule's
 * name, and — for an invoice a recurring invoice created — that schedule's
 * name. Case and accents don't matter, so "societe" finds "Société Générale".
 *
 * Numbers are prefixed and zero-padded (`ACME-CORP-INV-0012`), but people type
 * the number they have in mind: "INV-12", "inv12", "#12". So a word that isn't
 * in a number as typed is tried again with its punctuation and leading zeros
 * taken out, its digits read as a whole number: "INV-12" and "#12" find
 * INV-0012, not INV-0120 or INV-0112. A word typed with leading zeros ("0012",
 * "inv0010") means them, and only loses its punctuation, so the exact number
 * never also finds INV-0100. Digits typed alone still find every number they
 * appear in, as typed. A bill's reference from its vendor is a number too.
 *
 * Notes, footers and line items are left out. Notes are mostly the same
 * payment terms on every document, so a word from them would match nearly all
 * of them, and the list rows don't carry line items at all.
 */

/** The customer or vendor a document is for, as its list row names them. */
type Party = { name: string; email?: string | null };

/**
 * What the search reads off a row. The lists' rows carry it as they are, so a
 * rename on any of them breaks at the page that passes them in.
 */
export type SearchableFinanceDocument = {
  /** Empty on a draft, which has no number until it is issued; a schedule has none. */
  number?: string;
  /** A recurring invoice schedule's own name. */
  name?: string;
  /** A bill's number on what its vendor sent. */
  vendorRef?: string;
  customer?: Party | null;
  vendor?: Party | null;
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
  const words = searchWords(text);
  if (words.length === 0) return null;
  return {
    key: words.join(" "),
    terms: words.map((folded) => {
      const padded = PADDED.test(folded);
      return { folded, padded, loose: padded ? squash(folded) : bare(folded) };
    }),
  };
}

/** A number in each form a word is compared against. */
type NumberForms = { folded: string; squashed: string; bare: string };

type Haystack = {
  /** The names, folded, one per line, so no word can match across two of them. */
  names: string;
  numbers: NumberForms[];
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
  const haystack: Haystack = {
    names: [
      doc.name,
      doc.customer?.name,
      doc.customer?.email,
      doc.vendor?.name,
      doc.vendor?.email,
      doc.recurringInvoice?.name,
    ]
      .filter((name): name is string => !!name)
      .map(foldSearchText)
      .join("\n"),
    numbers: [doc.number, doc.vendorRef]
      .filter((number): number is string => !!number)
      .map((number) => {
        const folded = foldSearchText(number);
        return { folded, squashed: squash(folded), bare: bare(folded) };
      }),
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

function numberHas(number: NumberForms, term: Term): boolean {
  if (number.folded.includes(term.folded)) return true;
  return term.padded
    ? number.squashed.includes(term.loose)
    : hasWholeNumber(number.bare, term.loose);
}

/** Does a document answer to the query? Every document does when there is none. */
export function matchesFinanceDocument(
  doc: SearchableFinanceDocument,
  query: FinanceDocumentQuery | null,
): boolean {
  if (!query) return true;
  const haystack = haystackOf(doc);
  return query.terms.every(
    (term) =>
      haystack.names.includes(term.folded) ||
      haystack.numbers.some((number) => numberHas(number, term)),
  );
}
