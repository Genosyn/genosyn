import React from "react";
import { useSearchParams } from "react-router-dom";
import { Search, X } from "lucide-react";
import {
  financeDocumentQuery,
  type FinanceDocumentQuery,
} from "../../lib/financeDocumentSearch";
import { plural } from "../../lib/financeStats";
import { Button } from "../ui/Button";
import { EmptyState } from "../ui/EmptyState";
import { Input } from "../ui/Input";

/**
 * The search box Finance → Invoices and Finance → Estimates share;
 * `lib/financeDocumentSearch.ts` decides what matches.
 *
 * It narrows whichever tab or figure is on screen, and every tab counts what
 * matches, so a match filed under Void or Archived shows in that tab's count.
 * The address keeps it as `?q=`, beside a figure's `?show=`, so a reload, a
 * link, or the way back from a document brings the search with it.
 */

type Noun = { one: string; many: string };

export type DocumentSearch = {
  /** What is in the box, as typed. */
  text: string;
  setText: (text: string) => void;
  /** Null while the box is blank. */
  query: FinanceDocumentQuery | null;
  /** Empty the box and put the cursor back in it. */
  clear: () => void;
  inputRef: React.RefObject<HTMLInputElement>;
};

export function useDocumentSearch(): DocumentSearch {
  const [searchParams, setSearchParams] = useSearchParams();
  const inAddress = searchParams.get("q") ?? "";
  const [text, setTextState] = React.useState(inAddress);
  const inputRef = React.useRef<HTMLInputElement>(null);
  // What the box last put in the address, so that write coming back isn't
  // taken for Back or a link bringing a different search.
  const written = React.useRef(inAddress);

  React.useEffect(() => {
    if (inAddress === written.current) return;
    written.current = inAddress;
    setTextState(inAddress);
  }, [inAddress]);

  const setText = React.useCallback(
    (next: string) => {
      setTextState(next);
      const kept = next.trim() ? next : "";
      if (kept === written.current) return;
      written.current = kept;
      setSearchParams(
        (current) => {
          const params = new URLSearchParams(current);
          if (kept) params.set("q", kept);
          else params.delete("q");
          return params;
        },
        { replace: true },
      );
    },
    [setSearchParams],
  );

  const clear = React.useCallback(() => {
    setText("");
    inputRef.current?.focus();
  }, [setText]);

  const query = React.useMemo(() => financeDocumentQuery(text), [text]);
  return { text, setText, query, clear, inputRef };
}

/** The box above a list's status tabs, with how many documents match across all of them. */
export function DocumentSearchBar({
  search,
  noun,
  matches,
}: {
  search: DocumentSearch;
  /** `{ one: "invoice", many: "invoices" }`. */
  noun: Noun;
  /** How many documents match, across every tab, while there is a query. */
  matches: number;
}) {
  const { text, setText, query, clear, inputRef } = search;
  return (
    <div className="mb-3 flex flex-wrap items-center gap-x-3 gap-y-1.5">
      <div role="search" className="relative w-full sm:w-80">
        <Search
          size={15}
          aria-hidden="true"
          className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-slate-400 dark:text-slate-500"
        />
        <Input
          ref={inputRef}
          type="search"
          value={text}
          onChange={(event) => setText(event.target.value)}
          onKeyDown={(event) => {
            // The first Escape empties the box; with nothing in it, Escape is
            // left to whatever else listens for it.
            if (event.key !== "Escape" || !text) return;
            event.preventDefault();
            event.stopPropagation();
            setText("");
          }}
          maxLength={200}
          aria-label={`Search ${noun.many}`}
          placeholder="Search by number or customer"
          // The clear button below stands in for the browser's own, which
          // not every browser draws.
          className="pl-9 pr-9 [&::-webkit-search-cancel-button]:appearance-none"
        />
        {text && (
          <button
            type="button"
            onClick={clear}
            aria-label="Clear search"
            className="touch-target absolute right-2 top-1/2 -translate-y-1/2 rounded p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus dark:text-slate-500 dark:hover:bg-slate-800 dark:hover:text-slate-200"
          >
            <X size={14} />
          </button>
        )}
      </div>
      {/* Heard as it changes. On a phone, where it would wrap under the box
          and push the list down, the tabs' own counts are left to say it. */}
      <div role="status" className="text-xs tabular-nums text-slate-500 max-sm:sr-only dark:text-slate-400">
        {query ? matchLine(matches, noun) : ""}
      </div>
    </div>
  );
}

function matchLine(count: number, noun: Noun): string {
  if (count === 0) return `No ${noun.many} match`;
  return `${plural(count, noun.one, noun.many)} ${count === 1 ? "matches" : "match"}`;
}

/**
 * In the list's place when nothing on screen matches. `elsewhere` is how many
 * documents outside this tab or figure do, which the tabs' counts show.
 */
export function NoDocumentMatches({
  search,
  noun,
  elsewhere,
}: {
  search: DocumentSearch;
  noun: Noun;
  elsewhere: number;
}) {
  const typed = search.text.trim();
  return (
    <EmptyState
      icon={<Search />}
      className="[overflow-wrap:anywhere]"
      title={
        elsewhere > 0
          ? `No ${noun.many} in this view match “${typed}”`
          : `No ${noun.many} match “${typed}”`
      }
      description={
        elsewhere > 0
          ? `${plural(elsewhere, `other ${noun.one}`, `other ${noun.many}`)} ${
              elsewhere === 1 ? "matches" : "match"
            } — the counts on the tabs show where.`
          : `Search finds ${noun.many} by number, or by the customer’s name or email.`
      }
      action={
        <Button variant="secondary" onClick={search.clear}>
          <X size={14} /> Clear search
        </Button>
      }
    />
  );
}
