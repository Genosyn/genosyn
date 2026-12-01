/**
 * Why a person turned down an AI Employee's output, in words the employee can
 * learn from (`services/peopleFeedback.ts`). A one-click reason on Dismiss and
 * Discard is the difference between "a teammate dismissed it" — which teaches
 * nothing — and "already done", which says exactly what to check next time.
 */

/** Why a person dismissed a Decision. */
export const DISMISS_REASONS = [
  "already_done",
  "not_worth_asking",
  "wrong_facts",
  "duplicate",
  "other",
] as const;
export type DismissReason = (typeof DISMISS_REASONS)[number];

export const DISMISS_REASON_LABELS: Record<DismissReason, string> = {
  already_done: "Already done",
  not_worth_asking: "Not worth asking",
  wrong_facts: "Wrong facts",
  duplicate: "Duplicate",
  other: "Other",
};

/** Why a person discarded an email an AI Employee prepared. */
export const DISCARD_REASONS = [
  "already_answered",
  "not_needed",
  "wrong_facts",
  "wrong_tone",
  "other",
] as const;
export type DiscardReason = (typeof DISCARD_REASONS)[number];

export const DISCARD_REASON_LABELS: Record<DiscardReason, string> = {
  already_answered: "Already answered",
  not_needed: "Not needed",
  wrong_facts: "Wrong facts",
  wrong_tone: "Wrong tone",
  other: "Other",
};
