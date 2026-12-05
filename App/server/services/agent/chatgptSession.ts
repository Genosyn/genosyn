import { AppDataSource } from "../../db/datasource.js";
import { AIModel } from "../../db/entities/AIModel.js";
import { decryptSecret, encryptSecret } from "../../lib/secret.js";

/**
 * A ChatGPT sign-in, as the harness runs a subscription AI Model's turns on it.
 *
 * A Member signs in through the official Codex app-server's device flow
 * (`codexSubscription.ts`), which leaves a managed ChatGPT session — an access
 * token, an ID token and a refresh token — encrypted on the AI Model row. The
 * harness sends each turn's requests to ChatGPT's Codex backend with that
 * access token (`modelProxy.ts`), and refreshes it here when it is about to
 * expire or the backend refuses it.
 *
 * The refresh token rotates every time it is used, and a token used twice can
 * end the sign-in, so a session is opened only while holding the model's lock
 * (`subscriptionModelLock.ts`), from the row as the last turn left it, and a
 * rotated token is saved the moment it arrives — unless a Member replaced the
 * sign-in meanwhile, which always wins.
 *
 * A Business or Enterprise access token is not a session: Codex turns it into
 * an agent identity it alone can use, so those models stay on the official
 * Codex app-server (`codexRuntime.ts`).
 */

/** Where the harness reaches ChatGPT. Tests point these at a local server. */
export const chatgptEndpoints = {
  /** ChatGPT's Codex backend: the Responses API a ChatGPT plan pays for. */
  backend: "https://chatgpt.com/backend-api/codex",
  /** Where a ChatGPT sign-in's tokens are refreshed. */
  token: "https://auth.openai.com/oauth/token",
};

/**
 * The context window ChatGPT gives every model a sign-in offers: 272,000
 * tokens for each one in the pinned `@openai/codex` 0.146.0's bundled
 * catalogue (`codex debug models --bundled`). The harness compacts against it
 * when the AI Model row knows no window of its own.
 */
export const CHATGPT_CONTEXT_WINDOW = 272_000;

/** The OAuth client a sign-in made through the official Codex app-server belongs to. */
const CODEX_CLIENT_ID = "app_EMoamEEZ73f0CkXaXp7hrann";
/** An access token this close to expiring is refreshed before it is sent. */
const REFRESH_AHEAD_MS = 5 * 60_000;
const REFRESH_TIMEOUT_MS = 30_000;
const AUTH_JSON_MAX_BYTES = 2 * 1024 * 1024;

const SIGN_IN_AGAIN =
  "This AI Model's ChatGPT sign-in has expired or was signed out elsewhere. Open the AI Model's settings and sign in with ChatGPT again.";

/** What one request to ChatGPT's Codex backend is sent with. */
export type ChatgptAuthorization = { accessToken: string; accountId: string | null };

/** One turn's hold on a ChatGPT sign-in. */
export type ChatgptSession = {
  /** The access token for the next request, refreshed first when it is about to expire. */
  authorize(): Promise<ChatgptAuthorization>;
  /**
   * The backend refused `rejected`: refresh the sign-in once. True when the
   * next {@link authorize} has a different token to send.
   */
  renew(rejected: string): Promise<boolean>;
  /** Text with the session's tokens taken out, for what a person or a log reads. */
  redact(text: string): string;
};

/** The sign-in itself is gone: refreshing was refused, and only a new sign-in helps. */
export class ChatgptSignInError extends Error {
  readonly status = 401;
  constructor(message = SIGN_IN_AGAIN) {
    super(message);
    this.name = "ChatgptSignInError";
  }
}

type SessionTokens = {
  access_token: string;
  id_token: string;
  refresh_token: string;
  account_id?: string;
};

type ManagedAuth = Record<string, unknown> & { auth_mode: "chatgpt"; tokens: SessionTokens };

/** The encryption scope of a subscription AI Model's credentials. */
export function subscriptionScope(modelId: string): string {
  return `model:${modelId}:openai-subscription`;
}

/** Refuse anything but a complete managed ChatGPT session, as Codex writes it to `auth.json`. */
export function validateManagedAuthJson(value: string): void {
  if (Buffer.byteLength(value, "utf8") > AUTH_JSON_MAX_BYTES) {
    throw new Error("OpenAI Codex authentication data is too large.");
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch {
    throw new Error("OpenAI Codex authentication data is not valid JSON.");
  }
  const auth = asObject(parsed);
  const tokens = asObject(auth?.tokens);
  if (
    auth?.auth_mode !== "chatgpt" ||
    !nonEmptyString(tokens?.access_token) ||
    !nonEmptyString(tokens?.id_token) ||
    !nonEmptyString(tokens?.refresh_token)
  ) {
    throw new Error("OpenAI Codex did not return a complete managed ChatGPT session.");
  }
}

/**
 * Save a refreshed session onto the AI Model row, only while the row still
 * holds `expectedCiphertext`: a Member who signed in again, or switched the
 * model to an access token, replaced the session this one came from. Returns
 * the new ciphertext once saved, null when the row had moved on.
 */
export async function persistRefreshedManagedAuth(
  modelId: string,
  expectedCiphertext: string,
  authJson: string,
): Promise<string | null> {
  validateManagedAuthJson(authJson);
  const repo = AppDataSource.getRepository(AIModel);
  const fresh = await repo.findOneBy({ id: modelId });
  if (!fresh || fresh.provider !== "openai" || fresh.authMode !== "subscription") return null;
  const cfg = parseConfig(fresh.configJson);
  if (cfg.codexAuthEncrypted !== expectedCiphertext || cfg.codexAccessTokenEncrypted) return null;
  const ciphertext = encryptSecret(authJson, subscriptionScope(modelId));
  cfg.codexAuthEncrypted = ciphertext;
  cfg.subscriptionCredentialKind = "chatgptSession";
  const updated = await repo.update(
    {
      id: modelId,
      provider: "openai",
      authMode: "subscription",
      configJson: fresh.configJson,
    },
    {
      configJson: JSON.stringify(cfg),
      connectedAt: fresh.connectedAt ?? new Date(),
    },
  );
  return updated.affected === 1 ? ciphertext : null;
}

/**
 * Open the ChatGPT sign-in stored on a subscription AI Model, for one turn.
 * Hold the model's lock (`withSubscriptionModelLock`) for as long as the
 * session is used.
 */
export async function openChatgptSession(modelId: string): Promise<ChatgptSession> {
  const model = await AppDataSource.getRepository(AIModel).findOneBy({ id: modelId });
  if (!model || model.provider !== "openai" || model.authMode !== "subscription") {
    throw new Error("Only OpenAI AI Models in subscription mode sign in with ChatGPT.");
  }
  const cfg = parseConfig(model.configJson);
  let expected = nonEmptyString(cfg.codexAuthEncrypted) ? cfg.codexAuthEncrypted : null;
  if (!expected) {
    throw new Error(
      nonEmptyString(cfg.codexAccessTokenEncrypted)
        ? "This AI Model is connected with a Business or Enterprise access token, which runs on the official Codex app-server."
        : "No ChatGPT sign-in is connected. Open the AI Model's settings and sign in with ChatGPT.",
    );
  }
  const authJson = decryptSecret(expected);
  validateManagedAuthJson(authJson);
  return chatgptSession(authJson, async (refreshed) => {
    if (!expected) return;
    try {
      expected = await persistRefreshedManagedAuth(modelId, expected, refreshed);
    } catch (error) {
      // The refreshed token still serves this turn. Losing the rotated refresh
      // token, though, signs the model out at its next refresh: say so loudly.
      console.error(
        `[genosyn] could not save the refreshed ChatGPT sign-in of AI Model ${modelId}; it may need signing in again`,
        error,
      );
    }
  });
}

/**
 * A session over one managed ChatGPT sign-in (`auth.json` as Codex writes it).
 * `save` hears each refreshed sign-in, to keep; a refresh is shared by
 * whoever asks while it is running.
 */
export function chatgptSession(
  authJson: string,
  save?: (refreshed: string) => Promise<void>,
): ChatgptSession {
  validateManagedAuthJson(authJson);
  let auth = JSON.parse(authJson) as ManagedAuth;
  const secrets = new Set<string>();
  const remember = () => {
    for (const token of [auth.tokens.access_token, auth.tokens.id_token, auth.tokens.refresh_token]) {
      if (token.length >= 8) secrets.add(token);
    }
  };
  remember();
  let refreshing: Promise<void> | null = null;
  const refresh = () =>
    (refreshing ??= (async () => {
      try {
        const tokens = await refreshTokens(auth.tokens.refresh_token);
        auth = {
          ...auth,
          tokens: { ...auth.tokens, ...tokens },
          last_refresh: new Date().toISOString(),
        };
        remember();
        await save?.(JSON.stringify(auth, null, 2));
      } finally {
        refreshing = null;
      }
    })());
  return {
    async authorize() {
      if (expiresWithin(auth.tokens.access_token, REFRESH_AHEAD_MS)) await refresh();
      return { accessToken: auth.tokens.access_token, accountId: accountIdOf(auth.tokens) };
    },
    async renew(rejected) {
      if (rejected !== auth.tokens.access_token) return true;
      await refresh();
      return auth.tokens.access_token !== rejected;
    },
    redact(text) {
      let out = text;
      for (const secret of secrets) out = out.split(secret).join("[redacted]");
      return out;
    },
  };
}

/** Trade a refresh token for new tokens. The refresh token is spent either way. */
async function refreshTokens(refreshToken: string): Promise<Partial<SessionTokens>> {
  let response: Response;
  try {
    response = await fetch(chatgptEndpoints.token, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({
        client_id: CODEX_CLIENT_ID,
        grant_type: "refresh_token",
        refresh_token: refreshToken,
        scope: "openid profile email",
      }),
      redirect: "manual",
      signal: AbortSignal.timeout(REFRESH_TIMEOUT_MS),
    });
  } catch (error) {
    throw Object.assign(
      new Error("Genosyn could not reach OpenAI to refresh the ChatGPT sign-in."),
      { cause: error },
    );
  }
  const text = await response.text().catch(() => "");
  // OpenAI refuses a refresh token that expired, was used already, or was
  // revoked by signing out: the sign-in is over.
  if (response.status === 400 || response.status === 401 || response.status === 403) {
    throw new ChatgptSignInError();
  }
  if (!response.ok) {
    throw new Error(`OpenAI could not refresh the ChatGPT sign-in (HTTP ${response.status}).`);
  }
  const body = asObject(parseJson(text));
  const next: Partial<SessionTokens> = {};
  for (const key of ["access_token", "id_token", "refresh_token"] as const) {
    const value = body?.[key];
    if (nonEmptyString(value)) next[key] = value;
  }
  if (!next.access_token) {
    throw new Error("OpenAI refreshed the ChatGPT sign-in without an access token.");
  }
  return next;
}

/** Which ChatGPT account or workspace the requests are for: what Codex sends as `ChatGPT-Account-Id`. */
function accountIdOf(tokens: SessionTokens): string | null {
  if (nonEmptyString(tokens.account_id)) return tokens.account_id;
  for (const token of [tokens.id_token, tokens.access_token]) {
    const auth = asObject(jwtClaims(token)?.["https://api.openai.com/auth"]);
    const id = auth?.chatgpt_account_id;
    if (nonEmptyString(id)) return id;
  }
  return null;
}

/** Whether a token expires within `ms`; false for one whose expiry cannot be read. */
function expiresWithin(token: string, ms: number): boolean {
  const exp = jwtClaims(token)?.exp;
  return typeof exp === "number" && Number.isFinite(exp) && exp * 1000 - Date.now() <= ms;
}

function jwtClaims(token: string): Record<string, unknown> | null {
  const payload = token.split(".")[1];
  if (!payload) return null;
  try {
    return asObject(JSON.parse(Buffer.from(payload, "base64url").toString("utf8")));
  } catch {
    return null;
  }
}

function parseConfig(value: string): Record<string, unknown> {
  return asObject(parseJson(value || "{}")) ?? {};
}

function parseJson(value: string): unknown {
  try {
    return JSON.parse(value);
  } catch {
    return null;
  }
}

function asObject(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function nonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}
