import React from "react";
import { Link, useOutletContext } from "react-router-dom";
import { api, CustomerCreditListItem, formatMoney } from "../lib/api";
import { financeDocumentQuery, matchesFinanceDocument } from "../lib/financeDocumentSearch";
import { Breadcrumbs } from "../components/AppShell";
import { useLiveRefetch } from "../components/CompanySocket";
import { ListSearchBar, NoListMatches, useListSearch } from "../components/ui/ListSearch";
import { Spinner } from "../components/ui/Spinner";
import { FinanceOutletCtx } from "./FinanceLayout";

const STATUS_BADGE: Record<string, string> = {
  draft: "bg-slate-100 text-slate-700 dark:bg-slate-700/40 dark:text-slate-200",
  issued: "bg-sky-100 text-sky-700 dark:bg-sky-500/15 dark:text-sky-300",
  void: "bg-red-100 text-red-700 dark:bg-red-500/15 dark:text-red-300",
};

const KIND_LABEL: Record<string, string> = {
  credit_memo: "Credit memo",
  deposit: "Deposit",
  overpayment: "Overpayment",
};

const NOUN = { one: "credit note", many: "credit notes" };

/**
 * Credit notes list. Phase H of the Finance milestone (M19). Credit memos are
 * raised from an invoice's detail page; this is the register of them all, each
 * row naming the customer it was issued to. The search box finds credit notes
 * by number or customer (`ListSearch`), and the address keeps it as `?q=`.
 */
export default function FinanceCreditNotes() {
  const { company } = useOutletContext<FinanceOutletCtx>();
  const search = useListSearch();
  const query = React.useMemo(() => financeDocumentQuery(search.text), [search.text]);
  const [credits, setCredits] = React.useState<CustomerCreditListItem[] | null>(null);

  const reload = React.useCallback(async () => {
    setCredits(
      await api.get<CustomerCreditListItem[]>(`/api/companies/${company.id}/credit-notes`),
    );
  }, [company.id]);

  React.useEffect(() => {
    reload().catch(() => setCredits([]));
  }, [reload]);
  useLiveRefetch("invoice", reload);
  // A renamed customer renames the rows that name them.
  useLiveRefetch("customer", reload);

  const matching = React.useMemo(
    () => (credits && query ? credits.filter((c) => matchesFinanceDocument(c, query)) : credits),
    [credits, query],
  );

  return (
    <div className="page-shell p-4 sm:p-8">
      <div className="mb-6">
        <Breadcrumbs
          items={[
            { label: "Finance", to: `/c/${company.slug}/finance` },
            { label: "Credit notes" },
          ]}
        />
      </div>
      <h1 className="mb-4 text-xl font-semibold tracking-tight text-slate-900 sm:text-2xl dark:text-slate-100">
        Credit notes
      </h1>
      {credits && (credits.length > 0 || query) && (
        <ListSearchBar
          search={search}
          noun={NOUN}
          placeholder="Search by number or customer"
          matches={matching?.length ?? 0}
        />
      )}
      {credits === null || matching === null ? (
        <div className="flex justify-center p-12">
          <Spinner />
        </div>
      ) : credits.length === 0 ? (
        <div className="rounded-xl border border-dashed border-slate-300 p-10 text-center text-sm text-slate-500 dark:border-slate-700 dark:text-slate-400">
          No credit notes yet. Raise one from an invoice&apos;s detail page with the{" "}
          <span className="font-medium">Credit note</span> action.
        </div>
      ) : matching.length === 0 ? (
        <NoListMatches
          search={search}
          noun={NOUN}
          hint="Search finds credit notes by number, or by the customer’s name or email."
        />
      ) : (
        <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white shadow-sm dark:border-slate-700 dark:bg-slate-900">
          <table className="w-full text-sm">
            <thead className="text-left border-b border-slate-200 bg-slate-50/80 text-xs text-slate-500 dark:border-slate-800 dark:bg-slate-800/40 dark:text-slate-400">
              <tr>
                <th className="px-4 py-2 font-medium">Number</th>
                <th className="px-4 py-2 font-medium">Customer</th>
                <th className="px-4 py-2 font-medium">Kind</th>
                <th className="px-4 py-2 text-right font-medium">Total</th>
                <th className="px-4 py-2 text-right font-medium">Open</th>
                <th className="px-4 py-2 font-medium">Status</th>
                <th className="px-4 py-2 font-medium">Date</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
              {matching.map((c) => (
                <tr key={c.id} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                  <td className="whitespace-nowrap px-4 py-2 font-mono text-xs">
                    <Link
                      to={`/c/${company.slug}/finance/credit-notes/${c.slug}`}
                      className="touch-target relative font-medium text-indigo-600 hover:underline dark:text-indigo-400"
                    >
                      {c.number || "(draft)"}
                    </Link>
                  </td>
                  <td className="px-4 py-2 text-slate-700 dark:text-slate-200">
                    {c.customer?.name ?? "—"}
                  </td>
                  <td className="px-4 py-2 text-slate-500 dark:text-slate-400">
                    {KIND_LABEL[c.kind] ?? c.kind}
                  </td>
                  <td className="px-4 py-2 text-right tabular-nums">
                    {formatMoney(c.totalCents, c.currency)}
                  </td>
                  <td className="px-4 py-2 text-right tabular-nums">
                    {formatMoney(c.openCents, c.currency)}
                  </td>
                  <td className="px-4 py-2">
                    <span
                      className={
                        "inline-block rounded-full px-2 py-0.5 text-xs font-medium first-letter:uppercase " +
                        (STATUS_BADGE[c.status] ?? STATUS_BADGE.draft)
                      }
                    >
                      {c.status}
                    </span>
                  </td>
                  <td className="whitespace-nowrap px-4 py-2 text-slate-500 dark:text-slate-400">
                    {new Date(c.issueDate).toISOString().slice(0, 10)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
