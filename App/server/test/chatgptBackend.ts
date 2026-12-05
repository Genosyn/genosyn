import { createServer, type IncomingHttpHeaders, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { chatgptEndpoints } from "../services/agent/chatgptSession.js";

/**
 * A stand-in for ChatGPT's Codex backend and OpenAI's token endpoint, for a
 * test that signs in, tests or edits a ChatGPT-subscription AI Model: the
 * harness runs those turns there (`services/agent/chatgptSession.ts`) rather
 * than on chatgpt.com, which no test may reach (`httpSetup.ts` refuses it).
 *
 * It answers a connection test the way a working model does — calling
 * `connection_test`, then replying — and any other request with "OK".
 */
export type FakeChatgpt = {
  /** Every request the backend got, in order. */
  requests: Array<{ headers: IncomingHttpHeaders; body: Record<string, unknown> }>;
  /** Every refresh the token endpoint got, in order. */
  refreshes: Array<Record<string, unknown>>;
  /** Refuse the next `count` backend requests the way an expired token is refused. */
  expireNext(count?: number): void;
  /** The tokens the next refresh hands out. */
  nextTokens: { access_token: string; refresh_token: string; id_token?: string };
  /** Stop it, and point the harness back at ChatGPT. */
  close(): Promise<void>;
};

export async function startFakeChatgpt(): Promise<FakeChatgpt> {
  const original = { ...chatgptEndpoints };
  let expiring = 0;
  const fake: FakeChatgpt = {
    requests: [],
    refreshes: [],
    expireNext(count = 1) {
      expiring += count;
    },
    nextTokens: { access_token: "fake-chatgpt-access", refresh_token: "fake-chatgpt-refresh" },
    async close() {
      Object.assign(chatgptEndpoints, original);
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
  const server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(Buffer.from(chunk));
    let body: Record<string, unknown> = {};
    try {
      body = JSON.parse(Buffer.concat(chunks).toString() || "{}") as Record<string, unknown>;
    } catch {
      res.writeHead(400).end();
      return;
    }
    if (req.url === "/oauth/token") {
      fake.refreshes.push(body);
      res
        .writeHead(200, { "Content-Type": "application/json" })
        .end(JSON.stringify({ id_token: "fake-chatgpt-id", ...fake.nextTokens }));
      return;
    }
    if (req.url !== "/backend-api/codex/responses") {
      res.writeHead(404).end();
      return;
    }
    fake.requests.push({ headers: req.headers, body });
    if (expiring > 0) {
      expiring -= 1;
      res
        .writeHead(401, { "Content-Type": "application/json" })
        .end('{"error":{"message":"Your authentication token has expired."}}');
      return;
    }
    answer(res, body);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  chatgptEndpoints.backend = `${base}/backend-api/codex`;
  chatgptEndpoints.token = `${base}/oauth/token`;
  return fake;
}

/** A connection test's call while it is still owed one; otherwise a short reply. */
function answer(res: ServerResponse, body: Record<string, unknown>): void {
  const tools = Array.isArray(body.tools) ? (body.tools as Array<{ name?: unknown }>) : [];
  const input = Array.isArray(body.input) ? (body.input as Array<{ type?: unknown }>) : [];
  const testing =
    tools.some((tool) => tool.name === "connection_test") &&
    !input.some((item) => item.type === "function_call_output");
  const events: unknown[] = testing
    ? [
        {
          type: "response.output_item.done",
          item: {
            type: "function_call",
            id: "fc_connection_test",
            call_id: "call_connection_test",
            name: "connection_test",
            arguments: '{"ok":true}',
          },
        },
      ]
    : [
        { type: "response.output_text.delta", delta: "OK" },
        {
          type: "response.output_item.done",
          item: { type: "message", role: "assistant", content: [{ type: "output_text", text: "OK" }] },
        },
      ];
  events.push({
    type: "response.completed",
    response: { status: "completed", usage: { input_tokens: 20, output_tokens: 5 } },
  });
  res.writeHead(200, { "Content-Type": "text/event-stream" });
  for (const event of events) res.write(`data: ${JSON.stringify(event)}\n\n`);
  res.end();
}
