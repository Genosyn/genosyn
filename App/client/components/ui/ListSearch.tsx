import React from "react";
import { useSearchParams } from "react-router-dom";
import { Search, X } from "lucide-react";
import { searchWords } from "../../lib/listSearch";
import { Button } from "./Button";
import { EmptyState } from "./EmptyState";
import { Input } from "./Input";

/**
 * A search box over a list the page already holds in full: Finance's
 * documents, vendors and accounts, and Contracts. What matches is the page's
 * to decide (`lib/listSearch.ts`, or `lib/financeDocumentSearch.ts` for a
 * numbered document).
 *
 * It narrows whichever tab or view is on screen, and a page with tabs counts
 * what matches on each of them, so a match filed under another tab still
 * shows. The address keeps the search as `?q=`, beside anything else the page
 * keeps there, so a reload, a link, or the way back from a row brings it back.
 * A page that selects rows clears the selection when the search changes,
 * since a different search is a different set of rows.
 */

type Noun = { one: string; many: string };

export type ListSearch = {
  /** What is in the box, as typed. */
  text: string;
  setText: (text: string) => void;
  /** The folded words; none while the box is blank. */
  words: string[];
  /** The words, space-separated: the same for searches that keep the same rows. */
  key: string;
  /** Empty the box and put the cursor back in it. */
  clear: () => void;
  inputRef: React.RefObject<HTMLInputElement>;
};

export function useListSearch(): ListSearch {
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

  const words = React.useMemo(() => searchWords(text), [text]);
  return { text, setText, words, key: words.join(" "), clear, inputRef };
}

/** The box above a list, with how many rows match — across every tab, where it has tabs. */
export function ListSearchBar({
  search,
  noun,
  placeholder,
  matches,
}: {
  search: ListSearch;
  /** `{ one: "invoice", many: "invoices" }`: names the box and counts the matches. */
  noun: Noun;
  /** What the box searches, in a few words: "Search by number or customer". */
  placeholder: string;
  /** How many rows match while there is a search. */
  matches: number;
}) {
  const { text, setText, words, clear, inputRef } = search;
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
          placeholder={placeholder}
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
          and push the list down, the rows and any tab counts are left to say it. */}
      <div role="status" className="text-xs tabular-nums text-slate-500 max-sm:sr-only dark:text-slate-400">
        {words.length > 0 ? matchLine(matches, noun) : ""}
      </div>
    </div>
  );
}

/** "1 invoice", "3 invoices". */
function counted(count: number, noun: Noun): string {
  return `${count} ${count === 1 ? noun.one : noun.many}`;
}

function matchLine(count: number, noun: Noun): string {
  if (count === 0) return `No ${noun.many} match`;
  return `${counted(count, noun)} ${count === 1 ? "matches" : "match"}`;
}

/**
 * In the list's place when nothing on screen matches. `elsewhere` is how many
 * rows outside this tab or view do, which the tabs' counts show; `hint` says
 * what the box searches, for when nothing matches anywhere.
 */
export function NoListMatches({
  search,
  noun,
  elsewhere = 0,
  hint,
}: {
  search: ListSearch;
  noun: Noun;
  elsewhere?: number;
  /** "Search finds bills by number, or by the vendor’s name." */
  hint: string;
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
          ? `${counted(elsewhere, { one: `other ${noun.one}`, many: `other ${noun.many}` })} ${
              elsewhere === 1 ? "matches" : "match"
            } — the counts on the tabs show where.`
          : hint
      }
      action={
        <Button variant="secondary" onClick={search.clear}>
          <X size={14} /> Clear search
        </Button>
      }
    />
  );
}
