import { readFileSync } from "node:fs";

/**
 * OpenCode ended under a running turn by a kill Genosyn did not send.
 *
 * Genosyn stops a turn's OpenCode only once the turn is over (`close()` in
 * `opencodeServer.ts`), and then with SIGTERM first. A SIGKILL while the turn
 * is still working comes from the system — on Linux nearly always the
 * kernel's out-of-memory killer, which ends the process with the most memory
 * when the host or the container runs out, and a turn's OpenCode is often that
 * process. The work did not fail: the program running it was taken away. A
 * Routine Run pauses and carries on with a new runtime (`runner.ts`), as it
 * does after a restart.
 */
export class OpenCodeRuntimeLostError extends Error {
  readonly signal: NodeJS.Signals;
  /** The kernel's out-of-memory killer ended a process of this server while the turn ran. */
  readonly outOfMemory: boolean;

  constructor(signal: NodeJS.Signals, outOfMemory: boolean) {
    // Both read "OpenCode stopped", which `modelError.ts` files as a runtime failure.
    super(
      outOfMemory
        ? `OpenCode stopped because the server ran out of memory (${signal}).`
        : `OpenCode stopped unexpectedly (${signal}).`,
    );
    this.name = "OpenCodeRuntimeLostError";
    this.signal = signal;
    this.outOfMemory = outOfMemory;
  }
}

/** A turn whose runtime the system ended, as its caller hears of it (`EmployeeAgentResult`). */
export type RuntimeLoss = {
  signal: NodeJS.Signals;
  outOfMemory: boolean;
  /** One sentence for a Run log, in the operator's terms. */
  detail: string;
};

/** The runtime loss that ended a turn, found anywhere in the error's cause chain. */
export function runtimeLossOf(error: unknown): RuntimeLoss | null {
  let current = error;
  for (let depth = 0; current && typeof current === "object" && depth < 5; depth++) {
    if (current instanceof OpenCodeRuntimeLostError) {
      return {
        signal: current.signal,
        outOfMemory: current.outOfMemory,
        detail: current.outOfMemory
          ? `The server ran out of memory, and the system stopped the program running this work (OpenCode, ${current.signal}).`
          : `The system stopped the program running this work (OpenCode, ${current.signal}).`,
      };
    }
    current = (current as { cause?: unknown }).cause;
  }
  return null;
}

type ReadText = (file: string) => string;

const readText: ReadText = (file) => readFileSync(file, "utf8");

/**
 * How many processes the kernel's out-of-memory killer has ended, counted
 * where that covers this server's own processes: its cgroup — the container,
 * or a service's slice — else the whole machine. The kernel raises both
 * counters before it sends its SIGKILL, so a reading taken once a child has
 * exited already includes that child. Null where none can be read: macOS,
 * Windows, a `/proc` that hides them.
 *
 * Only small kernel files are read, so the synchronous reads cost nothing a
 * request would notice.
 */
export function readOomKillCount(
  options: { platform?: NodeJS.Platform; read?: ReadText } = {},
): number | null {
  const { platform = process.platform, read = readText } = options;
  if (platform !== "linux") return null;
  for (const file of oomCounterFiles(read)) {
    try {
      const count = parseOomKills(read(file));
      if (count !== null) return count;
    } catch {
      // Not mounted, or not readable from here: try the next.
    }
  }
  return null;
}

/** The files that count OOM kills for this process, most specific first. */
export function oomCounterFiles(read: ReadText = readText): string[] {
  let memberships = "";
  try {
    memberships = read("/proc/self/cgroup");
  } catch {
    memberships = "";
  }
  const files: string[] = [];
  for (const line of memberships.split("\n")) {
    // cgroup v2 reads "0::/path"; v1 "N:controllers:/path".
    const match = /^\d+:([^:]*):(\/.*)$/.exec(line.trim());
    if (!match) continue;
    const [, controllers, cgroupPath] = match;
    // A path climbing out of the mount is not one to read.
    if (cgroupPath.split("/").includes("..")) continue;
    const dir = cgroupPath === "/" ? "" : cgroupPath;
    if (controllers === "") files.push(`/sys/fs/cgroup${dir}/memory.events`);
    else if (controllers.split(",").includes("memory"))
      files.push(`/sys/fs/cgroup/memory${dir}/memory.oom_control`);
  }
  // A container mounts its own cgroup at the root, whatever path it reports.
  files.push(
    "/sys/fs/cgroup/memory.events",
    "/sys/fs/cgroup/memory/memory.oom_control",
    "/proc/vmstat",
  );
  return [...new Set(files)];
}

/** The `oom_kill` count in `memory.events`, `memory.oom_control` or `/proc/vmstat`. */
export function parseOomKills(text: string): number | null {
  const match = /^oom_kill (\d+)$/m.exec(text);
  return match ? Number(match[1]) : null;
}
