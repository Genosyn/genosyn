import { randomUUID } from "node:crypto";
import {
  dataUrl,
  type AdapterReply,
  type HarnessMessage,
  type ModelAdapter,
  type ToolCall,
  type UserPart,
} from "./conversation.js";
import { streamedModelError } from "./requestError.js";
import { eventJson, streamFromProxy } from "./transport.js";

/**
 * A custom AI Model: any server that speaks OpenAI's chat completions —
 * vLLM, Ollama, llama.cpp, LM Studio, a gateway.
 *
 * Its reasoning arrives as `reasoning_content` (or, on newer servers,
 * `reasoning`). A reply that called tools sends that reasoning back with the
 * calls, which a thinking model such as DeepSeek's requires and other servers
 * ignore.
 */
export const chatCompletions: ModelAdapter = async (request) => {
  const effort = request.thinking.reasoningEffort;
  const events = await streamFromProxy(
    request,
    "/chat/completions",
    { Authorization: `Bearer ${request.token}` },
    {
      model: request.modelId,
      messages: chatMessages(request.system, request.messages),
      stream: true,
      stream_options: { include_usage: true },
      ...(request.maxOutputTokens ? { max_tokens: request.maxOutputTokens } : {}),
      ...(request.tools.length
        ? {
            tools: request.tools.map((tool) => ({
              type: "function",
              function: {
                name: tool.name,
                description: tool.description,
                parameters: tool.parameters,
              },
            })),
            tool_choice: request.toolChoice,
          }
        : {}),
      ...(typeof effort === "string" ? { reasoning_effort: effort } : {}),
    },
  );
  const reply: AdapterReply = { text: "", calls: [], stop: "end_turn", usage: null };
  const calls = new Map<number, ToolCall>();
  let reasoning = "";
  let block: string | null = null;
  let finish: string | null = null;
  const endReasoning = () => {
    if (block) request.sink.reasoningEnd(block);
    block = null;
  };
  for await (const event of events) {
    if (event.data === "[DONE]") break;
    const chunk = eventJson(event.data);
    if (!chunk) continue;
    if (chunk.error) throw streamedModelError(event.data);
    const usage = chunk.usage as { prompt_tokens?: unknown; completion_tokens?: unknown } | null;
    if (usage && typeof usage.prompt_tokens === "number")
      reply.usage = {
        input: usage.prompt_tokens,
        output: typeof usage.completion_tokens === "number" ? usage.completion_tokens : 0,
      };
    const choice = (chunk.choices as Array<Record<string, unknown>> | undefined)?.[0];
    if (!choice) continue;
    const delta = (choice.delta ?? {}) as Record<string, unknown>;
    const thought = delta.reasoning_content ?? delta.reasoning;
    if (typeof thought === "string" && thought) {
      block ??= randomUUID();
      reasoning += thought;
      request.sink.reasoning(thought, block);
    }
    if (typeof delta.content === "string" && delta.content) {
      endReasoning();
      reply.text += delta.content;
      request.sink.text(delta.content);
    }
    for (const raw of (delta.tool_calls as Array<Record<string, unknown>> | undefined) ?? []) {
      endReasoning();
      const index = typeof raw.index === "number" ? raw.index : calls.size;
      const call = calls.get(index) ?? { id: "", name: "", arguments: "" };
      calls.set(index, call);
      if (typeof raw.id === "string" && raw.id) call.id = raw.id;
      const fn = (raw.function ?? {}) as { name?: unknown; arguments?: unknown };
      // The name comes whole, once; a server that repeats it is not appended to.
      if (typeof fn.name === "string" && fn.name && !call.name) call.name = fn.name;
      if (typeof fn.arguments === "string") call.arguments += fn.arguments;
    }
    if (typeof choice.finish_reason === "string") finish = choice.finish_reason;
  }
  endReasoning();
  reply.calls = [...calls.entries()]
    .sort(([a], [b]) => a - b)
    .map(([, call]) => ({ ...call, id: call.id || `call_${randomUUID()}` }))
    .filter((call) => call.name);
  reply.stop =
    reply.calls.length > 0
      ? "tool_calls"
      : finish === "length"
        ? "length"
        : finish === null || finish === "stop"
          ? "end_turn"
          : "other";
  if (reasoning) reply.replay = { reasoning };
  return reply;
};

type ChatContent = string | Array<Record<string, unknown>>;

function chatMessages(system: string, messages: HarnessMessage[]): Array<Record<string, unknown>> {
  const out: Array<Record<string, unknown>> = [{ role: "system", content: system }];
  for (const message of messages) {
    if (message.role === "user") out.push({ role: "user", content: userContent(message.parts) });
    else if (message.role === "assistant") {
      const reasoning = (message.replay as { reasoning?: unknown } | undefined)?.reasoning;
      out.push({
        role: "assistant",
        // A reply with neither words nor calls is still a turn the model took.
        content: message.text || (message.calls.length ? null : "…"),
        ...(message.calls.length
          ? {
              tool_calls: message.calls.map((call) => ({
                id: call.id,
                type: "function",
                function: { name: call.name, arguments: call.arguments || "{}" },
              })),
              ...(typeof reasoning === "string" ? { reasoning_content: reasoning } : {}),
            }
          : {}),
      });
    } else {
      for (const result of message.results)
        out.push({ role: "tool", tool_call_id: result.callId, content: result.content });
      const images = message.results.flatMap((result) => result.images);
      if (images.length > 0)
        out.push({
          role: "user",
          content: userContent([
            { type: "text", text: "Images the tool calls above returned:" },
            ...images.map((img) => ({ ...img, type: "image" as const })),
          ]),
        });
    }
  }
  return out;
}

/** Plain text when there are no images, which every server takes. */
function userContent(parts: UserPart[]): ChatContent {
  if (parts.every((part) => part.type === "text"))
    return parts.map((part) => (part as { text: string }).text).join("\n\n");
  return parts.map((part) =>
    part.type === "text"
      ? { type: "text", text: part.text }
      : { type: "image_url", image_url: { url: dataUrl(part) } },
  );
}
