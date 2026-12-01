import React from "react";
import { Link } from "react-router-dom";
import { BookMarked, FileSignature, Mail, MailCheck } from "lucide-react";
import type {
  Company,
  DecisionRelatedActivity,
  DecisionRelatedEnvelope,
  DecisionRelatedFacts,
  DecisionRelatedThread,
} from "../../lib/api";
import { Badge, type BadgeTone } from "../ui/Badge";
import { formatRelative } from "./relative";

/**
 * What the mailbox says about the people a waiting Decision names.
 *
 * A question is written from one reading of the mailbox, and the world moves:
 * the owner answers from Gmail in another thread, the buyer's DocuSign
 * completes. The server finds that activity (`decisionRelatedActivity.ts`); the
 * card says so in one line before anyone answers, and Details lists it with
 * links into Mail. What colleagues recorded about the accounts it names
 * (`accountFacts.ts`) sits beside it. It is evidence only — the question stays
 * until a person answers or dismisses it.
 */

const ENDED = new Set(["completed", "declined", "voided"]);

const STATUS_TONE: Record<DecisionRelatedEnvelope["status"], BadgeTone> = {
  requested: "neutral",
  reminder: "warning",
  signed: "info",
  completed: "success",
  declined: "danger",
  voided: "danger",
};

function threadLink(company: Company, threadId: string, accountId: string): string {
  return `/c/${company.slug}/mail/t/${encodeURIComponent(threadId)}?${new URLSearchParams({
    account: accountId,
  })}`;
}

function documentName(envelope: DecisionRelatedEnvelope): string {
  return envelope.document ? `“${envelope.document}”` : "a document";
}

function threadWho(thread: DecisionRelatedThread): string {
  if (!thread.lastFrom) return "";
  if (thread.lastFrom.side === "us") return "your company replied";
  return `${thread.lastFrom.name || thread.lastFrom.address} wrote`;
}

function accountLink(company: Company, accountId: string): string {
  return `/c/${company.slug}/revenue/accounts/${encodeURIComponent(accountId)}`;
}

/** The newest fact on the accounts a question names, preferring one recorded since. */
function newestFact(activity: DecisionRelatedActivity) {
  const facts = (activity.accountFacts ?? []).flatMap((sheet) =>
    sheet.facts.map((fact) => ({ ...fact, account: sheet.account })),
  );
  facts.sort(
    (a, b) =>
      Number(b.afterAsked) - Number(a.afterAsked) || b.recordedAt.localeCompare(a.recordedAt),
  );
  return facts[0] ?? null;
}

/**
 * The one line under a pending question: the most telling thing that happened.
 * An ended envelope first (it can settle a signing question outright), then mail
 * since the question was asked, then what colleagues recorded about the account.
 * Nothing when nothing needs a look.
 */
export function DecisionActivityNotice({
  activity,
  onShow,
}: {
  activity: DecisionRelatedActivity | null | undefined;
  onShow: () => void;
}) {
  if (!activity) return null;
  const fact = newestFact(activity);
  if (!activity.attention && !fact) return null;
  const ended = activity.signatures.find((envelope) => ENDED.has(envelope.status));
  const since = activity.threads.filter((thread) => thread.afterAsked);
  const signed = activity.signatures.find((envelope) => envelope.afterAsked);
  let text: string;
  let Icon = MailCheck;
  if (ended) {
    text = `${ended.providerLabel}: ${documentName(ended)} ${ended.statusLabel}${
      ended.at ? `, ${formatRelative(ended.at)}` : ""
    }.`;
  } else if (since.length > 0) {
    const first = since[0];
    const who = threadWho(first);
    text = `New mail since this was asked: “${first.subject || "(no subject)"}”${who ? `, ${who}` : ""}${
      first.lastMessageAt ? ` ${formatRelative(first.lastMessageAt)}` : ""
    }${since.length > 1 ? ` and ${since.length - 1} more` : ""}.`;
  } else if (signed) {
    text = `${signed.providerLabel}: ${documentName(signed)} ${signed.statusLabel} since this was asked.`;
  } else if (fact) {
    Icon = BookMarked;
    text = `${fact.afterAsked ? "Recorded since this was asked" : "Known"} about ${fact.account}: ${fact.subject} — ${fact.fact} (as of ${fact.asOf}).`;
  } else {
    return null;
  }
  if (ended) Icon = FileSignature;
  // News since the question was asked asks for a look; a fact recorded
  // before it is context, so it reads quieter.
  const urgent = activity.attention;
  return (
    <p
      data-decision-activity
      className={`mt-1.5 flex min-w-0 items-start gap-1.5 text-sm leading-snug ${
        urgent ? "text-amber-700 dark:text-amber-300" : "text-slate-600 dark:text-slate-300"
      }`}
    >
      <Icon size={14} aria-hidden="true" className="mt-0.5 shrink-0" />
      <span className="min-w-0 break-words">
        {text}{" "}
        <button
          type="button"
          onClick={onShow}
          className={`touch-target relative font-medium underline underline-offset-2 focus-visible:outline-focus ${
            urgent
              ? "decoration-amber-400 hover:text-amber-900 dark:hover:text-amber-100"
              : "decoration-slate-400 hover:text-slate-900 dark:hover:text-slate-100"
          }`}
        >
          {urgent ? "Check before answering" : "See what’s known"}
        </button>
      </span>
    </p>
  );
}

/** Details' list: every envelope and thread found, newest first, each a link into Mail. */
export function DecisionActivityList({
  company,
  activity,
}: {
  company: Company;
  activity: DecisionRelatedActivity;
}) {
  return (
    <div className="space-y-2" data-decision-activity-list>
      <p className="text-xs text-slate-500 dark:text-slate-400">
        Found in the company mailbox for {activity.parties.join(", ")}. It may settle the question;
        it never answers it for you.
      </p>
      <ul className="space-y-1.5">
        {activity.signatures.map((envelope) => (
          <li
            key={`${envelope.threadId}-${envelope.document}`}
            className="flex min-w-0 flex-wrap items-center gap-1.5"
          >
            <FileSignature size={13} aria-hidden="true" className="shrink-0 text-slate-400" />
            <Link
              to={threadLink(company, envelope.threadId, envelope.accountId)}
              className="min-w-0 break-words font-medium text-slate-900 hover:underline dark:text-slate-100"
            >
              {envelope.providerLabel}: {documentName(envelope)}
            </Link>
            <Badge tone={STATUS_TONE[envelope.status]}>{envelope.statusLabel}</Badge>
            <span className="text-xs text-slate-500 dark:text-slate-400">
              {envelope.at ? formatRelative(envelope.at) : ""}
              {envelope.afterAsked ? " · since asked" : ""}
            </span>
          </li>
        ))}
        {activity.threads.map((thread) => (
          <li key={thread.threadId} className="flex min-w-0 flex-wrap items-center gap-1.5">
            <Mail size={13} aria-hidden="true" className="shrink-0 text-slate-400" />
            <Link
              to={threadLink(company, thread.threadId, thread.accountId)}
              className="min-w-0 break-words font-medium text-slate-900 hover:underline dark:text-slate-100"
            >
              {thread.subject || "(no subject)"}
            </Link>
            <span className="text-xs text-slate-500 dark:text-slate-400">
              {threadWho(thread)}
              {thread.lastMessageAt ? ` ${formatRelative(thread.lastMessageAt)}` : ""}
              {thread.afterAsked ? " · since asked" : ""}
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

/**
 * Details' list of what colleagues recorded about the accounts a question
 * names: each fact with its date and source, each account a link to its page.
 */
export function DecisionAccountFacts({
  company,
  sheets,
}: {
  company: Company;
  sheets: DecisionRelatedFacts[];
}) {
  return (
    <div className="space-y-3" data-decision-account-facts>
      <p className="text-xs text-slate-500 dark:text-slate-400">
        Dated, sourced facts colleagues and AI Employees recorded. They may settle the question;
        they never answer it for you.
      </p>
      {sheets.map((sheet) => (
        <div key={sheet.accountId} className="min-w-0">
          <Link
            to={accountLink(company, sheet.accountId)}
            className="break-words text-sm font-medium text-slate-900 hover:underline dark:text-slate-100"
          >
            {sheet.account}
          </Link>
          <ul className="mt-1 space-y-1.5">
            {sheet.facts.map((fact) => (
              <li key={`${fact.subject}-${fact.recordedAt}`} className="flex min-w-0 gap-1.5">
                <BookMarked size={13} aria-hidden="true" className="mt-0.5 shrink-0 text-slate-400" />
                <span className="min-w-0 break-words">
                  <span className="font-medium text-slate-900 dark:text-slate-100">{fact.subject}</span>
                  <span className="text-slate-700 dark:text-slate-300"> — {fact.fact}</span>
                  <span className="block text-xs text-slate-500 dark:text-slate-400">
                    As of {fact.asOf} · {fact.source} · {fact.recordedBy}
                    {fact.afterAsked ? " · since asked" : ""}
                  </span>
                </span>
              </li>
            ))}
          </ul>
          {sheet.more > 0 && (
            <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
              {sheet.more} more on the account’s page.
            </p>
          )}
        </div>
      ))}
    </div>
  );
}
