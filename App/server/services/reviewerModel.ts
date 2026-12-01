import { AppDataSource } from "../db/datasource.js";
import { AIModel } from "../db/entities/AIModel.js";
import { Company } from "../db/entities/Company.js";
import { subscriptionModelBusy } from "./codexSubscription.js";
import { isModelAvailable } from "./modelAvailability.js";
import { getActiveModel } from "./models.js";
import { isModelConnected } from "./providers.js";

/**
 * The Reviewer: the AI Model that checks what AI Employees tell people.
 *
 * Every check used to run on the employee's own model. A company that puts a
 * small open model on a busy employee — reasonable for the legwork of reading
 * and filing — then had that same model screen its own questions and grade its
 * own Runs, so a misreading went out with a second opinion from the brain that
 * made it. Judgment is the cheap part to buy: a check is one short, focused
 * turn, while the work around it is hundreds of steps. So the checks run on the
 * Reviewer:
 *
 *  - the screen on a new Decision (`decisionScreening.ts`),
 *  - the review of an employee's channel post before it lands
 *    (`channelPostReview.ts`),
 *  - the grade of a finished Run and the Lesson it may leave
 *    (`runGrading.ts`, `runLessons.ts`).
 *
 * Which model: the one an owner or admin picked (`Company.reviewerModelId`),
 * or, by default, the most capable model the company has connected, ranked by
 * {@link reviewerStrength}. A pick that is disconnected or unavailable right
 * now falls back the same way, and with no usable company model the asking
 * employee's own active model checks, exactly as before. Every check fails
 * open on top of this, so a missing Reviewer never holds anyone's work.
 *
 * The Reviewer reads what the employee wrote and the evidence the server
 * gathered for it, which is company data already flowing to the company's own
 * connected models; it gets no tools beyond its one submission tool.
 */

export type ReviewerSource = "chosen" | "automatic" | "employee";

export type ResolvedReviewer = { model: AIModel; source: ReviewerSource };

/**
 * A rough capability rank for picking a Reviewer automatically. Frontier
 * families rank by their published tiers; an endpoint we cannot identify ranks
 * low, a little higher when its name says it is large. It only orders the
 * company's own connected models, so it needs to be right about the ends, not
 * precise in the middle.
 */
export function reviewerStrength(model: Pick<AIModel, "provider" | "model" | "authMode">): number {
  const id = model.model.toLowerCase();
  let score: number;
  if (model.provider === "anthropic") {
    score = /opus/.test(id) ? 100 : /sonnet/.test(id) ? 85 : /haiku/.test(id) ? 55 : 70;
  } else if (model.provider === "openai") {
    if (/(mini|nano)/.test(id)) score = 55;
    else if (/gpt-5|\bo3\b|\bo1\b/.test(id)) score = 90;
    else if (/gpt-4\.1|gpt-4o/.test(id)) score = 70;
    else score = 60;
  } else {
    const params = /(\d+(?:\.\d+)?)\s*b\b/.exec(id.replace(/[-_]/g, " "));
    const billions = params ? Number.parseFloat(params[1]) : 0;
    score = billions >= 200 ? 60 : billions >= 65 ? 50 : 40;
  }
  // A subscription model serializes every turn on one lock, usually held by
  // the very work being checked.
  return model.authMode === "subscription" ? score - 5 : score;
}

function usable(model: AIModel | null | undefined): model is AIModel {
  if (!model || !isModelConnected(model)) return false;
  if (model.authMode === "subscription" && subscriptionModelBusy(model.id)) return false;
  try {
    return isModelAvailable(model);
  } catch {
    return true;
  }
}

/** The company's most capable usable model, or null. */
export async function automaticReviewerModel(companyId: string): Promise<AIModel | null> {
  const models = await AppDataSource.getRepository(AIModel).find({ where: { companyId } });
  const candidates = models
    .filter(usable)
    .sort(
      (a, b) =>
        reviewerStrength(b) - reviewerStrength(a) ||
        b.createdAt.getTime() - a.createdAt.getTime() ||
        a.id.localeCompare(b.id),
    );
  return candidates[0] ?? null;
}

/**
 * The model that should check an employee's output right now: the company's
 * chosen Reviewer, else the automatic pick, else the employee's own active
 * model. Null when none of them can answer.
 */
export async function resolveReviewerModel(
  companyId: string,
  options: { employeeId?: string | null } = {},
): Promise<ResolvedReviewer | null> {
  const company = await AppDataSource.getRepository(Company).findOne({
    where: { id: companyId },
    select: { id: true, reviewerModelId: true },
  });
  if (company?.reviewerModelId) {
    const chosen = await AppDataSource.getRepository(AIModel).findOneBy({
      id: company.reviewerModelId,
      companyId,
    });
    if (usable(chosen)) return { model: chosen, source: "chosen" };
  }
  const automatic = await automaticReviewerModel(companyId);
  if (automatic) return { model: automatic, source: "automatic" };
  if (options.employeeId) {
    const own = await getActiveModel(options.employeeId).catch(() => null);
    if (usable(own)) return { model: own, source: "employee" };
  }
  return null;
}

/**
 * Set or clear the company's Reviewer. The model must be one of the company's
 * own; null returns to automatic.
 */
export async function setReviewerModel(companyId: string, modelId: string | null): Promise<void> {
  if (modelId) {
    const model = await AppDataSource.getRepository(AIModel).findOneBy({ id: modelId, companyId });
    if (!model) throw new ReviewerModelError("That AI Model is not one of this company's.");
  }
  await AppDataSource.getRepository(Company).update({ id: companyId }, { reviewerModelId: modelId });
}

export class ReviewerModelError extends Error {}

export type ReviewerSettings = {
  /** The model an owner or admin picked, or null for automatic. */
  chosenModelId: string | null;
  /** What automatic would pick right now. */
  automaticModelId: string | null;
  /** The model that checks right now, and why it is that one. */
  effectiveModelId: string | null;
  source: Exclude<ReviewerSource, "employee"> | null;
};

/** What Settings → AI Models shows about the Reviewer. */
export async function reviewerSettings(companyId: string): Promise<ReviewerSettings> {
  const company = await AppDataSource.getRepository(Company).findOne({
    where: { id: companyId },
    select: { id: true, reviewerModelId: true },
  });
  const [automatic, effective] = await Promise.all([
    automaticReviewerModel(companyId),
    resolveReviewerModel(companyId),
  ]);
  return {
    chosenModelId: company?.reviewerModelId ?? null,
    automaticModelId: automatic?.id ?? null,
    effectiveModelId: effective?.model.id ?? null,
    source: effective && effective.source !== "employee" ? effective.source : null,
  };
}
