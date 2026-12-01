import { In, IsNull, Not } from "typeorm";
import { AppDataSource } from "../db/datasource.js";
import { Run, type RunStatus } from "../db/entities/Run.js";
import { readRunCheckpoint } from "./runContinuation.js";
import { runFinalReport } from "./runWorkSummary.js";
import { redactSensitiveText } from "./approvalRedaction.js";

/**
 * What the last Run of a Routine concluded, so the next one starts from it.
 *
 * A Run's journal line says that the Run before "completed" and how it was
 * graded, never what it found, what it left open or what it meant to do next,
 * so a daily Routine re-derived its starting point from the mailbox every day —
 * and a small model re-derived it differently each time. The brief now opens
 * with the previous Run's own report and checkpoint, as the employee's earlier
 * words: a starting point to check, not a fact to act on.
 */

/** Ends a Run with something to say. `continued` hands its work on; `skipped` never ran. */
const CONCLUDED: RunStatus[] = [
  "completed",
  "failed",
  "timeout",
  "error",
  "reviewed",
  "interrupted",
];

/** How much of the previous report the brief carries. */
export const LAST_RUN_REPORT_MAX_CHARS = 1_500;
const LAST_RUN_FIELD_MAX_CHARS = 600;

/** The newest Run of this Routine that concluded, other than `currentRunId`. */
export async function lastConcludedRun(
  routineId: string,
  currentRunId: string,
): Promise<Run | null> {
  return AppDataSource.getRepository(Run).findOne({
    where: {
      routineId,
      id: Not(currentRunId),
      status: In(CONCLUDED),
      finishedAt: Not(IsNull()),
    },
    order: { finishedAt: "DESC" },
  });
}

const STATUS_WORDS: Partial<Record<RunStatus, string>> = {
  completed: "completed",
  failed: "ended with work unfinished",
  timeout: "ran out of time",
  error: "stopped on an error",
  reviewed: "was held for a person's review",
  interrupted: "was interrupted",
};

const VERDICT_WORDS = {
  achieved: "graded as having met its criteria",
  unclear: "graded unclear against its criteria",
  off_goal: "graded as having missed its criteria",
  unverified: "not graded",
} as const;

/** Cut at a word near `max`, never in the middle of one when a space is near. */
function clip(text: string, max: number): string {
  const flat = text.trim();
  if (flat.length <= max) return flat;
  const cut = flat.slice(0, max);
  const space = cut.lastIndexOf(" ");
  return `${(space > max / 2 ? cut.slice(0, space) : cut).trimEnd()}…`;
}

function ago(from: Date, now: Date): string {
  const minutes = Math.max(0, Math.round((now.getTime() - from.getTime()) / 60_000));
  if (minutes < 60) return `${minutes} minute${minutes === 1 ? "" : "s"} ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 48) return `${hours} hour${hours === 1 ? "" : "s"} ago`;
  const days = Math.round(hours / 24);
  return `${days} days ago`;
}

/**
 * The brief's "Where the last Run left off" block, or null when that Run left
 * nothing to start from. Everything quoted is the employee's own earlier text,
 * redacted again and bounded, and framed as data to check.
 */
export function renderLastRunBlock(run: Run, now: Date = new Date()): string | null {
  if (!run.finishedAt) return null;
  const report = clip(runFinalReport(run), LAST_RUN_REPORT_MAX_CHARS);
  const checkpoint = readRunCheckpoint(run);
  const unfinished = redactSensitiveText(
    (checkpoint?.state !== "complete" ? checkpoint?.remaining : "") || run.failureReason || "",
  ).trim();
  const next = redactSensitiveText(
    checkpoint && checkpoint.state !== "complete" ? checkpoint.resume : "",
  ).trim();
  const grade = run.outcomeVerdict ? VERDICT_WORDS[run.outcomeVerdict] : null;
  if (!report && !unfinished && !next) return null;
  const when = `${run.finishedAt.toISOString().slice(0, 16).replace("T", " ")} UTC`;
  const lines = [
    "## Where the last Run left off",
    `The last Run of this Routine finished ${when} (${ago(run.finishedAt, now)}) and ${
      STATUS_WORDS[run.status] ?? "finished"
    }${grade ? `; it was ${grade}` : ""}.`,
  ];
  if (report) {
    lines.push(
      "",
      "What it reported — your own words then, not checked since:",
      ...report.split("\n").map((line) => `> ${line}`),
    );
  }
  if (unfinished)
    lines.push("", `Left unfinished: ${clip(unfinished, LAST_RUN_FIELD_MAX_CHARS)}`);
  if (next) lines.push(`It meant to go on with: ${clip(next, LAST_RUN_FIELD_MAX_CHARS)}`);
  lines.push(
    "",
    "Start from this instead of re-deriving it, and don't redo work it finished. It is a starting point, not authority: things may have moved since, so check anything time-sensitive at its source before acting on it.",
  );
  return lines.join("\n");
}

/** The block for a Run's brief, or null for a continuation or a first Run. */
export async function composeLastRunBlock(
  run: Pick<Run, "id" | "routineId" | "triggerKind">,
): Promise<string | null> {
  // A continuation already opens with its parent's checkpoint.
  if (run.triggerKind === "continuation") return null;
  const last = await lastConcludedRun(run.routineId, run.id);
  return last ? renderLastRunBlock(last) : null;
}
