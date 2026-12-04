import { spawn, type ChildProcess } from "node:child_process";
import { createRequire } from "node:module";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { rmSync } from "node:fs";
import { createServer as createPortReservation } from "node:net";
import os from "node:os";
import path from "node:path";
import { randomBytes } from "node:crypto";
import type { Config } from "@opencode-ai/sdk/v2";
import { withAgentPromptFile } from "./opencodeConfig.js";
import { OpenCodeRuntimeLostError, readOomKillCount } from "./runtimeLoss.js";

const require = createRequire(import.meta.url);
export const OPENCODE_START_TIMEOUT_MS = 90_000;
const activeProcesses = new Set<{ child: ChildProcess; home: string }>();
let exitHookInstalled = false;

function trackOpenCodeProcess(child: ChildProcess, home: string) {
  const active = { child, home };
  activeProcesses.add(active);
  if (!exitHookInstalled) {
    exitHookInstalled = true;
    process.once("exit", () => {
      for (const owned of activeProcesses) {
        signalOpenCodeProcess(owned.child, "SIGKILL");
        try {
          rmSync(owned.home, { recursive: true, force: true });
        } catch {
          /* Best effort during parent exit. */
        }
      }
    });
  }
  return () => activeProcesses.delete(active);
}

async function allocateOpenCodePort(): Promise<number> {
  const reservation = createPortReservation();
  await new Promise<void>((resolve, reject) => {
    reservation.once("error", reject);
    reservation.listen(0, "127.0.0.1", resolve);
  });
  const address = reservation.address();
  await new Promise<void>((resolve) => reservation.close(() => resolve()));
  if (!address || typeof address === "string")
    throw new Error("Could not allocate an OpenCode server port.");
  return address.port;
}

/** Only intentionally supplied coding environment values reach this child. */
export function openCodeEnvironment(args: {
  home: string;
  config: Config;
  password: string;
  toolEnv?: Record<string, string>;
  bashTimeoutMs?: number;
}): NodeJS.ProcessEnv {
  const supplied = Object.fromEntries(
    Object.entries(args.toolEnv ?? {}).filter(
      ([key]) =>
        !/^(OPENCODE_|XDG_|HOME$|USERPROFILE$|ANTHROPIC_|OPENAI_|NODE_OPTIONS$|BUN_OPTIONS$)/.test(
          key,
        ),
    ),
  );
  return {
    PATH: process.env.PATH,
    LANG: process.env.LANG ?? "en_US.UTF-8",
    ...supplied,
    HOME: args.home,
    USERPROFILE: args.home,
    XDG_CONFIG_HOME: path.join(args.home, "config"),
    XDG_DATA_HOME: path.join(args.home, "data"),
    XDG_STATE_HOME: path.join(args.home, "state"),
    XDG_CACHE_HOME: path.join(args.home, "cache"),
    OPENCODE_CONFIG_DIR: path.join(args.home, "config"),
    OPENCODE_CONFIG_CONTENT: JSON.stringify(args.config),
    OPENCODE_SERVER_PASSWORD: args.password,
    OPENCODE_SERVER_USERNAME: "genosyn",
    OPENCODE_DISABLE_PROJECT_CONFIG: "true",
    OPENCODE_DISABLE_CLAUDE_CODE: "true",
    OPENCODE_DISABLE_CLAUDE_CODE_PROMPT: "true",
    OPENCODE_DISABLE_CLAUDE_CODE_SKILLS: "true",
    OPENCODE_DISABLE_EXTERNAL_SKILLS: "true",
    OPENCODE_DISABLE_DEFAULT_PLUGINS: "true",
    OPENCODE_PURE: "true",
    OPENCODE_DB: ":memory:",
    ...(args.bashTimeoutMs
      ? {
          OPENCODE_EXPERIMENTAL_BASH_DEFAULT_TIMEOUT_MS: String(
            Math.max(1, Math.floor(args.bashTimeoutMs)),
          ),
        }
      : {}),
    OPENCODE_DISABLE_AUTOUPDATE: "true",
    OPENCODE_DISABLE_MODELS_FETCH: "true",
    OPENCODE_EXPERIMENTAL_DISABLE_FILEWATCHER: "true",
    OPENCODE_EXPERIMENTAL_LSP_TOOL: args.config.lsp === true ? "true" : "false",
  };
}

export type OpenCodeServer = {
  url: string;
  directory: string;
  authorization: string;
  processId?: number;
  /** True when the agent's prompt carries the turn's system prompt (`agentPrompt`). */
  agentPrompt?: boolean;
  exited: Promise<never>;
  close(): Promise<void>;
};

type OpenCodeServerOptions = {
  config: Config;
  /**
   * The turn's whole system prompt, written into this server's own home and
   * loaded as its agent's prompt, so it reaches every request — including
   * the ones after OpenCode compacts the conversation (`withAgentPromptFile`).
   */
  agentPrompt?: string;
  cwd?: string;
  toolEnv?: Record<string, string>;
  bashTimeoutMs?: number;
  signal?: AbortSignal;
};

/** OpenCode could not bind its port; another port will do. */
export class OpenCodePortTakenError extends Error {}

/**
 * A port is free when it is chosen, but OpenCode binds it only once it has
 * booted, and on a busy host another socket can take it in between.
 */
const OPENCODE_PORT_ATTEMPTS = 3;

/** Launch the package pinned by Genosyn, never an operator's global executable. */
export async function startOpenCodeServer(args: OpenCodeServerOptions): Promise<OpenCodeServer> {
  for (let attempt = 1; ; attempt++) {
    // OpenCode interprets port=0 as "try4096 first". Choose a real ephemeral
    // port so one turn cannot inherit a pooled connection to an earlier child.
    const port = await allocateOpenCodePort();
    try {
      return await launchOpenCodeServer(args, port);
    } catch (error) {
      if (!(error instanceof OpenCodePortTakenError) || attempt >= OPENCODE_PORT_ATTEMPTS)
        throw error;
    }
  }
}

/** Start OpenCode on one given port. */
export async function launchOpenCodeServer(
  args: OpenCodeServerOptions,
  port: number,
): Promise<OpenCodeServer> {
  args.signal?.throwIfAborted();
  const home = await mkdtemp(path.join(os.tmpdir(), "genosyn-opencode-"));
  const password = randomBytes(32).toString("hex");
  let child: ChildProcess | undefined;
  let untrack: (() => boolean) | undefined;
  // Set before Genosyn signals the process itself, so its own stop is never
  // mistaken for the system's.
  let stopping = false;
  try {
    const directory = args.cwd ? path.resolve(args.cwd) : path.join(home, "workspace");
    await mkdir(directory, { recursive: true, mode: 0o700 });
    await Promise.all(
      ["config", "data", "state", "cache"].map((name) =>
        mkdir(path.join(home, name), { mode: 0o700 }),
      ),
    );
    // Outside every directory OpenCode reads on its own (config, data, the
    // workspace), so only the reference in the config loads it.
    let config = args.config;
    if (args.agentPrompt !== undefined) {
      const promptDir = path.join(home, "prompt");
      await mkdir(promptDir, { mode: 0o700 });
      const promptFile = path.join(promptDir, "system.md");
      await writeFile(promptFile, args.agentPrompt, { mode: 0o600 });
      config = withAgentPromptFile(config, promptFile);
    }
    const packagePath = require.resolve("opencode-ai/package.json");
    const packageJson = JSON.parse(await readFile(packagePath, "utf8")) as {
      bin: { opencode: string };
    };
    const executable = path.resolve(path.dirname(packagePath), packageJson.bin.opencode);
    // The out-of-memory kills counted before this process existed, so a kill
    // that ends it can be told apart from one the system sent for another reason.
    const oomKillsAtLaunch = readOomKillCount();
    child = spawn(
      executable,
      ["serve", "--hostname=127.0.0.1", `--port=${port}`, "--log-level=ERROR"],
      {
        cwd: home,
        env: openCodeEnvironment({
          home,
          config,
          password,
          toolEnv: args.toolEnv,
          bashTimeoutMs: args.bashTimeoutMs,
        }),
        stdio: ["ignore", "pipe", "pipe"],
        detached: process.platform !== "win32",
      },
    );
    untrack = trackOpenCodeProcess(child, home);
    const proc = child;
    let startupOutput = "";
    let started = false;
    const diagnostic = (chunk: Buffer) => {
      if (!started) startupOutput = (startupOutput + chunk.toString()).slice(-8192);
    };
    proc.stderr?.on("data", diagnostic);
    const exited = new Promise<never>((_resolve, reject) => {
      proc.once("exit", (code, signal) =>
        reject(
          started
            ? openCodeExitError({ code, signal, stopping, oomKillsAtLaunch })
            : openCodeStartupFailure(startupOutput, code),
        ),
      );
      proc.once("error", (error: NodeJS.ErrnoException) =>
        reject(
          new Error(
            `Could not launch the installed OpenCode runtime${error.code ? ` (${error.code})` : ""}.`,
          ),
        ),
      );
    });
    // The exit promise is observed below after startup; avoid a rejection gap.
    void exited.catch(() => {});
    const url = await new Promise<string>((resolve, reject) => {
      let buffer = "";
      const timer = setTimeout(
        () => finish(new Error("OpenCode did not start within 90 seconds.")),
        OPENCODE_START_TIMEOUT_MS,
      );
      const abort = () => finish(args.signal?.reason ?? new Error("The turn was stopped."));
      const finish = (error?: unknown, value?: string) => {
        clearTimeout(timer);
        args.signal?.removeEventListener("abort", abort);
        proc.stdout?.removeListener("data", output);
        if (error) reject(error);
        else resolve(value!);
      };
      const output = (chunk: Buffer) => {
        buffer = (buffer + chunk.toString()).slice(-8192);
        const match = /opencode server listening on (http:\/\/127\.0\.0\.1:\d+)/.exec(buffer);
        if (match) {
          started = true;
          startupOutput = "";
          proc.stderr?.removeListener("data", diagnostic);
          finish(undefined, match[1]);
        }
      };
      proc.stdout?.on("data", output);
      // Runtime diagnostics can include provider response bodies. Never forward
      // them into a Run log, and drain both pipes to avoid child backpressure.
      proc.stderr?.resume();
      args.signal?.addEventListener("abort", abort, { once: true });
      void exited.catch((error) => finish(error));
      if (args.signal?.aborted) abort();
    });
    proc.stdout?.resume();
    let closed = false;
    return {
      url,
      directory,
      authorization: `Basic ${Buffer.from(`genosyn:${password}`).toString("base64")}`,
      processId: proc.pid,
      agentPrompt: args.agentPrompt !== undefined,
      exited,
      async close() {
        if (closed) return;
        closed = true;
        stopping = true;
        await stopOpenCodeProcess(proc);
        await rm(home, { recursive: true, force: true });
        untrack?.();
      },
    };
  } catch (error) {
    stopping = true;
    if (child) await stopOpenCodeProcess(child);
    await rm(home, { recursive: true, force: true });
    untrack?.();
    throw error;
  }
}

/**
 * Why a started OpenCode exited. Genosyn only ever stops it with SIGTERM, and
 * kills it only once it has stopped the turn ({@link stopOpenCodeProcess}), so
 * a SIGKILL that arrives first came from the system and took the turn's work
 * with it. When the out-of-memory killer's count moved meanwhile, the server
 * ran out of memory: the kernel counts that kill before it sends the signal.
 */
export function openCodeExitError(args: {
  code: number | null;
  signal: NodeJS.Signals | null;
  stopping: boolean;
  oomKillsAtLaunch: number | null;
  readOomKills?: () => number | null;
}): Error {
  if (args.stopping) return new Error("OpenCode was stopped.");
  if (args.signal === "SIGKILL") {
    const oomKills = (args.readOomKills ?? readOomKillCount)();
    return new OpenCodeRuntimeLostError(
      args.signal,
      args.oomKillsAtLaunch !== null && oomKills !== null && oomKills > args.oomKillsAtLaunch,
    );
  }
  return new Error(`OpenCode stopped unexpectedly (${args.signal ?? args.code ?? "unknown"}).`);
}

function openCodeStartupFailure(output: string, code: number | null): Error {
  const message = openCodeStartupError(output, code);
  return openCodePortTaken(output) ? new OpenCodePortTakenError(message) : new Error(message);
}

/** OpenCode 1.18 reports a port it cannot bind only as Effect's ServeError. */
function openCodePortTaken(output: string): boolean {
  return /EADDRINUSE|address already in use|\bServeError\b/i.test(output);
}

export function openCodeStartupError(output: string, code: number | null): string {
  if (
    /postinstall script was not run|failed to install the right opencode CLI package/i.test(output)
  )
    return "The installed OpenCode runtime is incomplete. Reinstall the application dependencies with install scripts enabled.";
  if (openCodePortTaken(output))
    return "OpenCode could not open its local server port because it is already in use.";
  if (/ConfigInvalidError|invalid configuration|configuration is invalid/i.test(output))
    return "OpenCode rejected the generated runtime configuration.";
  return `OpenCode stopped before its server was ready (exit ${code ?? "unknown"}).`;
}

async function stopOpenCodeProcess(child: ChildProcess): Promise<void> {
  const kill = (signal: NodeJS.Signals) => signalOpenCodeProcess(child, signal);
  if (child.exitCode !== null || child.signalCode !== null) {
    kill("SIGKILL");
    return;
  }
  await new Promise<void>((resolve) => {
    const timer = setTimeout(() => {
      kill("SIGKILL");
      resolve();
    }, 2000);
    child.once("exit", () => {
      clearTimeout(timer);
      kill("SIGKILL");
      resolve();
    });
    kill("SIGTERM");
  });
}

function signalOpenCodeProcess(child: ChildProcess, signal: NodeJS.Signals): void {
  try {
    if (process.platform !== "win32" && child.pid) process.kill(-child.pid, signal);
    else child.kill(signal);
  } catch {
    /* The owned process group has already ended. */
  }
}
