import { AppDataSource } from "../db/datasource.js";
import type { Decision } from "../db/entities/Decision.js";
import { MailMessage } from "../db/entities/MailMessage.js";
import { messageAddresses } from "./mail/addressIndex.js";
import { esignProviderOf } from "./mail/esignNotices.js";
import {
  addressesInText,
  findEsignEnvelopes,
  findRelatedThreads,
  loadCompanySelf,
  outsidePartiesOf,
  type CompanySelf,
  type EsignEnvelope,
  type MailParty,
  type RelatedThread,
} from "./mail/relatedActivity.js";
import { accountFactsFor, type AccountFactBrief, type AccountFactSheet } from "./accountFacts.js";

/**
 * What happened with the people a Decision is about.
 *
 * A Decision is written from one Run's reading of the mailbox, and that reading
 * can be wrong the day it is written — an answer missed in another thread, a
 * contract signed through DocuSign — or go stale while the question waits. This
 * puts the mailbox's newest evidence beside the question, twice:
 *
 *  - **Before it is stacked**, to the asking employee: `raiseDecision` holds a
 *    question once when there is related activity, so the employee reads it at
 *    the moment it matters. If the question still stands, it asks again.
 *  - **While it waits**, to the person answering: the card shows the same
 *    activity, marked where it happened after the question was asked.
 *
 * Who a Decision is about is read from the addresses it names (its title,
 * summary, recommendation, body and choices) and from its source thread, reduced
 * to outside domains by the same rules as a thread read
 * (`mail/relatedActivity.ts`). A question that names nobody gets nothing.
 *
 * It never answers, cancels or hides anything. A person, or the asking
 * employee, decides what the evidence means.
 */

export type DecisionRelatedThread = RelatedThread & { afterAsked: boolean };
export type DecisionRelatedEnvelope = EsignEnvelope & { afterAsked: boolean };

export type DecisionRelatedFact = AccountFactBrief & { afterAsked: boolean };
export type DecisionRelatedFacts = Omit<AccountFactSheet, "facts"> & {
  facts: DecisionRelatedFact[];
};

export type DecisionRelatedActivity = {
  /** The outside people (domains, or addresses for free mail) the Decision is about. */
  parties: MailParty[];
  signatures: DecisionRelatedEnvelope[];
  threads: DecisionRelatedThread[];
  /**
   * What the company knows about the accounts it names (`accountFacts.ts`),
   * found by those people and by an account's name in the question. Empty for
   * a reader without Revenue access.
   */
  accountFacts: DecisionRelatedFacts[];
  /**
   * True when a person should look before answering: something happened after
   * the question was asked, or an envelope it may be about has ended (completed,
   * declined or voided).
   */
  attention: boolean;
};

/** How far before the question to look for what may already settle it. */
export const DECISION_ACTIVITY_LOOKBACK_MS = 45 * 24 * 60 * 60_000;
/** Before a question is stacked, threads must have moved this recently to matter. */
export const INTAKE_THREAD_WINDOW_MS = 30 * 24 * 60 * 60_000;
const MAX_THREADS = 4;
const MAX_ENVELOPES = 4;
/** Accounts, and current facts on each, beside one question. */
const MAX_FACT_ACCOUNTS = 2;
const MAX_FACTS_PER_ACCOUNT = 6;

type DecisionText = {
  title: string;
  summary?: string | null;
  recommendation?: string | null;
  body?: string | null;
  options?: Array<{ label: string; detail?: string | null }>;
};

/** Addresses on a thread, other than an e-signature service's. */
export async function mailThreadAddresses(
  mailThreadId: string | null | undefined,
): Promise<string[]> {
  if (!mailThreadId) return [];
  const rows = await AppDataSource.getRepository(MailMessage).find({
    where: { threadId: mailThreadId },
    select: { id: true, fromEmail: true, fromName: true, toEmails: true, ccEmails: true },
    take: 200,
  });
  return rows
    .filter((row) => !esignProviderOf(row.fromEmail, row.fromName))
    .flatMap((row) => messageAddresses(row));
}

/** The outside people a question is about. */
export async function decisionParties(
  text: DecisionText,
  mailThreadId: string | null | undefined,
  self: CompanySelf,
): Promise<MailParty[]> {
  const written = addressesInText(
    text.title,
    text.summary,
    text.recommendation,
    text.body,
    ...(text.options ?? []).flatMap((option) => [option.label, option.detail]),
  );
  return outsidePartiesOf([...written, ...(await mailThreadAddresses(mailThreadId))], self);
}

const ENDED = new Set(["completed", "declined", "voided"]);

/**
 * Related activity for a question about `parties`, asked at `askedAt`, in the
 * given mailboxes. Null when there is none, or nobody to look for.
 */
export async function relatedActivityForParties(args: {
  companyId: string;
  accountIds: string[];
  parties: MailParty[];
  self: CompanySelf;
  askedAt: Date;
  /** Only threads that moved after this instant (the intake's recency bar). */
  threadsAfter?: Date | null;
  /** Threads the asker is already working, such as the email it was handed. */
  excludeThreadIds?: string[];
  /**
   * Read the named accounts' facts too, matching an account by name in this
   * text as well as by the parties. Omitted for a reader without Revenue access.
   */
  facts?: { text: string } | null;
}): Promise<DecisionRelatedActivity | null> {
  const mail = args.parties.length > 0 && args.accountIds.length > 0;
  if (!mail && !args.facts) return null;
  const since = new Date(args.askedAt.getTime() - DECISION_ACTIVITY_LOOKBACK_MS);
  const [threads, envelopes, sheets] = await Promise.all([
    mail
      ? findRelatedThreads({
          companyId: args.companyId,
          accountIds: args.accountIds,
          parties: args.parties,
          self: args.self,
          excludeThreadIds: args.excludeThreadIds,
          since,
          after: args.threadsAfter ?? null,
          limit: MAX_THREADS,
        })
      : Promise.resolve([]),
    mail
      ? findEsignEnvelopes({
          companyId: args.companyId,
          accountIds: args.accountIds,
          self: args.self,
          parties: args.parties,
          since,
          limit: MAX_ENVELOPES,
        })
      : Promise.resolve({ envelopes: [] as EsignEnvelope[] }),
    args.facts
      ? accountFactsFor({
          companyId: args.companyId,
          parties: args.parties,
          text: args.facts.text,
          limitAccounts: MAX_FACT_ACCOUNTS,
          perAccount: MAX_FACTS_PER_ACCOUNT,
          // Evidence only: a failed lookup never costs the rest.
        }).catch(() => [] as AccountFactSheet[])
      : Promise.resolve([] as AccountFactSheet[]),
  ]);
  if (threads.length === 0 && envelopes.envelopes.length === 0 && sheets.length === 0)
    return null;
  const asked = args.askedAt.getTime();
  const after = (at: string | null) => at !== null && new Date(at).getTime() > asked;
  const signatures = envelopes.envelopes.map((envelope) => ({
    ...envelope,
    afterAsked: after(envelope.at),
  }));
  const related = threads.map((thread) => ({ ...thread, afterAsked: after(thread.lastMessageAt) }));
  const accountFacts = sheets.map((sheet) => ({
    ...sheet,
    facts: sheet.facts.map((fact) => ({ ...fact, afterAsked: after(fact.recordedAt) })),
  }));
  return {
    parties: args.parties,
    signatures,
    threads: related,
    accountFacts,
    attention:
      signatures.some((envelope) => envelope.afterAsked || ENDED.has(envelope.status)) ||
      related.some((thread) => thread.afterAsked) ||
      accountFacts.some((sheet) => sheet.facts.some((fact) => fact.afterAsked)),
  };
}

/** The words an account is named by in a question: its title and short lines. */
function factText(text: DecisionText): string {
  return [text.title, text.summary ?? "", text.recommendation ?? ""].join("\n");
}

/**
 * For a question about to be stacked: what the asking employee should read
 * first, or null when nothing could settle it. Only two things hold a question:
 * an e-signature envelope with these people, and a thread where the company
 * itself wrote last — the shapes an already-given answer takes. Their own latest
 * message is most likely why the employee is asking, and holding for it would
 * only cost a call. The thread the employee was handed is its own context.
 */
export async function relatedActivityForQuestion(args: {
  companyId: string;
  accountIds: string[];
  text: DecisionText;
  mailThreadId?: string | null;
  /** Whether the asker may read Account facts (Revenue read access). */
  withAccountFacts?: boolean;
  now?: Date;
}): Promise<DecisionRelatedActivity | null> {
  if (args.accountIds.length === 0 && !args.withAccountFacts) return null;
  const self = await loadCompanySelf(args.companyId);
  const parties = await decisionParties(args.text, args.mailThreadId, self);
  const now = args.now ?? new Date();
  const activity = await relatedActivityForParties({
    companyId: args.companyId,
    accountIds: args.accountIds,
    parties,
    self,
    askedAt: now,
    threadsAfter: new Date(now.getTime() - INTAKE_THREAD_WINDOW_MS),
    excludeThreadIds: args.mailThreadId ? [args.mailThreadId] : [],
    facts: args.withAccountFacts ? { text: factText(args.text) } : null,
  });
  if (!activity) return null;
  // What colleagues recorded about the account is the plainest answer of all.
  const settling =
    activity.signatures.length > 0 ||
    activity.threads.some((thread) => thread.lastFrom?.side === "us") ||
    activity.accountFacts.length > 0;
  return settling ? activity : null;
}

// Home and the stack read pending Decisions on every load. The mailbox moves
// slowly next to that, so an answer is reused for a minute.
const CACHE_TTL_MS = 60_000;
const cache = new Map<string, { at: number; value: DecisionRelatedActivity | null }>();
const CACHE_MAX = 500;

/** For a waiting Decision, read by a Member: every mailbox in the company. */
export async function relatedActivityForDecision(
  decision: Pick<
    Decision,
    | "id"
    | "companyId"
    | "title"
    | "summary"
    | "recommendation"
    | "body"
    | "optionsJson"
    | "mailThreadId"
    | "createdAt"
  >,
  args: {
    accountIds: string[];
    self?: CompanySelf;
    now?: Date;
    cacheKey?: string;
    /** False for a reader without Revenue access; Members read Revenue. */
    withAccountFacts?: boolean;
  },
): Promise<DecisionRelatedActivity | null> {
  const key = `${args.cacheKey ?? "members"}:${args.withAccountFacts === false ? "mail" : "facts"}:${decision.id}`;
  const now = (args.now ?? new Date()).getTime();
  const hit = cache.get(key);
  if (hit && now - hit.at < CACHE_TTL_MS) return hit.value;

  let options: Array<{ label: string; detail?: string | null }> = [];
  try {
    const parsed: unknown = JSON.parse(decision.optionsJson || "[]");
    if (Array.isArray(parsed)) {
      options = parsed.filter(
        (option): option is { label: string; detail?: string | null } =>
          !!option && typeof option === "object" && typeof option.label === "string",
      );
    }
  } catch {
    options = [];
  }
  const self = args.self ?? (await loadCompanySelf(decision.companyId));
  const parties = await decisionParties(
    {
      title: decision.title,
      summary: decision.summary,
      recommendation: decision.recommendation,
      body: decision.body,
      options,
    },
    decision.mailThreadId,
    self,
  );
  const value = await relatedActivityForParties({
    companyId: decision.companyId,
    accountIds: args.accountIds,
    parties,
    self,
    askedAt: decision.createdAt,
    facts:
      args.withAccountFacts === false
        ? null
        : { text: factText({ title: decision.title, summary: decision.summary, recommendation: decision.recommendation }) },
  });
  if (cache.size >= CACHE_MAX) {
    const oldest = cache.keys().next().value;
    if (oldest !== undefined) cache.delete(oldest);
  }
  cache.set(key, { at: now, value });
  return value;
}

/** Tests and writes that change the evidence clear the minute's reuse. */
export function clearDecisionActivityCache(): void {
  cache.clear();
}

/**
 * The words an employee reads when its question is held for related activity:
 * the activity itself, and what to do with it.
 */
export function relatedActivityHoldNote(activity: DecisionRelatedActivity): string {
  const parts: string[] = [];
  const ended = activity.signatures.filter((envelope) => ENDED.has(envelope.status));
  if (ended.length > 0) {
    parts.push(
      `E-signature notices show ${ended
        .map((envelope) => `"${envelope.document || "a document"}" ${envelope.statusLabel}`)
        .join("; ")}.`,
    );
  }
  const ours = activity.threads.filter((thread) => thread.lastFrom?.side === "us");
  if (ours.length > 0) {
    parts.push(
      `Your company wrote last on ${ours.length === 1 ? "a thread" : `${ours.length} threads`} with these people.`,
    );
  }
  const facts = activity.accountFacts.reduce((count, sheet) => count + sheet.facts.length, 0);
  const mail = activity.signatures.length > 0 || activity.threads.length > 0;
  return [
    (mail
      ? "Nothing was stacked yet. The mailbox has recent activity with the people this question names" +
        (parts.length > 0 ? `: ${parts.join(" ")}` : ".") +
        " Read it (get_mail_thread with each threadId) before asking a person: it may already answer the question — a reply sent from another thread, a document already signed."
      : "Nothing was stacked yet.") +
      (facts > 0
        ? ` Colleagues recorded ${facts === 1 ? "a fact" : `${facts} facts`} about ${activity.accountFacts.map((sheet) => sheet.account).join(" and ")} (accountFacts): read them first — a fact may already answer the question.`
        : ""),
    "If it settles the question, don't ask: correct your Workstream and notes, and stop. If the question still stands, call request_decision again with the same question and relatedActivityChecked: true, and say in the body what you checked.",
  ].join(" ");
}
