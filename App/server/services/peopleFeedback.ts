import { AppDataSource } from "../db/datasource.js";
import { RunLesson } from "../db/entities/RunLesson.js";
import {
  DISCARD_REASON_LABELS,
  DISMISS_REASON_LABELS,
  type DiscardReason,
  type DismissReason,
} from "../../shared/peopleFeedback.js";

/**
 * What people did with an AI Employee's work, turned into something it reads
 * again.
 *
 * Until now a person's verdict reached the employee as one journal line —
 * "a teammate dismissed the decision without choosing" — that fell out of its
 * briefing after a week and never said why. The employee asked the same kind
 * of question again on the next Run, and wrote the next email the way the last
 * one was rewritten. So a verdict with a reason now does two things:
 *
 *  - **The journal says why**, in the person's words where they gave some.
 *  - **The Routine learns it.** When the work came from a Routine Run, the
 *    verdict becomes a Lesson on that Routine (`RunLesson`, the same rows a bad
 *    Run's retrospective writes), which its next Runs read in their brief
 *    (`runLessons.ts`, `composeLessonsBlock`). The advice is fixed per reason,
 *    so a person's click never turns into words the model made up.
 *
 * A verdict is guidance, never authority: a Lesson is advice in the next brief
 * and changes no Grant, Policy or gate.
 */

const LESSON_TEXT_CHARS = 600;

const DISMISS_ADVICE: Record<DismissReason, string> = {
  already_done:
    "Before asking a person anything, check it is still open at the source: the newest messages with those people (replies your company sent from another thread count), e-signature notices (find_signature_notices) and the record itself.",
  not_worth_asking:
    "Handle choices like this within your own authority: take the reversible step, record your assumption in the Workstream, and keep the Decision stack for what only a person can decide.",
  wrong_facts:
    "Verify each fact at its source right before you state it; your notes, earlier posts and staged drafts may be out of date.",
  duplicate:
    "Check the Decisions already waiting and recently answered before asking, and fold new facts into the question already asked.",
  other: "Read the person's note on this question and adjust before asking anything like it again.",
};

const DISCARD_ADVICE: Record<DiscardReason, string> = {
  already_answered:
    "Before preparing a reply, read the whole thread for a reply your company already sent, including one sent from someone's own mail client.",
  not_needed:
    "Prepare an email only when the thread needs one from the company; don't draft for threads that are finished or informational.",
  wrong_facts:
    "Check every fact in an email against the source records before proposing it; a person had to discard one that got the facts wrong.",
  wrong_tone: "Match the company's tone in emails: shorter, plainer and warmer than your discarded draft.",
  other: "Read the person's note on the discarded email and adjust before preparing the next one.",
};

function clip(value: string, chars: number): string {
  const text = value.replace(/\s+/g, " ").trim();
  return text.length > chars ? `${text.slice(0, chars - 1)}…` : text;
}

/** "Already done: they signed it yesterday" — the stored note for a dismissal with a reason. */
export function dismissalNote(reason: DismissReason | null | undefined, note: string | null): string | null {
  if (!reason) return note;
  const label = DISMISS_REASON_LABELS[reason];
  return note ? `${label}: ${note}` : label;
}

/** The same for a discarded email review. */
export function discardNote(reason: DiscardReason | null | undefined, note: string | null): string | null {
  if (!reason) return note;
  const label = DISCARD_REASON_LABELS[reason];
  return note ? `${label}: ${note}` : label;
}

/**
 * A Lesson on the Routine the work came from. Nothing without a Routine Run to
 * hang it on: a chat or a handover has no next brief to read it.
 */
export async function lessonFromPeople(args: {
  companyId: string;
  employeeId: string;
  routineId: string | null;
  runId: string | null;
  cause: string;
  advice: string;
}): Promise<RunLesson | null> {
  if (!args.routineId || !args.runId) return null;
  try {
    const repo = AppDataSource.getRepository(RunLesson);
    return await repo.save(
      repo.create({
        companyId: args.companyId,
        employeeId: args.employeeId,
        routineId: args.routineId,
        runId: args.runId,
        cause: clip(args.cause, LESSON_TEXT_CHARS),
        advice: clip(args.advice, LESSON_TEXT_CHARS),
      }),
    );
  } catch (error) {
    // The person's verdict is already durable on its own row; a lost Lesson
    // costs only the advice.
    // eslint-disable-next-line no-console
    console.warn("[feedback] lesson write failed", error);
    return null;
  }
}

/** The Lesson a dismissal with a reason leaves on its Routine. */
export function dismissalLesson(args: {
  title: string;
  reason: DismissReason;
  note: string | null;
}): { cause: string; advice: string } {
  const label = DISMISS_REASON_LABELS[args.reason].toLowerCase();
  return {
    cause: `A person dismissed your question "${clip(args.title, 160)}" as ${label}${
      args.note ? ` ("${clip(args.note, 200)}")` : ""
    }`,
    advice: DISMISS_ADVICE[args.reason],
  };
}

/** The Lesson a discarded email with a reason leaves on its Routine. */
export function discardLesson(args: {
  subject: string;
  reason: DiscardReason;
  note: string | null;
}): { cause: string; advice: string } {
  const label = DISCARD_REASON_LABELS[args.reason].toLowerCase();
  return {
    cause: `A person discarded your email "${clip(args.subject, 160)}" as ${label}${
      args.note ? ` ("${clip(args.note, 200)}")` : ""
    }`,
    advice: DISCARD_ADVICE[args.reason],
  };
}

/**
 * Where a person's edit first changed an email, as "you wrote … / they sent …",
 * or null when the text is the same. Compares sentence by sentence, so a long
 * email yields its first real change rather than a wall of diff.
 */
export function firstEdit(
  original: { subject: string; bodyText: string },
  sent: { subject: string; bodyText: string },
): { wrote: string; sent: string; subjectChanged: boolean } | null {
  const subjectChanged = original.subject.trim() !== sent.subject.trim();
  const sentences = (text: string) =>
    text
      .replace(/\r/g, "")
      .split(/(?<=[.!?])\s+|\n+/)
      .map((part) => part.trim())
      .filter(Boolean);
  const before = sentences(original.bodyText);
  const after = sentences(sent.bodyText);
  let start = 0;
  while (start < before.length && start < after.length && before[start] === after[start]) start++;
  let endBefore = before.length - 1;
  let endAfter = after.length - 1;
  while (endBefore >= start && endAfter >= start && before[endBefore] === after[endAfter]) {
    endBefore--;
    endAfter--;
  }
  const wrote = before.slice(start, endBefore + 1).join(" ");
  const sentText = after.slice(start, endAfter + 1).join(" ");
  if (!wrote && !sentText && !subjectChanged) return null;
  return {
    wrote: clip(wrote || (subjectChanged ? `Subject: ${original.subject}` : ""), 240),
    sent: clip(sentText || (subjectChanged ? `Subject: ${sent.subject}` : ""), 240),
    subjectChanged,
  };
}

/** The Lesson an edited-then-sent email leaves on its Routine. */
export function editLesson(args: {
  subject: string;
  edit: { wrote: string; sent: string };
}): { cause: string; advice: string } {
  return {
    cause: `A person rewrote part of your email "${clip(args.subject, 120)}" before sending it`,
    advice: `Write emails the way they edited this one. You wrote: "${args.edit.wrote || "(nothing)"}" — they sent: "${args.edit.sent || "(removed)"}".`,
  };
}
