import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { after, afterEach, before, beforeEach, describe, test } from "node:test";
import { config } from "../../config.js";
import { AppDataSource } from "../db/datasource.js";
import { Backup } from "../db/entities/Backup.js";
import { BackupCopy, type BackupCopyStatus } from "../db/entities/BackupCopy.js";
import { BackupDestination } from "../db/entities/BackupDestination.js";
import { resetInstanceSecretsCacheForTests } from "../lib/instanceSecrets.js";
import { holdCopies } from "../test/backupCopyGate.js";
import { closeTestDb, initTestDb, insert, resetTestDb } from "../test/dbHarness.js";
import {
  copyRetryDueAt,
  MAX_RETRY_WAIT_MS,
  MIN_RETRY_WAIT_MS,
  plannedCopyRetries,
  retryFailedCopies,
} from "./backupCopyRetry.js";
import {
  createDestination,
  isDeliveryRunning,
  serializeDestination,
} from "./backupDestinations.js";
import { backupFilePath, isBackupRunning, startCopy } from "./backups.js";

/**
 * Failed off-box copies tried again on their own. One install's NAS sat behind
 * a VPN that logged out: the copy made that day failed, and with no new backup
 * after it, nothing tried again — the newest backup never left the server.
 */

type MutableConfig = { dataDir: string; db: { driver: "sqlite" | "postgres" } };
const mutable = config as unknown as MutableConfig;
const originalDataDir = config.dataDir;
const originalDriver = config.db.driver;
const HOUR_MS = 60 * 60 * 1000;
let tempDir = "";
let nasDir = "";

before(async () => {
  await initTestDb();
  tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "genosyn-copy-retry-"));
  mutable.dataDir = path.join(tempDir, "data");
  // The test DB is in-memory, so there is no SQLite file to snapshot.
  mutable.db.driver = "postgres";
  resetInstanceSecretsCacheForTests();
});

beforeEach(async () => {
  await resetTestDb();
  await fs.rm(tempDir, { recursive: true, force: true });
  await fs.mkdir(path.join(tempDir, "data"), { recursive: true });
  nasDir = path.join(tempDir, "nas");
  await fs.mkdir(nasDir, { recursive: true });
});

afterEach(async () => {
  const deadline = Date.now() + 10_000;
  while (isBackupRunning() || isDeliveryRunning()) {
    if (Date.now() > deadline) throw new Error("Timed out waiting for background work to settle");
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
});

after(async () => {
  mutable.dataDir = originalDataDir;
  mutable.db.driver = originalDriver;
  resetInstanceSecretsCacheForTests();
  await closeTestDb();
  await fs.rm(tempDir, { recursive: true, force: true });
});

function hoursAgo(hours: number, from = Date.now()): Date {
  return new Date(from - hours * HOUR_MS);
}

/** The name the backup service gives an archive taken at `at`. */
function archiveName(at: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `backup-${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())}-${pad(
    at.getHours(),
  )}${pad(at.getMinutes())}${pad(at.getSeconds())}.zip`;
}

/** A finished backup taken at `takenAt`, with its archive on this server. */
async function backupOnServer(takenAt: Date): Promise<Backup> {
  const filename = archiveName(takenAt);
  const bytes = `archive ${filename}`;
  await fs.mkdir(path.dirname(backupFilePath(filename)), { recursive: true });
  await fs.writeFile(backupFilePath(filename), bytes);
  const row = await insert(Backup, {
    filename,
    kind: "scheduled",
    status: "completed",
    errorMessage: "",
    copiesTracked: true,
    completedAt: takenAt,
    sizeBytes: Buffer.byteLength(bytes),
  });
  await AppDataSource.getRepository(Backup).update({ id: row.id }, { createdAt: takenAt });
  return AppDataSource.getRepository(Backup).findOneByOrFail({ id: row.id });
}

async function copyOf(
  backup: Backup,
  dest: BackupDestination,
  status: BackupCopyStatus,
  error = "",
): Promise<void> {
  await insert(BackupCopy, {
    backupId: backup.id,
    destinationId: dest.id,
    status,
    error,
    startedAt: null,
    copiedAt: null,
    checkedAt: null,
  });
}

/** A local destination on `dir` whose copies have been failing since `since`, last tried at `lastTried`. */
async function failingDestination(
  name: string,
  since: Date,
  lastTried: Date,
  extra: { dir?: string; enabled?: boolean } = {},
): Promise<BackupDestination> {
  const dest = await createDestination(
    { name, kind: "local", path: extra.dir ?? nasDir, enabled: extra.enabled ?? true },
    null,
  );
  await AppDataSource.getRepository(BackupDestination).update(
    { id: dest.id },
    {
      lastStatus: "error",
      lastError: "do_connect: Connection to 100.64.0.7 failed (Error NT_STATUS_IO_TIMEOUT)",
      failingSince: since,
      lastAttemptAt: lastTried,
      lastAlertedAt: since,
    },
  );
  return AppDataSource.getRepository(BackupDestination).findOneByOrFail({ id: dest.id });
}

async function copyStatus(
  backup: Backup,
  dest: BackupDestination,
): Promise<BackupCopyStatus | null> {
  return (
    (
      await AppDataSource.getRepository(BackupCopy).findOneBy({
        backupId: backup.id,
        destinationId: dest.id,
      })
    )?.status ?? null
  );
}

describe("when a failed copy is tried again", () => {
  const at = new Date("2026-11-22T06:52:00Z");

  test("a destination never tried is due at once", () => {
    assert.equal(copyRetryDueAt({ lastAttemptAt: null, failingSince: null }), null);
  });

  test("an hour after the first failure", () => {
    const due = copyRetryDueAt({ lastAttemptAt: at, failingSince: at });
    assert.equal(due?.getTime(), at.getTime() + MIN_RETRY_WAIT_MS);
  });

  test("then as long again as it had been failing, so each wait doubles", () => {
    const due = copyRetryDueAt({ lastAttemptAt: at, failingSince: hoursAgo(4, at.getTime()) });
    assert.equal(due?.getTime(), at.getTime() + 4 * HOUR_MS);
  });

  test("but never more than twelve hours apart, however long it has been failing", () => {
    const due = copyRetryDueAt({ lastAttemptAt: at, failingSince: hoursAgo(24 * 8, at.getTime()) });
    assert.equal(due?.getTime(), at.getTime() + MAX_RETRY_WAIT_MS);
    assert.equal(MAX_RETRY_WAIT_MS, 12 * HOUR_MS);
  });

  test("an hour after the last attempt on a destination that is working again", () => {
    const due = copyRetryDueAt({ lastAttemptAt: at, failingSince: null });
    assert.equal(due?.getTime(), at.getTime() + MIN_RETRY_WAIT_MS);
  });
});

describe("trying failed copies again", () => {
  test("copies the newest backup again where its copy failed, and the destination recovers", async () => {
    const backup = await backupOnServer(hoursAgo(3));
    const nas = await failingDestination("Synology", hoursAgo(2), hoursAgo(2));
    await copyOf(backup, nas, "failed", nas.lastError);

    assert.deepEqual(await retryFailedCopies(), [nas.id]);

    assert.equal(await copyStatus(backup, nas), "copied");
    assert.equal(
      await fs.readFile(path.join(nasDir, backup.filename), "utf8"),
      `archive ${backup.filename}`,
    );
    const after = await AppDataSource.getRepository(BackupDestination).findOneByOrFail({
      id: nas.id,
    });
    assert.equal(after.lastStatus, "ok");
    assert.equal(after.failingSince, null);
    assert.equal(after.lastError, "");
  });

  test("waits longer the longer a destination keeps failing", async () => {
    const backup = await backupOnServer(hoursAgo(12));
    // Failing for ten hours when it was last tried, an hour ago: not due for nine more.
    const nas = await failingDestination("Synology", hoursAgo(11), hoursAgo(1));
    await copyOf(backup, nas, "failed", nas.lastError);

    assert.deepEqual(await retryFailedCopies(), []);
    assert.equal(await copyStatus(backup, nas), "failed");
    assert.deepEqual(await fs.readdir(nasDir), []);

    // Nine hours on, it is.
    assert.deepEqual(await retryFailedCopies(new Date(Date.now() + 9 * HOUR_MS)), [nas.id]);
    assert.equal(await copyStatus(backup, nas), "copied");
  });

  test("a copy that fails again is recorded as failed, with the destination's reason", async () => {
    const backup = await backupOnServer(hoursAgo(3));
    const blocked = path.join(tempDir, "not-a-folder");
    await fs.writeFile(blocked, "");
    const nas = await failingDestination("Synology", hoursAgo(2), hoursAgo(2), { dir: blocked });
    await copyOf(backup, nas, "failed", nas.lastError);

    assert.deepEqual(await retryFailedCopies(), [nas.id]);

    assert.equal(await copyStatus(backup, nas), "failed");
    const after = await AppDataSource.getRepository(BackupDestination).findOneByOrFail({
      id: nas.id,
    });
    // Still the same run of failures, now tried once more.
    assert.equal(after.failingSince?.getTime(), nas.failingSince?.getTime());
    assert.ok(after.lastAttemptAt!.getTime() > nas.lastAttemptAt!.getTime());
    assert.notEqual(after.lastError, nas.lastError);
  });

  test("only the newest backup is tried again", async () => {
    const older = await backupOnServer(hoursAgo(30));
    const newest = await backupOnServer(hoursAgo(6));
    const nas = await failingDestination("Synology", hoursAgo(30), hoursAgo(5));
    await copyOf(older, nas, "failed", nas.lastError);
    await copyOf(newest, nas, "copied");

    assert.deepEqual(await retryFailedCopies(), []);
    assert.equal(await copyStatus(older, nas), "failed");
  });

  test("leaves alone a paused destination, and copies that were removed or never attempted", async () => {
    const backup = await backupOnServer(hoursAgo(3));
    const paused = await failingDestination("Paused", hoursAgo(2), hoursAgo(2), { enabled: false });
    await copyOf(backup, paused, "failed", paused.lastError);
    const removed = await failingDestination("Removed", hoursAgo(2), hoursAgo(2));
    await copyOf(backup, removed, "removed");
    await failingDestination("Never", hoursAgo(2), hoursAgo(2));

    assert.deepEqual(await retryFailedCopies(), []);
    assert.equal(await copyStatus(backup, paused), "failed");
  });

  test("waits while another copy is under way", async () => {
    const backup = await backupOnServer(hoursAgo(3));
    const nas = await failingDestination("Synology", hoursAgo(2), hoursAgo(2));
    await copyOf(backup, nas, "failed", nas.lastError);

    const copies = holdCopies();
    try {
      await startCopy(backup.id);
      await copies.reached("Synology");
      assert.deepEqual(await retryFailedCopies(), []);
    } finally {
      copies.release();
    }
  });

  test("nothing to try when the newest backup is no longer on this server", async () => {
    const backup = await backupOnServer(hoursAgo(3));
    const nas = await failingDestination("Synology", hoursAgo(2), hoursAgo(2));
    await copyOf(backup, nas, "failed", nas.lastError);
    await fs.rm(backupFilePath(backup.filename));

    assert.deepEqual(await retryFailedCopies(), []);
    assert.deepEqual(await plannedCopyRetries(), new Map());
  });
});

describe("what Admin → Backups is told", () => {
  test("the tick each failing destination will be tried again at", async () => {
    const backup = await backupOnServer(hoursAgo(3));
    const lastTried = new Date("2026-11-30T10:52:13");
    const now = new Date("2026-11-30T11:05:00");
    // Failing for three hours when last tried, so due at 13:52: the 13:20 tick
    // is too soon even ten minutes early, and 14:20 is the one.
    const nas = await failingDestination(
      "Synology",
      new Date(lastTried.getTime() - 3 * HOUR_MS),
      lastTried,
    );
    await copyOf(backup, nas, "failed", nas.lastError);

    const planned = await plannedCopyRetries(now);
    const expected = new Date("2026-11-30T14:20:00").getTime();
    assert.equal(planned.get(nas.id)?.getTime(), expected);
    assert.equal(
      serializeDestination(nas, planned.get(nas.id) ?? null).nextRetryAt?.getTime(),
      expected,
    );
  });

  test("a destination already due is tried at the next tick", async () => {
    const backup = await backupOnServer(hoursAgo(30));
    // Failing for ten hours when last tried, the evening before: long due.
    const nas = await failingDestination(
      "Synology",
      new Date("2026-11-29T05:00:00"),
      new Date("2026-11-29T15:00:00"),
    );
    await copyOf(backup, nas, "failed", nas.lastError);

    const planned = await plannedCopyRetries(new Date("2026-11-30T11:25:00"));
    assert.equal(planned.get(nas.id)?.getTime(), new Date("2026-11-30T12:20:00").getTime());
  });

  test("nothing for a destination whose copy of the newest backup arrived", async () => {
    const backup = await backupOnServer(hoursAgo(3));
    const nas = await failingDestination("Synology", hoursAgo(2), hoursAgo(2));
    await copyOf(backup, nas, "copied");

    assert.deepEqual(await plannedCopyRetries(), new Map());
  });
});
