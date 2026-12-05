import type { AgentTool } from "../types.js";
import { bashTool } from "./codingBash.js";
import { editFileTool, listDirTool, readFileTool, writeFileTool } from "./codingFiles.js";
import { globTool, grepTool } from "./codingSearch.js";
import type { CodingToolContext } from "./codingShared.js";

/**
 * Genosyn's coding tools — a shell, file reads and edits, and search — offered
 * through the turn's registry to both runtimes: Genosyn's harness for every AI
 * Model, and the official Codex app-server for a subscription on a Business or
 * Enterprise access token.
 */

export type { CodingToolContext } from "./codingShared.js";

/** Names used by callers that validate availability without building tools. */
export const CODING_TOOL_NAMES = [
  "bash",
  "read_file",
  "write_file",
  "edit_file",
  "list_dir",
  "glob",
  "grep",
] as const;

export function codingTools(ctx: CodingToolContext): AgentTool[] {
  return [
    bashTool(ctx),
    readFileTool(ctx),
    writeFileTool(ctx),
    editFileTool(ctx),
    listDirTool(ctx),
    globTool(ctx),
    grepTool(ctx),
  ];
}
