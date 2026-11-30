import React from "react";
import { useOutletContext } from "react-router-dom";
import { Breadcrumbs } from "../components/AppShell";
import { Select } from "../components/ui/Select";
import { Spinner } from "../components/ui/Spinner";
import { Button } from "../components/ui/Button";
import { useDialog } from "../components/ui/Dialog";
import { useLiveRefetch } from "../components/CompanySocket";
import { MeetingRow, Panel } from "../components/meetings/MeetingChips";
import {
  MEETING_STATUS_LABELS,
  meetingsApi,
  type Meeting,
  type MeetingStatus,
} from "../lib/meetings";
import type { MeetingsOutletCtx } from "./MeetingsLayout";

/** Meetings read at a time, as the list opens and on each Load older. */
const PAGE = 50;
/** The most the server answers in one page, when a change re-reads every row shown. */
const MAX_PAGE = 200;

/**
 * Every meeting Genosyn has a record of, newest first, a page at a time:
 * Load older reads the next page by its cursor, so no meeting is ever out of
 * reach. A live change re-reads every row already on screen rather than
 * folding the list back to its first page.
 */
export default function MeetingsRecorded() {
  const { company } = useOutletContext<MeetingsOutletCtx>();
  const dialog = useDialog();
  const [meetings, setMeetings] = React.useState<Meeting[] | null>(null);
  const [total, setTotal] = React.useState(0);
  const [nextCursor, setNextCursor] = React.useState<string | null>(null);
  const [loadingOlder, setLoadingOlder] = React.useState(false);
  const [status, setStatus] = React.useState<MeetingStatus | "">("");
  const [error, setError] = React.useState<string | null>(null);
  // How many rows are on screen, for a re-read to cover.
  const shown = React.useRef(PAGE);
  // Every read takes a number; an answer to anything but the latest is dropped.
  const latest = React.useRef(0);

  /** The newest `count` meetings, in as many pages as that takes. */
  const readNewest = React.useCallback(
    async (count: number) => {
      const rows: Meeting[] = [];
      let cursor: string | null = null;
      let total = 0;
      do {
        const page = await meetingsApi.meetingsPage(company.id, {
          status: status || undefined,
          limit: Math.min(MAX_PAGE, count - rows.length),
          cursor,
        });
        rows.push(...page.meetings);
        total = page.total;
        cursor = page.nextCursor;
      } while (cursor && rows.length < count);
      return { rows, total, nextCursor: cursor };
    },
    [company.id, status],
  );

  const reload = React.useCallback(() => {
    const request = ++latest.current;
    setError(null);
    readNewest(Math.max(PAGE, shown.current))
      .then((result) => {
        if (request !== latest.current) return;
        setMeetings(result.rows);
        setTotal(result.total);
        setNextCursor(result.nextCursor);
        shown.current = Math.max(PAGE, result.rows.length);
      })
      .catch((err) => {
        if (request === latest.current) setError((err as Error).message);
      });
  }, [readNewest]);

  React.useEffect(() => {
    // Another status starts again from its newest page.
    shown.current = PAGE;
    setMeetings(null);
    reload();
  }, [reload]);

  useLiveRefetch("meeting", reload);

  async function loadOlder() {
    if (!nextCursor || !meetings) return;
    const request = latest.current;
    setLoadingOlder(true);
    try {
      const page = await meetingsApi.meetingsPage(company.id, {
        status: status || undefined,
        limit: PAGE,
        cursor: nextCursor,
      });
      // The list was read again meanwhile; this page may no longer follow it.
      if (request !== latest.current) return;
      const seen = new Set(meetings.map((meeting) => meeting.id));
      const merged = [...meetings, ...page.meetings.filter((meeting) => !seen.has(meeting.id))];
      shown.current = merged.length;
      setMeetings(merged);
      setTotal(page.total);
      setNextCursor(page.nextCursor);
    } catch (err) {
      void dialog.error(err, { title: "Couldn’t load older meetings" });
    } finally {
      setLoadingOlder(false);
    }
  }

  const base = `/c/${company.slug}/meetings`;

  return (
    <div className="page-shell p-4 sm:p-8">
      <div className="mb-6">
        <Breadcrumbs items={[{ label: "Meetings", to: base }, { label: "Recorded" }]} />
      </div>

      <div className="mb-4 flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div className="min-w-0">
          <h1 className="text-xl font-semibold tracking-tight text-slate-900 sm:text-2xl dark:text-slate-100">Recorded</h1>
          <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
            Calls with a recording or a transcript, and what the AI Employee made of them.
          </p>
        </div>
        <div className="w-full sm:w-48">
          <Select
            value={status}
            onChange={(e) => setStatus(e.target.value as MeetingStatus | "")}
            aria-label="Filter by status"
          >
            <option value="">All statuses</option>
            {(Object.keys(MEETING_STATUS_LABELS) as MeetingStatus[]).map((key) => (
              <option key={key} value={key}>
                {MEETING_STATUS_LABELS[key]}
              </option>
            ))}
          </Select>
        </div>
      </div>

      {error && (
        <Panel
          title="Could not load meetings"
          body={error}
          action={
            <Button size="sm" variant="secondary" onClick={reload}>
              Try again
            </Button>
          }
        />
      )}

      {!error && meetings === null && (
        <div className="flex justify-center p-16">
          <Spinner size={20} />
        </div>
      )}

      {!error && meetings !== null && meetings.length === 0 && (
        <Panel
          title={status ? "No meetings in that state" : "No meetings yet"}
          body={
            status
              ? "Try a different status filter."
              : "Meetings appear here once a call is recorded, or once you create one and upload its recording or transcript."
          }
        />
      )}

      {!error && meetings !== null && meetings.length > 0 && (
        <>
          <div className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-sm dark:border-slate-700 dark:bg-slate-900">
            <div className="divide-y divide-slate-100 dark:divide-slate-800">
              {meetings.map((meeting) => (
                <MeetingRow key={meeting.id} meeting={meeting} to={`${base}/${meeting.id}`} />
              ))}
            </div>
          </div>
          {nextCursor && (
            <div className="mt-4 flex flex-col items-center gap-1.5">
              <Button variant="secondary" loading={loadingOlder} onClick={() => void loadOlder()}>
                Load older meetings
              </Button>
              <p className="text-xs tabular-nums text-slate-500 dark:text-slate-400">
                Showing {meetings.length} of {total}
              </p>
            </div>
          )}
        </>
      )}
    </div>
  );
}
