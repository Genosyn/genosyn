import { createHash } from "node:crypto";
import type { Agent } from "undici";
import type { AgentMessage, ToolResultImage } from "../types.js";

/**
 * One turn's conversation as Genosyn's harness keeps it, the same for every
 * provider. Each model adapter (`chatCompletions.ts`, `anthropicMessages.ts`,
 * `openaiResponses.ts`) writes it in its provider's wire format and reads the
 * provider's stream back into it.
 */
export type HarnessMessage =
  | { role: "user"; parts: UserPart[] }
  | {
      role: "assistant";
      text: string;
      calls: ToolCall[];
      /**
       * The provider's own record of this reply, sent back as it came on the
       * next request: Claude's signed thinking blocks, OpenAI's encrypted
       * reasoning items, a self-hosted server's reasoning. Only the adapter
       * that wrote it reads it.
       */
      replay?: unknown;
    }
  | { role: "tool"; results: ToolOutcome[] };

export type UserPart = { type: "text"; text: string } | ({ type: "image" } & ToolResultImage);

/** A tool call as the model made it; `arguments` is the JSON text it wrote. */
export type ToolCall = { id: string; name: string; arguments: string };

/** What one tool call came back with, as the model is shown it. */
export type ToolOutcome = {
  callId: string;
  name: string;
  content: string;
  isError: boolean;
  images: ToolResultImage[];
};

/** A tool as a provider is offered it. */
export type WireTool = { name: string; description: string; parameters: Record<string, unknown> };

/** Where a reply's words go as they arrive. */
export type StreamSink = {
  text(delta: string): void;
  reasoning(delta: string, block: string): void;
  reasoningEnd(block: string): void;
};

/** One request to the AI Model, through the turn's model proxy. */
export type AdapterRequest = {
  /** The proxy's address; each adapter adds its provider's path. */
  baseURL: string;
  /** The proxy's per-turn access token, never a provider key. */
  token: string;
  modelId: string;
  system: string;
  messages: HarnessMessage[];
  tools: WireTool[];
  /** "none" asks for words only — a compaction summary — while the tools stay declared. */
  toolChoice: "auto" | "none";
  /** Null leaves the provider's own ceiling. */
  maxOutputTokens: number | null;
  /** The turn's thinking options (`thinkingParams.ts`), which each adapter writes its own way. */
  thinking: Record<string, unknown>;
  /** Ask an OpenAI reasoning model to return its reasoning for the next request. */
  keepReasoning: boolean;
  signal?: AbortSignal;
  dispatcher: Agent;
  sink: StreamSink;
};

/** How a reply ended, in the harness's terms. */
export type ReplyStop = "end_turn" | "tool_calls" | "length" | "other";

export type AdapterReply = {
  text: string;
  calls: ToolCall[];
  stop: ReplyStop;
  /** The whole prompt the provider billed for, and what it wrote. */
  usage: { input: number; output: number } | null;
  replay?: unknown;
};

export type ModelAdapter = (request: AdapterRequest) => Promise<AdapterReply>;

/**
 * The conversation so far as one labelled request: earlier messages are
 * records, never actions to repeat, and the last is the request to work on.
 */
export function historyParts(messages: AgentMessage[]): UserPart[] {
  const parts: UserPart[] = [];
  messages.forEach((message, index) => {
    const current = index === messages.length - 1;
    parts.push({
      type: "text",
      text: current ? "Current request:" : `Conversation history — ${message.role}:`,
    });
    for (const block of message.content) {
      if (block.type === "text") parts.push({ type: "text", text: block.text });
      else if (block.type === "tool_use")
        parts.push({
          type: "text",
          text: `Recorded tool call ${block.name}: ${JSON.stringify(block.input)}`,
        });
      else if (block.type === "tool_result") {
        parts.push({
          type: "text",
          text: `Recorded tool result ${block.toolUseId}${block.isError ? " (failed)" : ""}: ${block.content}`,
        });
        for (const img of block.images ?? []) parts.push({ ...img, type: "image" });
      } else parts.push(block);
    }
  });
  return parts;
}

/**
 * Names a provider accepts for each tool: unique, and within the 64
 * characters OpenAI allows. A longer or repeated name keeps its start and gains
 * a short hash.
 */
export function wireToolNames(names: Iterable<string>): Map<string, string> {
  const mapped = new Map<string, string>();
  const used = new Set<string>();
  for (const name of names) {
    let wire = name;
    let salt = 0;
    while (wire.length > 64 || used.has(wire)) {
      const hash = createHash("sha256").update(`${name}:${salt++}`).digest("hex").slice(0, 12);
      wire = `${name.slice(0, 51)}_${hash}`;
    }
    used.add(wire);
    mapped.set(name, wire);
  }
  return mapped;
}

/** The data URL a provider takes for an image. */
export function dataUrl(image: ToolResultImage): string {
  return `data:${image.mimeType};base64,${image.data}`;
}

/** A tool call's arguments as an object, or null when they are not JSON. */
export function parseArguments(text: string): Record<string, unknown> | null {
  try {
    const parsed: unknown = text.trim() ? JSON.parse(text) : {};
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed))
      return parsed as Record<string, unknown>;
    return { value: parsed };
  } catch {
    return null;
  }
}
