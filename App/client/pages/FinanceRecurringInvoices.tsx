import React from "react";
import { Link, useNavigate, useOutletContext } from "react-router-dom";
import { FileText, Plus, Repeat, Send } from "lucide-react";
import {
  api,
  financeSubsidiaries,
  Subsidiary,
  formatMoney,
  RecurringInvoiceBulkAction,
  RecurringInvoiceListItem,
  RecurringInvoiceStatus,
  RecurringRevenueMetrics,
} from "../lib/api";
import { errorMessage } from "../lib/errors";
import { financeDocumentQuery, matchesFinanceDocument } from "../lib/financeDocumentSearch";
import { newRecurringInvoicePath } from "../lib/recurringInvoiceForm";
import { describeCron } from "../lib/schedule";
import { canWriteFinance } from "../lib/subpages";
import { Breadcrumbs } from "../components/AppShell";
import { useLiveRefetch } from "../components/CompanySocket";
import { Button } from "../components/ui/Button";
import { Checkbox } from "../components/ui/Checkbox";
import { FormError } from "../components/ui/FormError";
import { ListSearchBar, NoListMatches, useListSearch } from "../components/ui/ListSearch";
import { Spinner } from "../components/ui/Spinner";
import { ArchiveBulkBar, ArchivedTabLabel, FilterTab } from "../components/finance/ArchiveControls";
import { RecurringRevenueSummary } from "../components/finance/RecurringRevenueSummary";
import { useArchiveSelection } from "../components/finance/useArchiveSelection";
import { recurringInvoiceArchiveBlocker } from "../../shared/invoiceArchive";
import { FinanceOutletCtx } from "./FinanceLayout";

/** Every status tab, plus the Archived view that holds what was filed away. */
type StatusFilter = "all" | RecurringInvoiceStatus | "archived";

const FILTERS: { key: Exclude<StatusFilter, "archived">; label: string }[] = [
  { key: "all", label: "All" },
  { key: "active", label: "Active" },
  { key: "paused", label: "Paused" },
  { key: "ended", label: "Ended" },
];

const STATUS_BADGE: Record<RecurringInvoiceStatus, string> = {
  active: "bg-emerald-100 text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-300",
  paused: "bg-amber-100 text-amber-700 dark:bg-amber-500/15 dark:text-amber-300",
  ended: "bg-slate-100 text-slate-600 dark:bg-slate-700/40 dark:text-slate-300",
};

function formatRelative(iso: string | null): string {
  if (!iso) return "—";
  const d = new Date(iso);
  return d.toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

/** Beside the disabled tick box of a schedule that still bills. */
const STILL_ACTIVE_HINT = "Still billing — pause or end the schedule to archive it";

const NOUN = { one: "schedule", many: "schedules" };

/**
 * Recurring invoices list. Each row is a scheduled template that
 * auto-generates a new `Invoice` on its cron tick. A read-only Member gets
 * the list without New schedule or the row checkboxes. Archived schedules
 * leave the status tabs for their own view; only a paused or ended one can be
 * archived, since an active one would go on billing from out of sight.
 *
 * While any schedule is active or paused, the list leads with their recurring
 * revenue: ARR and what bills next (`RecurringRevenueSummary`).
 *
 * The search box above the tabs (`ListSearch`) finds schedules by name or
 * customer. It narrows the tab on screen, every tab counts what matches, and
 * the address keeps it as `?q=`; the revenue figures stay the whole book's.
 */
export default function FinanceRecurringInvoices() {
  const { company } = useOutletContext<FinanceOutletCtx>();
  const canWrite = canWriteFinance(company);
  const navigate = useNavigate();
  const search = useListSearch();
  const query = React.useMemo(() => financeDocumentQuery(search.text), [search.text]);
  const [rows, setRows] = React.useState<RecurringInvoiceListItem[] | null>(null);
  const [subsidiaries, setSubsidiaries] = React.useState<Subsidiary[]>([]);
  const [loadError, setLoadError] = React.useState<string | null>(null);
  const [filter, setFilter] = React.useState<StatusFilter>("all");
  const [metrics, setMetrics] = React.useState<RecurringRevenueMetrics | null>(null);
  const [metricsFailed, setMetricsFailed] = React.useState(false);
  const [retryingMetrics, setRetryingMetrics] = React.useState(false);

  // The figures above the list stand apart from it: if they fail, the list
  // still loads, and they say so in their own place.
  const loadMetrics = React.useCallback(
    () =>
      api
        .get<RecurringRevenueMetrics>(`/api/companies/${company.id}/recurring-invoices/metrics`)
        .then((next) => {
          setMetrics(next);
          setMetricsFailed(false);
        })
        .catch(() => setMetricsFailed(true)),
    [company.id],
  );

  async function retryMetrics() {
    setRetryingMetrics(true);
    try {
      await loadMetrics();
    } finally {
      setRetryingMetrics(false);
    }
  }

  const reload = React.useCallback(() => {
    Promise.all([
      // Archived rows come too: they fill the Archived view and its count.
      api.get<RecurringInvoiceListItem[]>(
        `/api/companies/${company.id}/recurring-invoices?archived=true`,
      ),
      financeSubsidiaries.list(company.id),
      // Settles either way, so the figures land with the list rather than
      // pushing it down a moment later.
      loadMetrics(),
    ])
      .then(([list, issuers]) => {
        setRows(list);
        setSubsidiaries(issuers);
        setLoadError(null);
      })
      .catch((err: unknown) => {
        setLoadError(errorMessage(err, "Could not load the recurring invoices"));
        setRows([]);
      });
  }, [company.id, loadMetrics]);

  React.useEffect(() => {
    reload();
  }, [reload]);

  useLiveRefetch("recurringinvoice", reload);
  // A renamed customer or a new exchange rate changes the figures, not the list.
  useLiveRefetch(["customer", "currency"], loadMetrics);

  // Every schedule the search keeps, archived ones included: what the tabs
  // count, and what the tab on screen narrows.
  const matching = React.useMemo(
    () => (rows && query ? rows.filter((r) => matchesFinanceDocument(r, query)) : rows),
    [rows, query],
  );

  const filtered = React.useMemo(() => {
    if (!matching) return null;
    if (filter === "archived") return matching.filter((r) => r.archivedAt);
    const listed = matching.filter((r) => !r.archivedAt);
    if (filter === "all") return listed;
    return listed.filter((r) => r.status === filter);
  }, [matching, filter]);

  const counts = React.useMemo(() => {
    const c: Record<StatusFilter, number> = {
      all: 0,
      active: 0,
      paused: 0,
      ended: 0,
      archived: 0,
    };
    for (const r of matching ?? []) {
      if (r.archivedAt) {
        c.archived += 1;
        continue;
      }
      c.all += 1;
      c[r.status] += 1;
    }
    return c;
  }, [matching]);
  // With nothing billing or paused, the figures would be a row of zeros. They
  // are the whole book's, so a search doesn't take them away.
  const showRevenue = (rows ?? []).some(
    (r) => !r.archivedAt && (r.status === "active" || r.status === "paused"),
  );

  const shown = React.useMemo(() => filtered ?? [], [filtered]);
  const selection = useArchiveSelection({
    rows: shown,
    canSelect: (r) => filter === "archived" || !recurringInvoiceArchiveBlocker(r),
    // A different search is a different set of rows, as a different tab is.
    view: `${filter}|${search.key}`,
    bulkUrl: `/api/companies/${company.id}/recurring-invoices/bulk`,
    noun: NOUN,
    onChanged: (ids, action) => {
      const archivedAt = action === "archive" ? new Date().toISOString() : null;
      setRows(
        (current) =>
          current?.map((item) => (ids.has(item.id) ? { ...item, archivedAt } : item)) ?? current,
      );
    },
    onRevert: (ri) =>
      setRows((current) => current?.map((item) => (item.id === ri.id ? ri : item)) ?? current),
  });
  const bulkAction: RecurringInvoiceBulkAction = filter === "archived" ? "restore" : "archive";
  const showBulkBar = canWrite && selection.selectedCount > 0;

  return (
    <div className={"page-shell p-4 sm:p-8" + (showBulkBar ? " pb-28" : "")}>
      <div className="mb-6">
        <Breadcrumbs
          items={[
            { label: "Finance", to: `/c/${company.slug}/finance` },
            { label: "Recurring invoices" },
          ]}
        />
      </div>
      <div className="mb-4 flex items-center justify-between">
        <div>
          <h1 className="text-xl font-semibold tracking-tight text-slate-900 sm:text-2xl dark:text-slate-100">
            Recurring invoices
          </h1>
          <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
            Schedule an invoice template to bill on a repeating cadence — e.g. monthly retainers or
            annual licences. Each run creates a fresh invoice.
          </p>
        </div>
        {canWrite && (
          <Link to={newRecurringInvoicePath(`/c/${company.slug}/finance`)}>
            <Button>
              <Plus size={14} /> New schedule
            </Button>
          </Link>
        )}
      </div>

      {showRevenue && (metrics || metricsFailed) && (
        <div className="mb-6">
          {metrics ? (
            <RecurringRevenueSummary metrics={metrics} companySlug={company.slug} />
          ) : (
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-dashed border-slate-200 bg-white px-4 py-3 dark:border-slate-700 dark:bg-slate-900">
              <p className="text-sm text-slate-500 dark:text-slate-400">
                Couldn&apos;t load the recurring revenue figures.
              </p>
              <Button
                variant="secondary"
                size="sm"
                loading={retryingMetrics}
                onClick={() => void retryMetrics()}
              >
                Try again
              </Button>
            </div>
          )}
        </div>
      )}

      {/* Held back until the first load, so the figures above can't arrive
          and push the search and the tabs down. */}
      {rows && !loadError && (
        <ListSearchBar
          search={search}
          noun={NOUN}
          placeholder="Search by name or customer"
          matches={matching?.length ?? 0}
        />
      )}
      {rows && (
        <div className="mb-3 flex flex-wrap items-center gap-1 rounded-lg border border-slate-200 bg-white p-1 dark:border-slate-700 dark:bg-slate-900">
          {FILTERS.map((f) => (
            <FilterTab
              key={f.key}
              active={filter === f.key}
              label={f.label}
              count={counts[f.key]}
              onClick={() => setFilter(f.key)}
            />
          ))}
          {/* Kept together so the divider never ends a wrapped line; on a phone,
              where the tabs wrap anyway, it is dropped. */}
          <span className="flex items-center">
            <span
              aria-hidden
              className="mx-1 hidden h-5 w-px bg-slate-200 sm:block dark:bg-slate-700"
            />
            <FilterTab
              active={filter === "archived"}
              label={<ArchivedTabLabel />}
              count={counts.archived}
              onClick={() => setFilter("archived")}
            />
          </span>
        </div>
      )}

      {loadError ? (
        <FormError message={loadError} />
      ) : filtered === null ? (
        <div className="flex justify-center p-16">
          <Spinner size={20} />
        </div>
      ) : filtered.length === 0 && query ? (
        <NoListMatches
          search={search}
          noun={NOUN}
          elsewhere={matching?.length ?? 0}
          hint="Search finds schedules by name, or by the customer’s name or email."
        />
      ) : filtered.length === 0 ? (
        <div className="rounded-xl border border-dashed border-slate-200 bg-white p-12 text-center dark:border-slate-700 dark:bg-slate-900">
          <Repeat size={28} className="mx-auto text-slate-300 dark:text-slate-600" />
          <h3 className="mt-3 text-base font-semibold text-slate-900 dark:text-slate-100">
            {filter === "archived" ? "Nothing archived" : "No recurring invoices yet"}
          </h3>
          {filter === "archived" ? (
            <p className="mx-auto mt-1 max-w-md text-sm text-slate-500 dark:text-slate-400">
              Archived schedules wait here, out of the other tabs and customer pages. They keep
              their cadence, lines, and run history, and you can restore them at any time.
            </p>
          ) : filter !== "all" ? (
            <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
              Try a different status filter.
            </p>
          ) : canWrite ? (
            <>
              <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
                Set up a schedule once — Genosyn handles the rest.
              </p>
              <div className="mt-4">
                <Link to={newRecurringInvoicePath(`/c/${company.slug}/finance`)}>
                  <Button>
                    <Plus size={14} /> New schedule
                  </Button>
                </Link>
              </div>
            </>
          ) : null}
        </div>
      ) : (
        <div className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-sm dark:border-slate-700 dark:bg-slate-900">
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="border-b border-slate-200 bg-slate-50/80 text-xs text-slate-500 dark:border-slate-800 dark:bg-slate-800/40 dark:text-slate-400">
                <tr>
                  {canWrite && (
                    <th className="w-10 py-2 pl-4 pr-0 text-left font-medium">
                      <Checkbox
                        checked={selection.allSelected}
                        indeterminate={selection.selectedCount > 0}
                        disabled={!selection.anySelectable}
                        title={
                          selection.anySelectable ? undefined : "Nothing in view can be archived"
                        }
                        onChange={selection.toggleAll}
                        label={
                          selection.allSelected
                            ? "Clear selection"
                            : filter === "archived"
                              ? "Select every schedule in view"
                              : "Select every schedule in view that can be archived"
                        }
                      />
                    </th>
                  )}
                  <th className="px-4 py-2 text-left font-medium">Name</th>
                  <th className="px-4 py-2 text-left font-medium">Customer</th>
                  <th className="px-4 py-2 text-left font-medium">Schedule</th>
                  <th className="px-4 py-2 text-left font-medium">Each run</th>
                  <th className="px-4 py-2 text-left font-medium">Status</th>
                  <th className="px-4 py-2 text-left font-medium">Next run</th>
                  <th className="px-4 py-2 text-right font-medium">Runs</th>
                  <th className="px-4 py-2 text-right font-medium">Amount</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {filtered.map((r) => {
                  const isSelected = selection.selectedIds.has(r.id);
                  const billing = !r.archivedAt && recurringInvoiceArchiveBlocker(r) !== null;
                  return (
                    <tr
                      key={r.id}
                      className={
                        "cursor-pointer " +
                        (isSelected
                          ? "bg-indigo-50/70 dark:bg-indigo-950/40"
                          : "hover:bg-slate-50 dark:hover:bg-slate-800/40")
                      }
                      onClick={() =>
                        navigate(`/c/${company.slug}/finance/recurring-invoices/${r.slug}`)
                      }
                    >
                      {canWrite && (
                        // The whole row opens the schedule; a click beside the
                        // tick box must not.
                        <td
                          className="w-10 py-3 pl-4 pr-0"
                          onClick={(event) => event.stopPropagation()}
                        >
                          <Checkbox
                            checked={isSelected}
                            disabled={billing}
                            title={billing ? STILL_ACTIVE_HINT : undefined}
                            onChange={(event) =>
                              selection.toggleOne(r, (event.nativeEvent as MouseEvent).shiftKey)
                            }
                            label={`Select ${r.name}`}
                          />
                        </td>
                      )}
                      <td className="px-4 py-3 font-medium text-slate-900 dark:text-slate-100">
                        {/* The whole row opens the schedule for a pointer; the
                            name is the link a keyboard and a screen reader
                            reach, and a middle-click opens in a new tab. */}
                        <Link
                          to={`/c/${company.slug}/finance/recurring-invoices/${r.slug}`}
                          onClick={(event) => event.stopPropagation()}
                          className="touch-target relative hover:underline"
                        >
                          {r.name}
                        </Link>
                      </td>
                      <td className="px-4 py-3 text-slate-700 dark:text-slate-200">
                        {r.customer?.name ?? "—"}
                        <div className="mt-0.5 text-xs text-slate-400 dark:text-slate-500">
                          Issued by{" "}
                          {r.subsidiaryId
                            ? (subsidiaries.find((item) => item.id === r.subsidiaryId)?.name ??
                              "Subsidiary unavailable")
                            : company.name}
                        </div>
                      </td>
                      <td className="px-4 py-3 text-slate-600 dark:text-slate-300">
                        {describeCron(r.cronExpr, r.intervalCount)}
                      </td>
                      <td className="whitespace-nowrap px-4 py-3 text-slate-600 dark:text-slate-300">
                        {r.autoSend ? (
                          <span className="inline-flex items-center gap-1.5">
                            <Send size={13} className="text-indigo-500" /> Issue + email
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1.5">
                            <FileText size={13} className="text-slate-400" /> Draft only
                          </span>
                        )}
                      </td>
                      <td className="px-4 py-3">
                        <span
                          className={
                            "inline-block rounded-full px-2 py-0.5 text-xs font-medium first-letter:uppercase " +
                            STATUS_BADGE[r.status]
                          }
                        >
                          {r.status}
                        </span>
                        {r.status === "active" &&
                          r.latestRun?.status === "pending" &&
                          r.latestRun.lastError && (
                            <div
                              className="mt-1 text-xs text-amber-600 dark:text-amber-400"
                              title={r.latestRun.lastError}
                            >
                              Retrying
                            </div>
                          )}
                        {r.latestRun?.status === "failed" && (
                          <div
                            className="mt-1 text-xs text-red-600 dark:text-red-400"
                            title={r.latestRun.lastError}
                          >
                            Email not sent
                          </div>
                        )}
                      </td>
                      <td className="px-4 py-3 text-slate-600 dark:text-slate-300">
                        {r.status === "active" ? formatRelative(r.nextRunAt) : "—"}
                      </td>
                      <td className="px-4 py-3 text-right tabular-nums text-slate-700 dark:text-slate-200">
                        {r.runsCreated}
                        {r.maxRuns ? ` / ${r.maxRuns}` : ""}
                      </td>
                      <td className="whitespace-nowrap px-4 py-3 text-right tabular-nums text-slate-900 dark:text-slate-100">
                        {formatMoney(r.totalCents, r.currency)}
                        <span className="ml-1.5 text-xs text-slate-400 dark:text-slate-500">
                          {r.currency}
                        </span>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {showBulkBar && (
        <ArchiveBulkBar
          count={selection.selectedCount}
          action={bulkAction}
          busy={selection.busy}
          onRun={() => void selection.run(bulkAction)}
          onClear={selection.clear}
        />
      )}
    </div>
  );
}
