import { randomUUID } from "node:crypto";
import {
  parseArguments,
  type AdapterReply,
  type HarnessMessage,
  type ModelAdapter,
  type UserPart,
} from "./conversation.js";
import { streamedModelError } from "./requestError.js";
import { eventJson, streamFromProxy } from "./transport.js";

type Block = Record<string, unknown>;

const EPHEMERAL = { type: "ephemeral" } as const;

/**
 * An Anthropic (Claude) AI Model, through the Messages API.
 *
 * The prompt is cached the way Claude Code caches it — the system prompt, the
 * tool list, and the end of the two latest messages — so a long Run re-reads
 * its working context at the cached price. A reply's content blocks go back
 * exactly as they came on the next request: Claude requires its signed
 * thinking to accompany the tool calls it led to, and refuses that thinking
 * once anything sent before it has changed (`compaction.ts`).
 */
export const anthropicMessages: ModelAdapter = async (request) => {
  const thinking = wireThinking(request.thinking.thinking);
  const budget =
    thinking && thinking.type === "enabled" && typeof thinking.budget_tokens === "number"
      ? thinking.budget_tokens
      : 0;
  const effort = request.thinking.effort;
  const events = await streamFromProxy(
    request,
    "/messages",
    { "x-api-key": request.token, "anthropic-version": "2023-06-01" },
    {
      model: request.modelId,
      // Anthropic requires a ceiling; a thinking budget comes on top of the reply's.
      max_tokens: (request.maxOutputTokens ?? 8192) + budget,
      system: [{ type: "text", text: request.system, cache_control: EPHEMERAL }],
      messages: anthropicMessagesFor(request.messages),
      ...(request.tools.length
        ? {
            tools: request.tools.map((tool, index) => ({
              name: tool.name,
              description: tool.description,
              input_schema: tool.parameters,
              ...(index === request.tools.length - 1 ? { cache_control: EPHEMERAL } : {}),
            })),
            tool_choice: { type: request.toolChoice },
          }
        : {}),
      stream: true,
      ...(thinking ? { thinking } : {}),
      ...(typeof effort === "string" ? { output_config: { effort } } : {}),
    },
  );
  const blocks: Block[] = [];
  const inputs = new Map<number, string>();
  const reasoningIds = new Map<number, string>();
  let input = 0;
  let output = 0;
  let stopReason: string | null = null;
  for await (const event of events) {
    const data = eventJson(event.data);
    if (!data) continue;
    const type = data.type ?? event.event;
    if (type === "error") throw streamedModelError(event.data);
    if (type === "message_start") {
      const usage = ((data.message as Block | undefined)?.usage ?? {}) as Record<string, unknown>;
      input =
        num(usage.input_tokens) +
        num(usage.cache_creation_input_tokens) +
        num(usage.cache_read_input_tokens);
      output = num(usage.output_tokens);
    } else if (type === "content_block_start") {
      const index = num(data.index);
      const block = { ...((data.content_block ?? {}) as Block) };
      blocks[index] = block;
      if (block.type === "tool_use") inputs.set(index, "");
      if (block.type === "thinking") reasoningIds.set(index, randomUUID());
    } else if (type === "content_block_delta") {
      const index = num(data.index);
      const block = blocks[index];
      const delta = (data.delta ?? {}) as Block;
      if (!block) continue;
      if (delta.type === "text_delta" && typeof delta.text === "string") {
        block.text = `${typeof block.text === "string" ? block.text : ""}${delta.text}`;
        request.sink.text(delta.text);
      } else if (delta.type === "thinking_delta" && typeof delta.thinking === "string") {
        block.thinking = `${typeof block.thinking === "string" ? block.thinking : ""}${delta.thinking}`;
        request.sink.reasoning(delta.thinking, reasoningIds.get(index) ?? String(index));
      } else if (delta.type === "signature_delta" && typeof delta.signature === "string") {
        block.signature = `${typeof block.signature === "string" ? block.signature : ""}${delta.signature}`;
      } else if (delta.type === "input_json_delta" && typeof delta.partial_json === "string") {
        inputs.set(index, (inputs.get(index) ?? "") + delta.partial_json);
      }
    } else if (type === "content_block_stop") {
      const index = num(data.index);
      const block = blocks[index];
      if (block?.type === "thinking") request.sink.reasoningEnd(reasoningIds.get(index) ?? String(index));
      if (block?.type === "tool_use") block.input = parseArguments(inputs.get(index) ?? "") ?? {};
    } else if (type === "message_delta") {
      const delta = (data.delta ?? {}) as Block;
      if (typeof delta.stop_reason === "string") stopReason = delta.stop_reason;
      const usage = (data.usage ?? {}) as Record<string, unknown>;
      if (typeof usage.output_tokens === "number") output = usage.output_tokens;
      if (typeof usage.input_tokens === "number")
        input =
          usage.input_tokens +
          num(usage.cache_creation_input_tokens) +
          num(usage.cache_read_input_tokens);
    } else if (type === "message_stop") break;
  }
  // Claude refuses an empty text block, and a reply can end on one.
  const content = blocks.filter(
    (block) => block && !(block.type === "text" && !String(block.text ?? "")),
  );
  const reply: AdapterReply = {
    text: content
      .filter((block) => block.type === "text")
      .map((block) => String(block.text ?? ""))
      .join(""),
    calls: content
      .filter((block) => block.type === "tool_use")
      .map((block, index) => ({
        id: typeof block.id === "string" ? block.id : `toolu_${index}`,
        name: String(block.name ?? ""),
        arguments: inputs.get(blocks.indexOf(block)) || JSON.stringify(block.input ?? {}),
      })),
    stop:
      stopReason === "tool_use"
        ? "tool_calls"
        : stopReason === "max_tokens"
          ? "length"
          : stopReason === "end_turn" || stopReason === "stop_sequence" || stopReason === null
            ? "end_turn"
            : "other",
    usage: { input, output },
    replay: content,
  };
  return reply;
};

/** Thinking as the Messages API takes it; the options use the AI SDK's spelling. */
function wireThinking(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== "object") return null;
  const { budgetTokens, ...rest } = value as Record<string, unknown>;
  return typeof budgetTokens === "number" ? { ...rest, budget_tokens: budgetTokens } : rest;
}

function anthropicMessagesFor(messages: HarnessMessage[]): Array<{ role: string; content: Block[] }> {
  const out: Array<{ role: string; content: Block[] }> = [];
  for (const message of messages) {
    if (message.role === "user") out.push({ role: "user", content: userBlocks(message.parts) });
    else if (message.role === "assistant") {
      const replayed = Array.isArray(message.replay) ? (message.replay as Block[]) : null;
      out.push({
        role: "assistant",
        content: replayed?.length
          ? replayed.map((block) => ({ ...block }))
          : [
              ...(message.text ? [{ type: "text", text: message.text }] : []),
              ...message.calls.map((call) => ({
                type: "tool_use",
                id: call.id,
                name: call.name,
                input: parseArguments(call.arguments) ?? {},
              })),
            ],
      });
      if (out.at(-1)!.content.length === 0) out.at(-1)!.content.push({ type: "text", text: "…" });
    } else {
      out.push({
        role: "user",
        content: message.results.map((result) => ({
          type: "tool_result",
          tool_use_id: result.callId,
          content: [
            { type: "text", text: result.content || "(no output)" },
            ...result.images.map((img) => imageBlock(img.mimeType, img.data)),
          ],
          ...(result.isError ? { is_error: true } : {}),
        })),
      });
    }
  }
  // Cache everything up to the end of the two latest messages.
  for (const message of out.slice(-2)) {
    const last = [...message.content]
      .reverse()
      .find((block) => block.type !== "thinking" && block.type !== "redacted_thinking");
    if (last) last.cache_control = EPHEMERAL;
  }
  return out;
}

function userBlocks(parts: UserPart[]): Block[] {
  const blocks = parts
    .filter((part) => part.type !== "text" || part.text.trim())
    .map((part) =>
      part.type === "text" ? { type: "text", text: part.text } : imageBlock(part.mimeType, part.data),
    );
  return blocks.length > 0 ? blocks : [{ type: "text", text: "…" }];
}

function imageBlock(mimeType: string, data: string): Block {
  return { type: "image", source: { type: "base64", media_type: mimeType, data } };
}

function num(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}
