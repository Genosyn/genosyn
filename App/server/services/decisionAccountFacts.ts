import { AppDataSource } from "../db/datasource.js";
import type { AccountFact } from "../db/entities/AccountFact.js";
import type { Decision } from "../db/entities/Decision.js";
import { User } from "../db/entities/User.js";
import type { DismissReason } from "../../shared/peopleFeedback.js";
import { accountsFor, recordAccountFact, ACCOUNT_FACT_BODY_MAX_CHARS } from "./accountFacts.js";
import { decisionParties } from "./decisionRelatedActivity.js";
import { loadCompanySelf } from "./mail/relatedActivity.js";

/**
 * A person's answer to a Decision about one customer, kept on that customer.
 *
 * "Who signs the MSA?" dismissed as "Already done: signed on the 19th" was
 * news about the account, and it reached only the employee that asked. Kept
 * as an Account fact, it reaches every employee that next reads a thread with
 * those people, or asks about them.
 *
 * Only when the question is about exactly one account — found by the people it
 * names and by the account's name in its title — and only an answer that says
 * something about that account: a choice, or a dismissal as already done or as
 * having its facts wrong. A person's word stands over any employee's.
 */

export type DecisionAnswer =
  | { kind: "decided"; option: string; note: string | null }
  | { kind: "dismissed"; reason: DismissReason | null; note: string | null };

function factBody(who: string, answer: DecisionAnswer): string | null {
  if (answer.kind === "decided") {
    return `${who} decided: ${answer.option}.${answer.note ? ` Their note: ${answer.note}` : ""}`;
  }
  if (answer.reason === "already_done") {
    return `Already done, ${who} said when dismissing the question${answer.note ? `: ${answer.note}` : "."}`;
  }
  if (answer.reason === "wrong_facts" && answer.note) {
    return `${who} said the question had its facts wrong: ${answer.note}`;
  }
  return null;
}

function clip(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, max - 1).trimEnd()}…`;
}

export async function factFromDecisionAnswer(args: {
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
  >;
  userId: string;
  answer: DecisionAnswer;
  at?: Date;
}): Promise<AccountFact | null> {
  const user = await AppDataSource.getRepository(User).findOne({
    where: { id: args.userId },
    select: { id: true, name: true, email: true },
  });
  const who = user?.name?.trim() || user?.email || "A teammate";
  const body = factBody(who, args.answer);
  if (!body) return null;
  const { decision } = args;
  let options: Array<{ label: string; detail?: string | null }> = [];
  try {
    const parsed: unknown = JSON.parse(decision.optionsJson || "[]");
    if (Array.isArray(parsed))
      options = parsed.filter(
        (option): option is { label: string; detail?: string | null } =>
          !!option && typeof option === "object" && typeof option.label === "string",
      );
  } catch {
    options = [];
  }
  const parties = await decisionParties(
    {
      title: decision.title,
      summary: decision.summary,
      recommendation: decision.recommendation,
      body: decision.body,
      options,
    },
    decision.mailThreadId,
    await loadCompanySelf(decision.companyId),
  );
  const accounts = await accountsFor({
    companyId: decision.companyId,
    parties,
    text: [decision.title, decision.summary ?? ""].join("\n"),
    limit: 2,
  });
  // Two accounts, or none, and nobody can say which one the answer was about.
  if (accounts.length !== 1) return null;
  const recorded = await recordAccountFact({
    companyId: decision.companyId,
    customerId: accounts[0].id,
    subject: clip(decision.title.trim(), 120),
    fact: clip(body, ACCOUNT_FACT_BODY_MAX_CHARS),
    observedAt: args.at ?? new Date(),
    source: {
      kind: "decision",
      id: decision.id,
      label: clip(`Decision: ${decision.title.trim()}`, 200),
    },
    recordedBy: { userId: args.userId },
  });
  return recorded.status === "recorded" ? recorded.fact : null;
}

/** The same, never failing the answer it follows. */
export async function factFromDecisionAnswerQuietly(
  args: Parameters<typeof factFromDecisionAnswer>[0],
): Promise<void> {
  try {
    await factFromDecisionAnswer(args);
  } catch (error) {
    // eslint-disable-next-line no-console
    console.warn("[decisions] could not keep the answer as an account fact", error);
  }
}
