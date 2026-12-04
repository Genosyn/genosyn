import {
  dataUrl,
  type AdapterReply,
  type HarnessMessage,
  type ModelAdapter,
  type UserPart,
} from "./conversation.js";
import { streamedModelError } from "./requestError.js";
import { eventJson, streamFromProxy } from "./transport.js";

type Item = Record<string, unknown>;

/**
 * An OpenAI AI Model on an API key, through the Responses API.
 *
 * Nothing is stored at OpenAI (`store: false`). A reasoning model is asked to
 * hand back its reasoning, encrypted, and that goes back with the tool calls it
 * led to on the next request, so the model keeps its line of thought across a
 * turn's steps without OpenAI keeping the conversation.
 */
export const openaiResponses: ModelAdapter = async (request) => {
  const effort = request.thinking.reasoningEffort;
  const summary = request.thinking.reasoningSummary;
  const reasoning = {
    ...(typeof effort === "string" ? { effort } : {}),
    ...(typeof summary === "string" ? { summary } : {}),
  };
  const events = await streamFromProxy(
    request,
    "/responses",
    { Authorization: `Bearer ${request.token}` },
    {
      model: request.modelId,
      instructions: request.system,
      input: responsesInput(request.messages),
      ...(request.tools.length
        ? {
            tools: request.tools.map((tool) => ({
              type: "function",
              name: tool.name,
              description: tool.description,
              parameters: tool.parameters,
              strict: false,
            })),
            tool_choice: request.toolChoice,
          }
        : {}),
      stream: true,
      store: false,
      ...(Object.keys(reasoning).length ? { reasoning } : {}),
      ...(request.keepReasoning ? { include: ["reasoning.encrypted_content"] } : {}),
      ...(request.maxOutputTokens ? { max_output_tokens: request.maxOutputTokens } : {}),
    },
  );
  const reply: AdapterReply = { text: "", calls: [], stop: "end_turn", usage: null };
  const items: Item[] = [];
  const openReasoning = new Set<string>();
  let incomplete: string | null = null;
  for await (const event of events) {
    const data = eventJson(event.data);
    if (!data) continue;
    const type = String(data.type ?? event.event ?? "");
    if (type === "error") throw streamedModelError(event.data);
    if (type === "response.output_text.delta" && typeof data.delta === "string") {
      reply.text += data.delta;
      request.sink.text(data.delta);
    } else if (type === "response.reasoning_summary_text.delta" && typeof data.delta === "string") {
      const block = String(data.item_id ?? "reasoning");
      openReasoning.add(block);
      request.sink.reasoning(data.delta, block);
    } else if (type === "response.output_item.done" && data.item && typeof data.item === "object") {
      const item = data.item as Item;
      items.push(item);
      if (item.type === "reasoning" && typeof item.id === "string" && openReasoning.delete(item.id))
        request.sink.reasoningEnd(item.id);
      if (item.type === "function_call")
        reply.calls.push({
          id: String(item.call_id ?? item.id ?? ""),
          name: String(item.name ?? ""),
          arguments: typeof item.arguments === "string" ? item.arguments : "",
        });
    } else if (type === "response.completed" || type === "response.incomplete") {
      const response = (data.response ?? {}) as Item;
      const usage = (response.usage ?? {}) as Record<string, unknown>;
      if (typeof usage.input_tokens === "number")
        reply.usage = {
          input: usage.input_tokens,
          output: typeof usage.output_tokens === "number" ? usage.output_tokens : 0,
        };
      const details = response.incomplete_details as { reason?: unknown } | null | undefined;
      if (typeof details?.reason === "string") incomplete = details.reason;
      break;
    } else if (type === "response.failed") {
      throw streamedModelError(JSON.stringify((data.response as Item | undefined)?.error ?? data));
    }
  }
  for (const block of openReasoning) request.sink.reasoningEnd(block);
  reply.stop =
    reply.calls.length > 0
      ? "tool_calls"
      : incomplete === "max_output_tokens"
        ? "length"
        : incomplete
          ? "other"
          : "end_turn";
  reply.replay = items;
  return reply;
};

function responsesInput(messages: HarnessMessage[]): Item[] {
  const input: Item[] = [];
  for (const message of messages) {
    if (message.role === "user") input.push({ role: "user", content: userContent(message.parts) });
    else if (message.role === "assistant") {
      const items = Array.isArray(message.replay) ? (message.replay as Item[]) : null;
      if (items?.length) {
        for (const item of items) {
          const replayed = replayItem(item);
          if (replayed) input.push(replayed);
        }
      } else {
        if (message.text)
          input.push({ role: "assistant", content: [{ type: "output_text", text: message.text }] });
        for (const call of message.calls)
          input.push({
            type: "function_call",
            call_id: call.id,
            name: call.name,
            arguments: call.arguments || "{}",
          });
      }
    } else {
      for (const result of message.results)
        input.push({ type: "function_call_output", call_id: result.callId, output: result.content });
      const images = message.results.flatMap((result) => result.images);
      if (images.length > 0)
        input.push({
          role: "user",
          content: userContent([
            { type: "text", text: "Images the tool calls above returned:" },
            ...images.map((img) => ({ ...img, type: "image" as const })),
          ]),
        });
    }
  }
  return input;
}

/**
 * An output item as the next request takes it back. With nothing stored at
 * OpenAI, only reasoning keeps its id — its encrypted content is what it is
 * matched by — and messages and calls go back by their content.
 */
function replayItem(item: Item): Item | null {
  if (item.type === "reasoning") {
    if (typeof item.encrypted_content !== "string") return null;
    return {
      type: "reasoning",
      id: item.id,
      encrypted_content: item.encrypted_content,
      summary: Array.isArray(item.summary) ? item.summary : [],
    };
  }
  if (item.type === "function_call")
    return {
      type: "function_call",
      call_id: item.call_id,
      name: item.name,
      arguments: typeof item.arguments === "string" ? item.arguments : "{}",
    };
  if (item.type === "message") {
    const text = (Array.isArray(item.content) ? (item.content as Item[]) : [])
      .filter((part) => part.type === "output_text" && typeof part.text === "string")
      .map((part) => String(part.text))
      .join("");
    return text ? { role: "assistant", content: [{ type: "output_text", text }] } : null;
  }
  return null;
}

function userContent(parts: UserPart[]): Item[] {
  const content = parts
    .filter((part) => part.type !== "text" || part.text)
    .map((part) =>
      part.type === "text"
        ? { type: "input_text", text: part.text }
        : { type: "input_image", image_url: dataUrl(part) },
    );
  return content.length > 0 ? content : [{ type: "input_text", text: "…" }];
}
