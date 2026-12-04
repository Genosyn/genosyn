import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { lostRuntime } from "./opencodeRuntime.js";
import { openCodeExitError } from "./opencodeServer.js";
import {
  OpenCodeRuntimeLostError,
  oomCounterFiles,
  parseOomKills,
  readOomKillCount,
  runtimeLossOf,
} from "./runtimeLoss.js";

/** A filesystem of kernel files, as a container or a host would show them. */
function files(entries: Record<string, string>): (file: string) => string {
  return (file) => {
    if (file in entries) return entries[file];
    throw Object.assign(new Error(`ENOENT: ${file}`), { code: "ENOENT" });
  };
}

const MEMORY_EVENTS = "low 0\nhigh 0\nmax 12\noom 3\noom_kill 2\noom_group_kill 0\n";

describe("counting out-of-memory kills", () => {
  test("reads the count from memory.events, memory.oom_control and /proc/vmstat", () => {
    assert.equal(parseOomKills(MEMORY_EVENTS), 2);
    assert.equal(parseOomKills("oom_kill_disable 0\nunder_oom 0\noom_kill 7\n"), 7);
    assert.equal(parseOomKills("pgfault 100\noom_kill 41\nnuma_hit 3\n"), 41);
    assert.equal(parseOomKills("oom_kill_disable 0\nunder_oom 0\n"), null);
  });

  test("looks in its own cgroup first, then the container's root, then the machine", () => {
    // A container with its own cgroup namespace sees itself at the root.
    assert.deepEqual(oomCounterFiles(files({ "/proc/self/cgroup": "0::/\n" })), [
      "/sys/fs/cgroup/memory.events",
      "/sys/fs/cgroup/memory/memory.oom_control",
      "/proc/vmstat",
    ]);
    // A service on a cgroup v2 host reads its own slice.
    assert.equal(
      oomCounterFiles(files({ "/proc/self/cgroup": "0::/system.slice/genosyn.service\n" }))[0],
      "/sys/fs/cgroup/system.slice/genosyn.service/memory.events",
    );
    // cgroup v1 counts in the memory controller's hierarchy.
    assert.equal(
      oomCounterFiles(
        files({ "/proc/self/cgroup": "12:cpu,cpuacct:/docker/abc\n4:memory:/docker/abc\n" }),
      )[0],
      "/sys/fs/cgroup/memory/docker/abc/memory.oom_control",
    );
  });

  test("falls back to the next file it can read, and to nothing off Linux", () => {
    const container = files({
      "/proc/self/cgroup": "0::/\n",
      "/sys/fs/cgroup/memory.events": MEMORY_EVENTS,
    });
    assert.equal(readOomKillCount({ platform: "linux", read: container }), 2);
    const hostWide = files({
      "/proc/self/cgroup": "0::/user.slice\n",
      "/proc/vmstat": "nr_free_pages 1\noom_kill 9\n",
    });
    assert.equal(readOomKillCount({ platform: "linux", read: hostWide }), 9);
    assert.equal(readOomKillCount({ platform: "linux", read: files({}) }), null);
    assert.equal(readOomKillCount({ platform: "darwin", read: container }), null);
  });
});

describe("telling the system's kill from Genosyn's own stop", () => {
  test("a SIGKILL Genosyn did not send is a lost runtime, out of memory when the count moved", () => {
    const oom = openCodeExitError({
      code: null,
      signal: "SIGKILL",
      stopping: false,
      oomKillsAtLaunch: 2,
      readOomKills: () => 3,
    });
    assert.ok(oom instanceof OpenCodeRuntimeLostError);
    assert.equal(oom.outOfMemory, true);
    assert.equal(oom.message, "OpenCode stopped because the server ran out of memory (SIGKILL).");

    const unexplained = openCodeExitError({
      code: null,
      signal: "SIGKILL",
      stopping: false,
      oomKillsAtLaunch: 2,
      readOomKills: () => 2,
    });
    assert.ok(unexplained instanceof OpenCodeRuntimeLostError);
    assert.equal(unexplained.outOfMemory, false);
    assert.equal(unexplained.message, "OpenCode stopped unexpectedly (SIGKILL).");

    // Where nothing can be counted, nothing is claimed about memory.
    const uncounted = openCodeExitError({
      code: null,
      signal: "SIGKILL",
      stopping: false,
      oomKillsAtLaunch: null,
      readOomKills: () => 5,
    }) as OpenCodeRuntimeLostError;
    assert.equal(uncounted.outOfMemory, false);
  });

  test("Genosyn's own stop and other exits are not a lost runtime", () => {
    const own = openCodeExitError({
      code: null,
      signal: "SIGKILL",
      stopping: true,
      oomKillsAtLaunch: 0,
      readOomKills: () => 1,
    });
    assert.ok(!(own instanceof OpenCodeRuntimeLostError));
    assert.equal(own.message, "OpenCode was stopped.");
    for (const exit of [
      { code: null, signal: "SIGTERM" as const },
      { code: 1, signal: null },
    ]) {
      const error = openCodeExitError({ ...exit, stopping: false, oomKillsAtLaunch: 0 });
      assert.ok(!(error instanceof OpenCodeRuntimeLostError));
      assert.match(error.message, /^OpenCode stopped unexpectedly \((SIGTERM|1)\)\.$/);
    }
  });

  test("a turn's caller finds the loss anywhere in the error's causes", () => {
    const lost = new OpenCodeRuntimeLostError("SIGKILL", true);
    assert.deepEqual(runtimeLossOf(lost), {
      signal: "SIGKILL",
      outOfMemory: true,
      detail:
        "The server ran out of memory, and the system stopped the program running this work (OpenCode, SIGKILL).",
    });
    assert.equal(
      runtimeLossOf(new Error("wrapped", { cause: new OpenCodeRuntimeLostError("SIGKILL", false) }))
        ?.detail,
      "The system stopped the program running this work (OpenCode, SIGKILL).",
    );
    assert.equal(runtimeLossOf(new Error("OpenCode stopped unexpectedly (SIGKILL).")), null);
    assert.equal(runtimeLossOf(undefined), null);
  });
});

describe("a turn that loses its connection as OpenCode dies", () => {
  test("names the kill, not the socket", async () => {
    const killed = new OpenCodeRuntimeLostError("SIGKILL", true);
    const exited = Promise.reject(killed) as Promise<never>;
    exited.catch(() => {});
    const dropped = new Error("OpenCode's activity connection failed (UND_ERR_SOCKET).");
    assert.equal(await lostRuntime({ exited }, dropped), killed);
    assert.equal(await lostRuntime({ exited: new Promise<never>(() => {}) }, killed), killed);
  });

  test("leaves every other failure as it was, without waiting", async () => {
    const started = Date.now();
    const killed = Promise.reject(new OpenCodeRuntimeLostError("SIGKILL", false)) as Promise<never>;
    killed.catch(() => {});
    assert.equal(await lostRuntime({ exited: killed }, new Error("HTTP 400 bad request")), null);
    // OpenCode died some other way: the turn reports what it saw.
    const crashed = Promise.reject(new Error("OpenCode stopped unexpectedly (1).")) as Promise<never>;
    crashed.catch(() => {});
    assert.equal(await lostRuntime({ exited: crashed }, new Error("fetch failed")), null);
    assert.ok(Date.now() - started < 1_000);
  });
});
