/**
 * The most characters of one tool result a turn sends the AI Model, in the
 * harness and through the Codex access-token adapter: about 15% of a known
 * context window (four characters a token), between 8,000 and 60,000.
 */
export const TOOL_RESULT_CAP_DEFAULT = 60_000;

export function toolResultCap(contextWindow: number | null): number {
  if (!contextWindow) return TOOL_RESULT_CAP_DEFAULT;
  return Math.max(8_000, Math.min(TOOL_RESULT_CAP_DEFAULT, Math.floor(contextWindow * 0.15 * 4)));
}
