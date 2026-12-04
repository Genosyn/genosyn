import { runHarnessTurn } from "./harness/turn.js";

/**
 * Shared execution boundary for employee turns and AI Model connection checks:
 * Genosyn's own harness, in this process, for every API-key and custom AI
 * Model. ChatGPT-subscription models run through the official Codex
 * app-server instead (`codexRuntime.ts`).
 */
export const agentRuntime = { run: runHarnessTurn };
