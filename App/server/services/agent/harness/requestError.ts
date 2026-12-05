/**
 * A failed request to the AI Model, in the shape the rest of Genosyn reads:
 * `status` for the error formatter (`modelError.ts`), and `providerDetail` —
 * what the provider said — for outage classification (`modelOutage.ts`) and
 * the person connecting a model (`modelCatalog.ts`).
 */
export type ModelRequestError = Error & {
  status?: number;
  statusCode?: number;
  providerDetail: string | null;
  /** How long the provider asked to wait before trying again, when it said. */
  retryAfterMs?: number;
};

/** Text shaped like an API key or a bearer token, as a provider may quote one back. */
const KEY_SHAPED = /\b(?:sk|rk|pk)-[\w*•-]{6,}|\bBearer\s+[\w.~+/=-]+/gi;

/** A request the provider answered with an error status. */
export function modelRequestError(
  status: number,
  body: string,
  headers?: Headers,
): ModelRequestError {
  return Object.assign(new Error(`The AI Model request failed (HTTP ${status}).`), {
    status,
    statusCode: status,
    providerDetail: providerErrorDetail(status, body),
    ...retryAfter(headers),
  });
}

/**
 * An error the provider sent inside an answer it had started — Anthropic
 * reports an overload as an event after a 200. It has no status; the
 * provider's words classify it.
 */
export function streamedModelError(body: string): ModelRequestError {
  return Object.assign(new Error("The AI Model's answer failed partway."), {
    providerDetail: providerErrorDetail(null, body),
  });
}

/**
 * What the provider said about a failed request: the HTTP status, the error
 * type and message from the response body, and the request ID the provider's
 * support asks for. Never the response headers. The proxy has already taken
 * the stored key out of the body; text shaped like a key is removed here too,
 * and the whole is bounded. Null when the provider said nothing.
 */
export function providerErrorDetail(status: number | null, body: string): string | null {
  const parsed = parseObject(body);
  const error = asObject(parsed?.error);
  const message =
    textField(error, "message") ??
    textField(parsed, "error") ??
    textField(parsed, "message") ??
    textField(parsed, "detail") ??
    (parsed ? null : body.trim() || null);
  const type = textField(error, "type") ?? textField(error, "code") ?? textField(parsed, "type");
  const requestId = textField(parsed, "request_id");
  const lines = [
    [status ? `HTTP ${status}` : null, type].filter(Boolean).join(" · "),
    message?.replace(/\s+/g, " ").slice(0, 1_000) ?? "",
    requestId ? `Request ID: ${requestId.slice(0, 200)}` : "",
  ].filter(Boolean);
  return lines.length ? lines.join("\n").replace(KEY_SHAPED, "[redacted]") : null;
}

/**
 * Whether another attempt may succeed: a timeout, a conflict, a rate limit, a
 * server error, an overload streamed after a 200, or a connection that never
 * answered. A refusal of the request itself — bad parameters, a rejected key,
 * an unknown model — fails the same way every time.
 */
export function isRetryable(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const record = error as { name?: unknown; status?: unknown; providerDetail?: unknown };
  if (record.name === "AbortError") return false;
  if (typeof record.status === "number") {
    // A ChatGPT plan's usage limit lifts hours away, and a plan without Codex
    // or out of credits never does: waiting out a retry changes neither.
    if (
      record.status === 429 &&
      /usage_limit_reached|usage_not_included|credits_depleted/i.test(String(record.providerDetail ?? ""))
    )
      return false;
    return [408, 409, 425, 429].includes(record.status) || record.status >= 500;
  }
  if ("providerDetail" in record)
    return /overloaded|api_error|server_error|internal|timeout|temporarily/i.test(
      String(record.providerDetail ?? ""),
    );
  // No status and no provider words: the connection itself failed.
  return /fetch failed|socket|econnreset|econnrefused|etimedout|und_err|network|terminated/i.test(
    errorText(error),
  );
}

/** Whether the provider refused the request for being longer than the model's context. */
export function isContextOverflow(error: unknown): boolean {
  const text = errorText(error);
  return /context.{0,20}(length|window|limit)|maximum context|too many tokens|prompt is too long|exceeds? the (?:context|maximum)/i.test(
    text,
  );
}

function errorText(error: unknown): string {
  const parts: string[] = [];
  let current: unknown = error;
  for (let depth = 0; current && typeof current === "object" && depth < 4; depth++) {
    const record = current as { message?: unknown; code?: unknown; providerDetail?: unknown; cause?: unknown };
    for (const value of [record.message, record.code, record.providerDetail])
      if (typeof value === "string") parts.push(value);
    current = record.cause;
  }
  return parts.join(" ");
}

function retryAfter(headers?: Headers): { retryAfterMs?: number } {
  if (!headers) return {};
  const ms = Number.parseFloat(headers.get("retry-after-ms") ?? "");
  if (Number.isFinite(ms) && ms >= 0) return { retryAfterMs: ms };
  const raw = headers.get("retry-after");
  if (!raw) return {};
  const seconds = Number.parseFloat(raw);
  if (Number.isFinite(seconds) && seconds >= 0) return { retryAfterMs: seconds * 1000 };
  const at = Date.parse(raw);
  return Number.isFinite(at) ? { retryAfterMs: Math.max(0, at - Date.now()) } : {};
}

function parseObject(text: string): Record<string, unknown> | null {
  try {
    return asObject(JSON.parse(text));
  } catch {
    return null;
  }
}

function asObject(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function textField(record: Record<string, unknown> | null, key: string): string | null {
  const value = record?.[key];
  return typeof value === "string" && value.trim() ? value.trim() : null;
}
