import React from "react";
import { Link, useOutletContext } from "react-router-dom";
import { Plus } from "lucide-react";
import {
  api,
  BillListItem,
  BillStatus,
  displayBillStatus,
  formatMoney,
} from "../lib/api";
import { financeDocumentQuery, matchesFinanceDocument } from "../lib/financeDocumentSearch";
import { canWriteFinance } from "../lib/subpages";
import { Breadcrumbs } from "../components/AppShell";
import { useLiveRefetch } from "../components/CompanySocket";
import { FilterTab } from "../components/finance/ArchiveControls";
import { Button } from "../components/ui/Button";
import { ListSearchBar, NoListMatches, useListSearch } from "../components/ui/ListSearch";
import { Spinner } from "../components/ui/Spinner";
import { FinanceOutletCtx } from "./FinanceLayout";

type StatusFilter = "all" | BillStatus | "overdue";

const FILTERS: { key: StatusFilter; label: string }[] = [
  { key: "all", label: "All" },
  { key: "draft", label: "Drafts" },
  { key: "sent", label: "Awaiting payment" },
  { key: "overdue", label: "Overdue" },
  { key: "paid", label: "Paid" },
  { key: "void", label: "Void" },
];

const STATUS_BADGE: Record<StatusFilter, string> = {
  all: "",
  draft: "bg-slate-100 text-slate-700 dark:bg-slate-700/40 dark:text-slate-200",
  sent: "bg-sky-100 text-sky-700 dark:bg-sky-500/15 dark:text-sky-300",
  overdue: "bg-amber-100 text-amber-700 dark:bg-amber-500/15 dark:text-amber-300",
  paid: "bg-emerald-100 text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-300",
  void: "bg-red-100 text-red-700 dark:bg-red-500/15 dark:text-red-300",
};

const NOUN = { one: "bill", many: "bills" };

/**
 * Bills list. Phase G of the Finance milestone (M19). Mirrors the
 * Invoices list — same status-tab filter, same row layout flipped to
 * "we owe them" framing. A read-only Member gets the list without New bill.
 *
 * The search box above the tabs (`ListSearch`) finds bills by our number, the
 * vendor's ref (their own number for it), or the vendor's name. It narrows the
 * tab on screen, every tab counts what matches, and the address keeps it as
 * `?q=`.
 */
export default function FinanceBills() {
  const { company } = useOutletContext<FinanceOutletCtx>();
  const canWrite = canWriteFinance(company);
  const search = useListSearch();
  const query = React.useMemo(() => financeDocumentQuery(search.text), [search.text]);
  const [bills, setBills] = React.useState<BillListItem[] | null>(null);
  const [loadError, setLoadError] = React.useState(false);
  const [filter, setFilter] = React.useState<StatusFilter>("all");
  const [retrying, setRetrying] = React.useState(false);

  const reload = React.useCallback(() => {
    return api
      .get<BillListItem[]>(`/api/companies/${company.id}/bills`)
      .then((b) => {
        setBills(b);
        setLoadError(false);
      })
      .catch(() => {
        setBills([]);
        setLoadError(true);
      });
  }, [company.id]);

  React.useEffect(() => {
    reload();
  }, [reload]);

  useLiveRefetch("bill", reload);
  // A renamed vendor renames the rows that name them.
  useLiveRefetch("vendor", reload);

  async function retry() {
    setRetrying(true);
    try {
      await reload();
    } finally {
      setRetrying(false);
    }
  }

  // Every bill the search keeps: what the tabs count, and what the tab narrows.
  const matching = React.useMemo(
    () => (bills && query ? bills.filter((b) => matchesFinanceDocument(b, query)) : bills),
    [bills, query],
  );

  const filtered = React.useMemo(() => {
    if (!matching) return null;
    if (filter === "all") return matching;
    return matching.filter((b) => displayBillStatus(b) === filter);
  }, [matching, filter]);

  const counts = React.useMemo(() => {
    const c: Record<StatusFilter, number> = {
      all: 0,
      draft: 0,
      sent: 0,
      overdue: 0,
      paid: 0,
      void: 0,
    };
    for (const b of matching ?? []) {
      c.all += 1;
      c[displayBillStatus(b)] += 1;
    }
    return c;
  }, [matching]);

  return (
    <div className="page-shell p-4 sm:p-8">
      <div className="mb-6">
        <Breadcrumbs
          items={[
            { label: "Finance", to: `/c/${company.slug}/finance` },
            { label: "Bills" },
          ]}
        />
      </div>
      <div className="mb-4 flex items-center justify-between">
        <h1 className="text-xl font-semibold tracking-tight text-slate-900 sm:text-2xl dark:text-slate-100">
          Bills
        </h1>
        {canWrite && (
          <Link to={`/c/${company.slug}/finance/bills/new`}>
            <Button>
              <Plus size={14} /> New bill
            </Button>
          </Link>
        )}
      </div>

      {bills && !loadError && (
        <ListSearchBar
          search={search}
          noun={NOUN}
          placeholder="Search by number or vendor"
          matches={matching?.length ?? 0}
        />
      )}

      <div className="mb-3 flex flex-wrap items-center gap-1 rounded-lg border border-slate-200 bg-white p-1 dark:border-slate-700 dark:bg-slate-900">
        {FILTERS.map((f) => (
          <FilterTab
            key={f.key}
            active={filter === f.key}
            label={f.label}
            count={bills ? counts[f.key] : null}
            onClick={() => setFilter(f.key)}
          />
        ))}
      </div>

      {loadError ? (
        <div className="rounded-xl border border-dashed border-slate-200 bg-white p-12 text-center dark:border-slate-700 dark:bg-slate-900">
          <h3 className="text-base font-semibold text-slate-900 dark:text-slate-100">
            Couldn&apos;t load bills
          </h3>
          <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
            Something went wrong fetching this list.
          </p>
          <Button variant="secondary" className="mt-4" loading={retrying} onClick={retry}>
            Try again
          </Button>
        </div>
      ) : filtered === null ? (
        <div className="flex justify-center p-16">
          <Spinner size={20} />
        </div>
      ) : filtered.length === 0 && query ? (
        <NoListMatches
          search={search}
          noun={NOUN}
          elsewhere={matching?.length ?? 0}
          hint="Search finds bills by number, by the vendor’s ref, or by the vendor’s name."
        />
      ) : filtered.length === 0 ? (
        <div className="rounded-xl border border-dashed border-slate-200 bg-white p-12 text-center dark:border-slate-700 dark:bg-slate-900">
          <h3 className="text-base font-semibold text-slate-900 dark:text-slate-100">
            No bills in this view
          </h3>
          {filter !== "all" ? (
            <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
              Try a different status filter.
            </p>
          ) : canWrite ? (
            <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
              Record a bill to start tracking what you owe.
            </p>
          ) : null}
        </div>
      ) : (
        // Scrolls sideways on a phone rather than cutting the amounts off.
        <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white shadow-sm dark:border-slate-700 dark:bg-slate-900">
          <table className="w-full text-sm">
            <thead className="border-b border-slate-200 bg-slate-50/80 text-xs text-slate-500 dark:border-slate-800 dark:bg-slate-800/40 dark:text-slate-400">
              <tr>
                <th className="px-4 py-2 text-left font-medium">Number</th>
                <th className="px-4 py-2 text-left font-medium">Vendor</th>
                <th className="px-4 py-2 text-left font-medium">Status</th>
                <th className="px-4 py-2 text-left font-medium">Issued</th>
                <th className="px-4 py-2 text-left font-medium">Due</th>
                <th className="px-4 py-2 text-right font-medium">Total</th>
                <th className="px-4 py-2 text-right font-medium">Balance</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
              {filtered.map((b) => {
                const ds = displayBillStatus(b);
                return (
                  <tr key={b.id} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                    <td className="whitespace-nowrap px-4 py-3 font-mono text-xs">
                      <Link
                        to={`/c/${company.slug}/finance/bills/${b.slug}`}
                        className="touch-target relative font-semibold text-indigo-600 hover:underline dark:text-indigo-400"
                      >
                        {b.number || "DRAFT"}
                      </Link>
                    </td>
                    <td className="px-4 py-3 text-slate-700 dark:text-slate-200">
                      {b.vendor?.name ?? "—"}
                      {b.vendorRef && (
                        <div className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
                          Their ref: {b.vendorRef}
                        </div>
                      )}
                    </td>
                    <td className="px-4 py-3">
                      <span
                        className={
                          "inline-block rounded-full px-2 py-0.5 text-xs font-medium first-letter:uppercase " +
                          STATUS_BADGE[ds]
                        }
                      >
                        {ds}
                      </span>
                    </td>
                    <td className="whitespace-nowrap px-4 py-3 text-slate-600 dark:text-slate-300">
                      {new Date(b.issueDate).toISOString().slice(0, 10)}
                    </td>
                    <td className="whitespace-nowrap px-4 py-3 text-slate-600 dark:text-slate-300">
                      {new Date(b.dueDate).toISOString().slice(0, 10)}
                    </td>
                    <td className="px-4 py-3 text-right tabular-nums text-slate-900 dark:text-slate-100">
                      {formatMoney(b.totalCents, b.currency)}
                    </td>
                    <td className="px-4 py-3 text-right tabular-nums">
                      <span
                        className={
                          b.balanceCents > 0
                            ? "text-amber-700 dark:text-amber-400"
                            : "text-slate-400 dark:text-slate-500"
                        }
                      >
                        {formatMoney(b.balanceCents, b.currency)}
                      </span>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
