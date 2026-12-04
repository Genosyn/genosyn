import type { AdapterRequest } from "./conversation.js";
import { modelRequestError } from "./requestError.js";
import { readServerEvents, type ServerEvent } from "./sse.js";

/**
 * Send one streamed request through the turn's model proxy and read its
 * events. The proxy owns keys, outages and thinking fallbacks; an answer it
 * passes back with an error status becomes a `ModelRequestError` here.
 */
export async function streamFromProxy(
  request: AdapterRequest,
  path: string,
  headers: Record<string, string>,
  body: Record<string, unknown>,
): Promise<AsyncGenerator<ServerEvent>> {
  const init = {
    method: "POST",
    headers: { "Content-Type": "application/json", ...headers },
    body: JSON.stringify(body),
    signal: request.signal,
    dispatcher: request.dispatcher,
    redirect: "error" as const,
  };
  const response = await fetch(`${request.baseURL}${path}`, init);
  if (!response.ok || !response.body) {
    const text = await response.text().catch(() => "");
    throw modelRequestError(response.status, text, response.headers);
  }
  return readServerEvents(response.body as unknown as AsyncIterable<Uint8Array>);
}

/** An event's data as an object, or null when it is not one. */
export function eventJson(data: string): Record<string, unknown> | null {
  try {
    const parsed: unknown = JSON.parse(data);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}
