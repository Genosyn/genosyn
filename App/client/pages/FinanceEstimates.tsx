import React from "react";
import { Link, useNavigate, useOutletContext, useSearchParams } from "react-router-dom";
import {
  Archive,
  ArchiveRestore,
  Ban,
  Copy,
  Download,
  MoreHorizontal,
  Plus,
  Repeat,
  Trash2,
} from "lucide-react";
import {
  api,
  DisplayEstimateStatus,
  displayEstimateStatus,
  Estimate,
  EstimateBulkAction,
  EstimateListItem,
  formatMoney,
} from "../lib/api";
import { errorMessage } from "../lib/errors";
import { financeDocumentQuery, matchesFinanceDocument } from "../lib/financeDocumentSearch";
import {
  companyToday,
  estimateStatsView,
  parseEstimateStatsView,
  rowsInView,
  type EstimateStats,
  type EstimateStatsViewKey,
} from "../lib/financeStats";
import { recurringInvoiceFromDocumentPath } from "../lib/recurringInvoiceForm";
import { canWriteFinance } from "../lib/subpages";
import { Breadcrumbs } from "../components/AppShell";
import { useLiveRefetch } from "../components/CompanySocket";
import { Button } from "../components/ui/Button";
import { Checkbox } from "../components/ui/Checkbox";
import { ListSearchBar, NoListMatches, useListSearch } from "../components/ui/ListSearch";
import { ButtonSpinner, Spinner } from "../components/ui/Spinner";
import { Menu, MenuItem } from "../components/ui/Menu";
import { useBackgroundAction, useDialog } from "../components/ui/Dialog";
import {
  ArchiveBulkBar,
  ArchivedTabLabel,
  ArchivedTag,
  FilterTab,
} from "../components/finance/ArchiveControls";
import { EstimateStatsPanel } from "../components/finance/EstimateStatsPanel";
import { StatsUnavailable, StatsViewBar } from "../components/finance/StatsPanel";
import { useArchiveSelection } from "../components/finance/useArchiveSelection";
import { useDocumentPdfDownload } from "../components/finance/usePdfDownload";
import { FinanceOutletCtx } from "./FinanceLayout";

/** Every status tab, plus the Archived view that holds what was filed away. */
type StatusFilter = "all" | DisplayEstimateStatus | "archived";

const FILTERS: { key: Exclude<StatusFilter, "archived">; label: string }[] = [
  { key: "all", label: "All" },
  { key: "draft", label: "Drafts" },
  { key: "sent", label: "Sent" },
  { key: "expired", label: "Expired" },
  { key: "accepted", label: "Accepted" },
  { key: "declined", label: "Declined" },
  { key: "invoiced", label: "Invoiced" },
  { key: "void", label: "Void" },
];

const STATUS_BADGE: Record<DisplayEstimateStatus, string> = {
  draft: "bg-slate-100 text-slate-700 dark:bg-slate-700/40 dark:text-slate-200",
  sent: "bg-sky-100 text-sky-700 dark:bg-sky-500/15 dark:text-sky-300",
  expired: "bg-amber-100 text-amber-700 dark:bg-amber-500/15 dark:text-amber-300",
  accepted: "bg-emerald-100 text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-300",
  declined: "bg-red-100 text-red-700 dark:bg-red-500/15 dark:text-red-300",
  invoiced: "bg-violet-100 text-violet-700 dark:bg-violet-500/15 dark:text-violet-300",
  void: "bg-red-100 text-red-700 dark:bg-red-500/15 dark:text-red-300",
};

/** Beside the disabled tick box of an archived estimate a figure shows. */
const ALREADY_ARCHIVED_HINT = "Already archived — restore it from the Archived tab";

const NOUN = { one: "estimate", many: "estimates" };

/**
 * Estimate (Quotation) list with status-tab filter. Mirrors the
 * Invoices list — click any row to open the detail page, each row's menu
 * leads with Download PDF, and a read-only Member gets neither New estimate
 * nor the row checkboxes, and a row menu that offers that download alone.
 * Archived estimates leave the status tabs for their own view;
 * select rows to archive or restore them together.
 *
 * Once anything has been issued, the list leads with its figures
 * (`EstimateStatsPanel`): what is open, how recent quotes went, what is about
 * to lapse, and what was won but not billed. A click on a figure filters the
 * list to exactly the estimates it counts, kept in the address as `?show=`;
 * any status tab, or Show all, ends it.
 *
 * The search box above the tabs (`ListSearch`) finds estimates by number
 * or customer, the way the Invoices list does: it narrows the tab or figure on
 * screen, every tab counts what matches, and the address keeps it as `?q=`.
 */
export default function FinanceEstimates() {
  const { company } = useOutletContext<FinanceOutletCtx>();
  const canWrite = canWriteFinance(company);
  const background = useBackgroundAction();
  const dialog = useDialog();
  const downloadPdf = useDocumentPdfDownload(company.id, "estimate");
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const search = useListSearch();
  const query = React.useMemo(() => financeDocumentQuery(search.text), [search.text]);
  const [estimates, setEstimates] = React.useState<EstimateListItem[] | null>(null);
  const [filter, setFilter] = React.useState<StatusFilter>("all");
  const [stats, setStats] = React.useState<EstimateStats | null>(null);
  const [statsFailed, setStatsFailed] = React.useState(false);
  const [retryingStats, setRetryingStats] = React.useState(false);

  // The figures stand apart from the list: if they fail, the list still
  // loads, and they say so in their own place. A refetch that fails keeps the
  // figures already on screen.
  const loadStats = React.useCallback(
    () =>
      api
        .get<EstimateStats>(`/api/companies/${company.id}/estimates/stats`)
        .then((next) => {
          setStats(next);
          setStatsFailed(false);
        })
        .catch(() => setStatsFailed(true)),
    [company.id],
  );

  async function retryStats() {
    setRetryingStats(true);
    try {
      await loadStats();
    } finally {
      setRetryingStats(false);
    }
  }

  const reload = React.useCallback(async () => {
    const [list] = await Promise.all([
      // Archived rows come too: they fill the Archived view and its count.
      api.get<EstimateListItem[]>(`/api/companies/${company.id}/estimates?archived=true`),
      // Settles either way, so the figures land with the list rather than
      // pushing it down a moment later.
      loadStats(),
    ]);
    setEstimates(list);
  }, [company.id, loadStats]);

  React.useEffect(() => {
    reload().catch(() => setEstimates([]));
  }, [reload]);

  useLiveRefetch("estimate", reload);
  // A renamed customer, a new exchange rate or home currency changes the
  // figures, not the list.
  useLiveRefetch(["customer", "currency", "financesettings"], loadStats);

  const viewKey = parseEstimateStatsView(searchParams.get("show"));
  const view = stats && viewKey ? estimateStatsView(stats, viewKey) : null;
  // The day the figures were counted on, so the tabs and badges below agree
  // with them; the company's clock stands in until they arrive.
  const today = stats?.today ?? companyToday(company.timezone);

  function showView(key: EstimateStatsViewKey | null) {
    setSearchParams(
      (current) => {
        const next = new URLSearchParams(current);
        if (key) next.set("show", key);
        else next.delete("show");
        return next;
      },
      { replace: true },
    );
  }

  function chooseFilter(key: StatusFilter) {
    setFilter(key);
    if (viewKey) showView(null);
  }

  async function deleteDraft(est: EstimateListItem) {
    const ok = await dialog.confirm({
      title: "Delete this draft?",
      message: "Drafts can be permanently deleted. Issued estimates must be voided instead.",
      variant: "danger",
      confirmLabel: "Delete",
    });
    if (!ok) return;
    const originalIndex = estimates?.findIndex((item) => item.id === est.id) ?? -1;
    setEstimates((current) => current?.filter((item) => item.id !== est.id) ?? current);
    selection.forget([est.id]);
    background(() => api.del(`/api/companies/${company.id}/estimates/${est.slug}`), {
      title: "Couldn’t delete the estimate",
      error: (error) => `${errorMessage(error)} It has been restored.`,
      onError: () => {
        setEstimates((current) => {
          if (!current || current.some((item) => item.id === est.id)) return current;
          const next = [...current];
          next.splice(Math.max(0, Math.min(originalIndex, next.length)), 0, est);
          return next;
        });
      },
    });
  }

  async function duplicate(est: EstimateListItem) {
    try {
      const draft = await api.post<Estimate>(
        `/api/companies/${company.id}/estimates/${est.slug}/duplicate`,
      );
      navigate(`/c/${company.slug}/finance/estimates/${draft.slug}/edit`);
    } catch (err) {
      void dialog.error(err, { title: "Couldn’t duplicate the estimate" });
    }
  }

  async function voidEstimate(est: EstimateListItem) {
    const ok = await dialog.confirm({
      title: `Void ${est.number}?`,
      message:
        "Voiding cannot be undone. The estimate stays in records but is marked as cancelled.",
      variant: "danger",
      confirmLabel: "Void",
    });
    if (!ok) return;
    const optimistic = {
      ...est,
      status: "void" as const,
      voidedAt: new Date().toISOString(),
    };
    setEstimates(
      (current) => current?.map((item) => (item.id === est.id ? optimistic : item)) ?? current,
    );
    background(
      () => api.post<Estimate>(`/api/companies/${company.id}/estimates/${est.slug}/void`),
      {
        title: "Couldn’t void the estimate",
        error: (error) => `${errorMessage(error)} The change was undone.`,
        onSuccess: (updated) => {
          setEstimates(
            (current) =>
              current?.map((item) => (item.id === est.id ? { ...item, ...updated } : item)) ??
              current,
          );
        },
        onError: () => {
          setEstimates(
            (current) => current?.map((item) => (item.id === est.id ? est : item)) ?? current,
          );
        },
      },
    );
  }

  // Every estimate the search keeps, archived ones included: what the tabs
  // count, and what the tab or figure on screen narrows.
  const matching = React.useMemo(
    () =>
      estimates && query ? estimates.filter((est) => matchesFinanceDocument(est, query)) : estimates,
    [estimates, query],
  );

  const filtered = React.useMemo(() => {
    if (!matching) return null;
    if (view) return rowsInView(matching, view);
    if (filter === "archived") return matching.filter((est) => est.archivedAt);
    const active = matching.filter((est) => !est.archivedAt);
    if (filter === "all") return active;
    return active.filter((est) => displayEstimateStatus(est, undefined, today) === filter);
  }, [matching, filter, view, today]);

  const counts = React.useMemo(() => {
    const c: Record<StatusFilter, number> = {
      all: 0,
      draft: 0,
      sent: 0,
      expired: 0,
      accepted: 0,
      declined: 0,
      invoiced: 0,
      void: 0,
      archived: 0,
    };
    for (const est of matching ?? []) {
      if (est.archivedAt) {
        c.archived += 1;
        continue;
      }
      c.all += 1;
      c[displayEstimateStatus(est, undefined, today)] += 1;
    }
    return c;
  }, [matching, today]);

  const rows = React.useMemo(() => filtered ?? [], [filtered]);
  const selection = useArchiveSelection({
    rows,
    // A figure's view only ever archives: the archived estimates it shows
    // stay where they are, restored from the Archived tab.
    canSelect: (est) => !view || !est.archivedAt,
    // A different search is a different set of rows, as a different tab is.
    view: `${view ? `stats:${view.key}` : filter}|${search.key}`,
    bulkUrl: `/api/companies/${company.id}/estimates/bulk`,
    noun: NOUN,
    onChanged: (ids, action) => {
      const archivedAt = action === "archive" ? new Date().toISOString() : null;
      setEstimates(
        (current) =>
          current?.map((item) => (ids.has(item.id) ? { ...item, archivedAt } : item)) ?? current,
      );
    },
    onRevert: (est) =>
      setEstimates(
        (current) => current?.map((item) => (item.id === est.id ? est : item)) ?? current,
      ),
  });
  const bulkAction: EstimateBulkAction = !view && filter === "archived" ? "restore" : "archive";

  const showBulkBar = canWrite && selection.selectedCount > 0;

  return (
    <div className={"page-shell p-4 sm:p-8" + (showBulkBar ? " pb-28" : "")}>
      <div className="mb-6">
        <Breadcrumbs
          items={[{ label: "Finance", to: `/c/${company.slug}/finance` }, { label: "Estimates" }]}
        />
      </div>
      <div className="mb-4 flex items-center justify-between">
        <h1 className="text-xl font-semibold tracking-tight text-slate-900 sm:text-2xl dark:text-slate-100">Estimates</h1>
        {canWrite && (
          <Link to={`/c/${company.slug}/finance/estimates/new`}>
            <Button>
              <Plus size={14} /> New estimate
            </Button>
          </Link>
        )}
      </div>

      {/* With nothing issued yet, the figures would be a row of zeros — and
          failing to load them would be no loss worth a note. */}
      {estimates &&
        (stats
          ? stats.issuedEstimates > 0
          : statsFailed &&
            estimates.some((est) => est.status !== "draft" && est.status !== "void")) && (
        <div className="mb-6">
          {stats ? (
            <EstimateStatsPanel
              stats={stats}
              companySlug={company.slug}
              view={view?.key ?? null}
              onView={showView}
            />
          ) : (
            <StatsUnavailable
              what="the estimate figures"
              retrying={retryingStats}
              onRetry={() => void retryStats()}
            />
          )}
        </div>
      )}

      {/* Held back until the first load, so the figures above can't arrive
          and push the search and the tabs down. */}
      {estimates && (
        <ListSearchBar
          search={search}
          noun={NOUN}
          placeholder="Search by number or customer"
          matches={matching?.length ?? 0}
        />
      )}
      {estimates && (
        <div className="mb-3 flex flex-wrap items-center gap-1 rounded-lg border border-slate-200 bg-white p-1 dark:border-slate-700 dark:bg-slate-900">
          {FILTERS.map((f) => (
            <FilterTab
              key={f.key}
              active={!view && filter === f.key}
              label={f.label}
              count={counts[f.key]}
              onClick={() => chooseFilter(f.key)}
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
              active={!view && filter === "archived"}
              label={<ArchivedTabLabel />}
              count={counts.archived}
              onClick={() => chooseFilter("archived")}
            />
          </span>
        </div>
      )}

      {view && filtered && (
        <StatsViewBar
          label={view.label}
          count={filtered.length}
          noun={NOUN}
          onClear={() => showView(null)}
        />
      )}

      {filtered === null ? (
        <div className="flex justify-center p-16">
          <Spinner size={20} />
        </div>
      ) : filtered.length === 0 && query ? (
        <NoListMatches
          search={search}
          noun={NOUN}
          elsewhere={matching?.length ?? 0}
          hint="Search finds estimates by number, or by the customer’s name or email."
        />
      ) : filtered.length === 0 ? (
        <div className="rounded-xl border border-dashed border-slate-200 bg-white p-12 text-center dark:border-slate-700 dark:bg-slate-900">
          <h3 className="text-base font-semibold text-slate-900 dark:text-slate-100">
            {view
              ? "No estimates behind this figure"
              : filter === "archived"
                ? "Nothing archived"
                : "No estimates in this view"}
          </h3>
          {view ? (
            <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
              They may have changed since the figures were counted.{" "}
              <button
                type="button"
                onClick={() => showView(null)}
                className="font-medium text-indigo-600 hover:underline dark:text-indigo-400"
              >
                Show all estimates
              </button>
            </p>
          ) : filter === "archived" ? (
            <p className="mx-auto mt-1 max-w-md text-sm text-slate-500 dark:text-slate-400">
              Archived estimates wait here, out of the other tabs and customer pages. They keep
              their number, status, and PDF, and you can restore them at any time.
            </p>
          ) : filter !== "all" ? (
            <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
              Try a different status filter.
            </p>
          ) : canWrite ? (
            <>
              <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
                Send your first quotation to a customer.
              </p>
              <div className="mt-4">
                <Link to={`/c/${company.slug}/finance/estimates/new`}>
                  <Button>
                    <Plus size={14} /> New estimate
                  </Button>
                </Link>
              </div>
            </>
          ) : null}
        </div>
      ) : (
        <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white shadow-sm dark:border-slate-700 dark:bg-slate-900">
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
                        selection.allSelected ? "Clear selection" : "Select every estimate in view"
                      }
                    />
                  </th>
                )}
                <th className="px-4 py-2 text-left font-medium">Number</th>
                <th className="px-4 py-2 text-left font-medium">Customer</th>
                <th className="px-4 py-2 text-left font-medium">Status</th>
                <th className="px-4 py-2 text-left font-medium">Issued</th>
                <th className="px-4 py-2 text-left font-medium">Valid until</th>
                <th className="px-4 py-2 text-right font-medium">Total</th>
                <th className="w-10 px-4 py-2 text-right font-medium">&nbsp;</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
              {filtered.map((est) => {
                const ds = displayEstimateStatus(est, undefined, today);
                const isSelected = selection.selectedIds.has(est.id);
                // In a figure's view an archived estimate is shown, not acted on.
                const filedInView = !!view && !!est.archivedAt;
                return (
                  <tr
                    key={est.id}
                    className={
                      isSelected
                        ? "bg-indigo-50/70 dark:bg-indigo-950/40"
                        : "hover:bg-slate-50 dark:hover:bg-slate-800/40"
                    }
                  >
                    {canWrite && (
                      <td className="w-10 py-3 pl-4 pr-0">
                        <Checkbox
                          checked={isSelected}
                          disabled={filedInView}
                          title={filedInView ? ALREADY_ARCHIVED_HINT : undefined}
                          onChange={(event) =>
                            selection.toggleOne(est, (event.nativeEvent as MouseEvent).shiftKey)
                          }
                          label={`Select ${est.number || "draft estimate"}`}
                        />
                      </td>
                    )}
                    <td className="whitespace-nowrap px-4 py-3 font-mono text-xs">
                      <Link
                        to={`/c/${company.slug}/finance/estimates/${est.slug}`}
                        className="font-semibold text-indigo-600 hover:underline dark:text-indigo-400"
                      >
                        {est.number || "DRAFT"}
                      </Link>
                      {filedInView && <ArchivedTag />}
                    </td>
                    <td className="px-4 py-3 text-slate-700 dark:text-slate-200">
                      {est.customer?.name ?? "—"}
                      <div className="mt-0.5 text-xs text-slate-400 dark:text-slate-500">
                        Issued by {est.issuerSnapshot?.name ?? company.name}
                      </div>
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
                    <td className="px-4 py-3 text-slate-600 dark:text-slate-300">
                      {new Date(est.issueDate).toISOString().slice(0, 10)}
                    </td>
                    <td className="px-4 py-3 text-slate-600 dark:text-slate-300">
                      {new Date(est.validUntil).toISOString().slice(0, 10)}
                    </td>
                    <td className="px-4 py-3 text-right tabular-nums text-slate-900 dark:text-slate-100">
                      {formatMoney(est.totalCents, est.currency)}
                    </td>
                    <td className="px-4 py-3 text-right">
                      <RowMenu
                        estimate={est}
                        canWrite={canWrite}
                        onDownload={() => downloadPdf(est)}
                        onDelete={() => deleteDraft(est)}
                        onDuplicate={() => duplicate(est)}
                        onMakeRecurring={() =>
                          navigate(
                            recurringInvoiceFromDocumentPath(`/c/${company.slug}/finance`, {
                              kind: "estimate",
                              slug: est.slug,
                            }),
                          )
                        }
                        onVoid={() => voidEstimate(est)}
                        onArchive={() =>
                          selection.runOne(est, est.archivedAt ? "restore" : "archive")
                        }
                      />
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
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

function RowMenu({
  estimate,
  canWrite,
  onDownload,
  onDelete,
  onDuplicate,
  onMakeRecurring,
  onVoid,
  onArchive,
}: {
  estimate: EstimateListItem;
  /** False for a read-only Member, who is offered the download alone. */
  canWrite: boolean;
  /** Settles once the PDF has been handed over or its failure shown. */
  onDownload: () => Promise<void>;
  onDelete: () => void;
  onDuplicate: () => void;
  onMakeRecurring: () => void;
  onVoid: () => void;
  onArchive: () => void;
}) {
  // The server renders the PDF in a browser of its own, which takes a
  // moment, so the row's menu button spins until the file is handed over.
  const [downloading, setDownloading] = React.useState(false);
  const isDraft = estimate.status === "draft";
  const isVoid = estimate.status === "void";
  const canVoid = !isDraft && !isVoid;
  const archived = !!estimate.archivedAt;
  return (
    <Menu
      align="right"
      width={176}
      trigger={({ ref, onClick }) => (
        <button
          ref={ref}
          onClick={onClick}
          disabled={downloading}
          aria-busy={downloading || undefined}
          className="touch-target relative rounded p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700 disabled:cursor-wait dark:hover:bg-slate-800 dark:hover:text-slate-200"
          aria-label="Row menu"
        >
          {downloading ? <ButtonSpinner size={16} /> : <MoreHorizontal size={16} />}
        </button>
      )}
    >
      {(close) => (
        <>
          <MenuItem
            icon={<Download size={14} />}
            label="Download PDF"
            onSelect={() => {
              close();
              setDownloading(true);
              void onDownload().finally(() => setDownloading(false));
            }}
          />
          {canWrite && (
            <>
              <MenuItem
                icon={<Copy size={14} />}
                label="Duplicate"
                onSelect={() => {
                  close();
                  onDuplicate();
                }}
              />
              <MenuItem
                icon={<Repeat size={14} />}
                label="Make recurring"
                onSelect={() => {
                  close();
                  onMakeRecurring();
                }}
              />
              <MenuItem
                icon={archived ? <ArchiveRestore size={14} /> : <Archive size={14} />}
                label={archived ? "Restore" : "Archive"}
                onSelect={() => {
                  close();
                  onArchive();
                }}
              />
              {canVoid && (
                <MenuItem
                  icon={<Ban size={14} />}
                  label="Void"
                  onSelect={() => {
                    close();
                    onVoid();
                  }}
                />
              )}
              {isDraft && (
                <MenuItem
                  icon={<Trash2 size={14} className="text-red-500" />}
                  label={<span className="text-red-600 dark:text-red-400">Delete</span>}
                  onSelect={() => {
                    close();
                    onDelete();
                  }}
                />
              )}
            </>
          )}
        </>
      )}
    </Menu>
  );
}
