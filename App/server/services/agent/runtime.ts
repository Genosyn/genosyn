import { runHarnessTurn } from "./harness/turn.js";

/**
 * Shared execution boundary for employee turns and AI Model connection checks:
 * Genosyn's own harness, in this process, for every AI Model — API-key, custom
 * endpoint, and a ChatGPT sign-in on ChatGPT's Codex backend. Only a
 * subscription on a Business or Enterprise access token runs through the
 * official Codex app-server instead (`codexRuntime.ts`).
 */
export const agentRuntime = { run: runHarnessTurn };
