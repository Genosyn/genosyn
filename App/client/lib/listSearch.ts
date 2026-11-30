import { foldSearchText, queryTokens } from "./searchText";

/**
 * Search over a list the page already holds in full — Finance's registers,
 * vendors and accounts, Contracts — as against a list the server searches a
 * page at a time (Customers, Tickets). `components/ui/ListSearch.tsx` is the
 * box; `financeDocumentSearch.ts` adds what numbered documents need.
 *
 * A row matches when every word typed appears in one of its fields, each word
 * in any field and in any order. Case and accents don't matter, and a word
 * never runs from one field into the next.
 */

/** The distinct words of a query, folded; none while the box is blank. */
export function searchWords(text: string): string[] {
  return [...new Set(queryTokens(foldSearchText(text)))];
}

/** Does every word appear in one of the fields? With no words, every row does. */
export function fieldsMatchWords(
  fields: ReadonlyArray<string | null | undefined>,
  words: readonly string[],
): boolean {
  if (words.length === 0) return true;
  const folded = fields.filter((field): field is string => !!field).map(foldSearchText);
  return words.every((word) => folded.some((field) => field.includes(word)));
}
