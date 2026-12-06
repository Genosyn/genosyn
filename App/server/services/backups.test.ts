import assert from "node:assert/strict";
import fsSync from "node:fs";
import fs from "node:fs/promises";
import { randomBytes, randomUUID } from "node:crypto";
import type { IncomingMessage } from "node:http";
import os from "node:os";
import path from "node:path";
import { PassThrough, type Readable } from "node:stream";
import { after, afterEach, before, beforeEach, describe, test, type TestContext } from "node:test";
import type archiver from "archiver";
import * as archiverRuntime from "archiver";
import { config } from "../../config.js";
import { readZipFile, type ZipEntry } from "../lib/zipFile.js";
import { closeTestDb, initTestDb, resetTestDb } from "../test/dbHarness.js";
import { occupyThreadPool } from "../test/threadPool.js";
import { emptyZip, withDamagedEntry, zipOf } from "../test/zipFixtures.js";
import {
  INSTANCE_SECRETS_FILENAME,
  INSTANCE_SECRETS_SENTINEL_FILENAME,
  getEffectiveInstanceSecrets,
  resetInstanceSecretsCacheForTests,
} from "../lib/instanceSecrets.js";
import { AppDataSource } from "../db/datasource.js";
import { Backup } from "../db/entities/Backup.js";
import { BackupSchedule } from "../db/entities/BackupSchedule.js";
import { BackupError } from "./backupErrors.js";
import {
  backupDir,
  backupFilePath,
  bootBackups,
  getBackupSchedule,
  ingestUploadedArchive,
  isAlreadyCompressed,
  openFilesAhead,
  peakBackupBytes,
  restoreFromBackup,
  runBackup,
  setFreeSpaceForTests,
  setSnapshotBusyLimitForTests,
  setWriteStallLimitForTests,
  sweepOrphanedStagingArtifacts,
  writeCentralDirectoryInSteps,
} from "./backups.js";

type MutableConfig = {
  dataDir: string;
  db: {
    driver: "sqlite" | "postgres";
  };
};

const mutable = config as unknown as MutableConfig;
const DAY_MS = 24 * 60 * 60 * 1000;
const originalDataDir = config.dataDir;
const originalDriver = config.db.driver;
let tempDir = "";

before(async () => {
  await initTestDb();
  tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "genosyn-backup-"));
  mutable.dataDir = tempDir;
  // The test DB is in-memory, so there is no SQLite file to snapshot.
  mutable.db.driver = "postgres";
  resetInstanceSecretsCacheForTests();
});

beforeEach(async () => {
  await resetTestDb();
  await fs.rm(tempDir, { recursive: true, force: true });
  await fs.mkdir(path.join(tempDir, "companies", "release-lab"), {
    recursive: true,
  });
});

after(async () => {
  mutable.dataDir = originalDataDir;
  mutable.db.driver = originalDriver;
  resetInstanceSecretsCacheForTests();
  await closeTestDb();
  await fs.rm(tempDir, { recursive: true, force: true });
});

describe("backup archive generation", () => {
  test("creates a complete zip without recursively including the Backup directory", async () => {
    const markerPath = path.join(tempDir, "companies", "release-lab", "marker.txt");
    await fs.writeFile(markerPath, "release proof");

    getEffectiveInstanceSecrets();
    const backup = await runBackup("manual");
    assert.equal(backup.status, "completed");
    assert.ok(backup.sizeBytes > 0);

    const archivePath = backupFilePath(backup.filename);
    assert.equal((await fs.stat(archivePath)).mode & 0o777, 0o600);
    const names = (await archiveEntries(archivePath)).map((entry) => entry.path);
    assert.ok(names.includes("companies/release-lab/marker.txt"));
    assert.ok(names.includes(INSTANCE_SECRETS_FILENAME));
    assert.ok(names.includes(INSTANCE_SECRETS_SENTINEL_FILENAME));
    assert.equal(
      names.some((name) => name.startsWith("Backup/")),
      false,
    );

    assert.equal(
      await archiveText(archivePath, "companies/release-lab/marker.txt"),
      "release proof",
    );
  });

  test("leaves out a clone's or fetch's private workspace, and the SSH key in it", async () => {
    const employees = path.join(tempDir, "companies", "release-lab", "employees");
    const repositories = path.join(tempDir, ".private", "repositories", "company-1");
    const workspaces = [
      path.join(employees, ".genosyn-git-fetch-aB3dE6"),
      path.join(repositories, ".genosyn-git-fetch-fG7hI9"),
    ];
    for (const workspace of workspaces) {
      await fs.mkdir(path.join(workspace, "remote.git"), { recursive: true });
      await fs.writeFile(path.join(workspace, "ssh-key"), "private key");
      await fs.writeFile(path.join(workspace, "remote.git", "HEAD"), "ref: refs/heads/main\n");
    }
    await fs.mkdir(path.join(employees, "jamie", "repos"), { recursive: true });
    await fs.writeFile(path.join(employees, "jamie", "repos", "kept.txt"), "kept");

    const backup = await runBackup("manual");
    const names = (await archiveEntries(backupFilePath(backup.filename))).map((e) => e.path);
    assert.ok(names.includes("companies/release-lab/employees/jamie/repos/kept.txt"));
    assert.deepEqual(
      names.filter((name) => name.includes(".genosyn-git-fetch-") || name.endsWith("ssh-key")),
      [],
    );
  });
});

describe("an automatic backup that can't fit", () => {
  const LAST_ARCHIVE = "backup-2026-01-01-060000.zip";

  /** A finished backup too large for any disk this test runs on. */
  async function lastBackupLargerThanAnyDisk(kind: Backup["kind"] = "scheduled"): Promise<void> {
    await AppDataSource.getRepository(Backup).save(
      AppDataSource.getRepository(Backup).create({
        filename: LAST_ARCHIVE,
        kind,
        status: "completed",
        sizeBytes: 2 ** 52,
        errorMessage: "",
        completedAt: new Date(),
      }),
    );
  }

  test("fails at once, saying how much room it needs, and writes nothing", async () => {
    await lastBackupLargerThanAnyDisk();
    await assert.rejects(runBackup("scheduled"), /free, but this backup needs about/);

    const failed = await AppDataSource.getRepository(Backup).findOneByOrFail({ status: "failed" });
    assert.equal(failed.kind, "scheduled");
    assert.match(failed.errorMessage, /This server has .* free, but this backup needs about/);
    assert.match(failed.errorMessage, /Back up now tries regardless/);
    assert.deepEqual(await fs.readdir(backupDir()), []);
  });

  test("Back up now tries regardless: that size goes stale after a clean-up", async () => {
    await lastBackupLargerThanAnyDisk();
    const backup = await runBackup("manual");
    assert.equal(backup.status, "completed");
    assert.ok(fsSync.existsSync(backupFilePath(backup.filename)));
  });

  test("an uploaded archive says nothing about the size of the next backup", async () => {
    await lastBackupLargerThanAnyDisk("uploaded");
    const backup = await runBackup("scheduled");
    assert.equal(backup.status, "completed");
  });

  test("the first backup, with nothing to go by, runs", async () => {
    const backup = await runBackup("scheduled");
    assert.equal(backup.status, "completed");
  });

  test("counts the database once: its snapshot never sits beside the whole archive", () => {
    // One install: a 28 GB database in 64 GB archives. The finished archive is the peak.
    assert.equal(peakBackupBytes(28, 64), 64);
    // A database that dwarfs the rest: its snapshot beside its compressed copy.
    assert.equal(peakBackupBytes(50, 15), 65);
    // The first backup, with nothing to go by.
    assert.equal(peakBackupBytes(10, 0), 10);
    assert.equal(peakBackupBytes(0, 0), 0);
  });

  test("deletes backups past the retention window before measuring the room left", async () => {
    const sched = await getBackupSchedule();
    await AppDataSource.getRepository(BackupSchedule).save({
      ...sched,
      retentionEnabled: true,
      retentionDays: 3,
    });
    const repo = AppDataSource.getRepository(Backup);
    await fs.mkdir(backupDir(), { recursive: true });
    // Taken three days ago, a minute later in the day than this one starts:
    // the backup this one replaces, so it goes now rather than in an hour.
    const expired = "backup-2026-01-01-060000.zip";
    await fs.writeFile(backupFilePath(expired), "expired archive");
    const old = await repo.save(
      repo.create({
        filename: expired,
        kind: "scheduled",
        status: "completed",
        sizeBytes: 15,
        errorMessage: "",
        completedAt: new Date(),
      }),
    );
    await repo.update({ id: old.id }, { createdAt: new Date(Date.now() - 3 * DAY_MS + 60_000) });
    // The newest, too large for any disk, so this backup still can't fit.
    const newest = "backup-2026-01-03-060000.zip";
    await fs.writeFile(backupFilePath(newest), await zipOf({ "app.sqlite": "database" }));
    await repo.save(
      repo.create({
        filename: newest,
        kind: "scheduled",
        status: "completed",
        sizeBytes: 2 ** 52,
        errorMessage: "",
        completedAt: new Date(),
      }),
    );

    await assert.rejects(
      runBackup("scheduled"),
      /The one backup kept here takes .*, and stays until a newer one is complete/,
    );

    assert.equal(await exists(backupFilePath(expired)), false, "the expired backup was still taking room");
    assert.equal(await repo.findOneBy({ filename: expired }), null);
    assert.equal(await exists(backupFilePath(newest)), true, "the newest backup must stay");
  });
});

describe("the room a backup leaves free", () => {
  afterEach(() => setFreeSpaceForTests());

  test("a backup doesn't start on a disk already down to it", async () => {
    setFreeSpaceForTests({ read: async () => 512 * 1024 ** 2 });

    await assert.rejects(
      runBackup("manual"),
      /a backup stops rather than leave less than 2\.0 GB for the database/,
    );

    const failed = await AppDataSource.getRepository(Backup).findOneByOrFail({ status: "failed" });
    assert.match(failed.errorMessage, /This server is down to 512 MB free/);
    assert.deepEqual(await fs.readdir(backupDir()), []);
  });

  test("stops part-way when the disk runs low, and leaves nothing behind", async () => {
    getEffectiveInstanceSecrets();
    // Enough to keep the archive busy for a while after the snapshot lands.
    await fs.writeFile(
      path.join(tempDir, "companies", "release-lab", "recording.bin"),
      randomBytes(24 * 1024 * 1024),
    );
    let low = false;
    setFreeSpaceForTests({ checkMs: 5, read: async () => (low ? 1024 : 1024 ** 4) });
    // Something else on the host fills the disk while the archive is written.
    const restore = patchSnapshot(() => {
      low = true;
    });
    try {
      await assert.rejects(
        withSqliteDriver(() => runBackup("manual")),
        /This server is down to 1\.0 KB free/,
      );
    } finally {
      restore();
    }

    assert.deepEqual(await listBackupDir(), [], "the stopped backup left files behind");
  });

  test("stopped before its archive's file is open, still leaves nothing behind", async (t) => {
    getEffectiveInstanceSecrets();
    const restore = stopWhenSnapshotLands();
    // The open runs once everything already queued has: after the run has
    // failed, or while it waits on it.
    const file = putOffArchiveOpen(t, (open) => setImmediate(open));
    try {
      await assert.rejects(
        withSqliteDriver(() => runBackup("manual")),
        /This server is down to 1\.0 KB free/,
      );
    } finally {
      restore();
    }
    await file.settled();

    assert.deepEqual(await listBackupDir(), [], "the stopped backup left its .part behind");
  });

  test("a disk that never opens the archive's file can't hold a stopped backup for good", async (t) => {
    getEffectiveInstanceSecrets();
    const restore = stopWhenSnapshotLands();
    // A stuck disk, back only long after the run should have given up on it.
    let diskBack = false;
    let comeBack: NodeJS.Timeout | undefined;
    const file = putOffArchiveOpen(t, (open) => {
      comeBack = setTimeout(() => {
        diskBack = true;
        open();
      }, 10_000);
    });
    setWriteStallLimitForTests(50);
    try {
      await assert.rejects(
        withSqliteDriver(() => runBackup("manual")),
        /This server is down to 1\.0 KB free/,
      );
    } finally {
      setWriteStallLimitForTests(null);
      restore();
    }

    assert.equal(diskBack, false, "the stopped backup waited on a stuck disk");
    clearTimeout(comeBack);
    file.openNow();
    await file.settled();
  });
});

describe("what goes into the archive, and how", () => {
  test("the database goes first, and its snapshot's file is gone before anything else is read", async (t) => {
    getEffectiveInstanceSecrets();
    await fs.writeFile(path.join(tempDir, "companies", "release-lab", "marker.txt"), "marker");
    let stagingPath = "";
    const restore = patchSnapshot((dest) => {
      stagingPath = dest;
    });
    // The walk of the data directory starts once the database is queued.
    let snapshotOnDiskDuringWalk: boolean | null = null;
    const readdir = fsSync.promises.readdir.bind(fsSync.promises) as (
      ...args: unknown[]
    ) => Promise<unknown>;
    t.mock.method(fsSync.promises, "readdir", (...args: unknown[]) => {
      if (snapshotOnDiskDuringWalk === null && args[0] === tempDir) {
        snapshotOnDiskDuringWalk = fsSync.existsSync(stagingPath);
      }
      return readdir(...args);
    });

    let backup;
    try {
      backup = await withSqliteDriver(() => runBackup("manual"));
    } finally {
      restore();
    }

    assert.notEqual(stagingPath, "", "never observed a staged snapshot");
    assert.equal(snapshotOnDiskDuringWalk, false, "the snapshot's file sat beside the archive");
    const entries = await archiveEntries(backupFilePath(backup.filename));
    assert.equal(entries[0]?.path, "app.sqlite");
    assert.ok(entries[0].uncompressedSize > 0, "the archive lost its database snapshot");
    assert.ok(entries.some((entry) => entry.path === "companies/release-lab/marker.txt"));
  });

  test("what is compressed already is stored as it is, and comes back byte for byte", async () => {
    const repo = path.join(tempDir, "companies", "release-lab", "employees", "jamie", "repo");
    const files = {
      pack: path.join(repo, ".git", "objects", "pack", "pack-1.pack"),
      loose: path.join(repo, ".git", "objects", "ab", "cdef0123"),
      readme: path.join(repo, "README.md"),
    };
    const pack = randomBytes(64 * 1024);
    for (const file of Object.values(files)) await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(files.pack, pack);
    await fs.writeFile(files.loose, randomBytes(512));
    await fs.writeFile(files.readme, "hello\n".repeat(2000));

    const backup = await runBackup("manual");

    const base = "companies/release-lab/employees/jamie/repo";
    const archived = await readZipFile(backupFilePath(backup.filename), async (zip) => {
      const method = (name: string) =>
        (zip.entries.find((entry) => entry.path === name) as unknown as { compressionMethod: number })
          ?.compressionMethod;
      const packEntry = zip.entries.find((entry) => entry.path === `${base}/.git/objects/pack/pack-1.pack`)!;
      return {
        pack: method(`${base}/.git/objects/pack/pack-1.pack`),
        loose: method(`${base}/.git/objects/ab/cdef0123`),
        readme: method(`${base}/README.md`),
        packBytes: await zip.read(packEntry),
      };
    });
    const STORED = 0;
    const DEFLATED = 8;
    assert.equal(archived.pack, STORED);
    assert.equal(archived.loose, STORED);
    assert.equal(archived.readme, DEFLATED);
    assert.deepEqual(archived.packBytes, pack);
  });

  test("knows what is compressed already", () => {
    for (const name of [
      "companies/a/employees/b/repo/.git/objects/pack/pack-1.pack",
      "companies/a/employees/b/repo/.git/objects/ab/cdef0123",
      ".private/repositories/c/remote.git/objects/ab/cdef0123",
      ".private/browser-recordings/c/run/session.MP4",
      "companies/a/attachments/photo.jpeg",
      "companies/a/attachments/export.tar.gz",
      "companies/a/attachments/report.docx",
    ]) {
      assert.equal(isAlreadyCompressed(name), true, name);
    }
    for (const name of [
      "app.sqlite",
      "companies/a/employees/b/repo/.git/index",
      "companies/a/employees/b/repo/.git/config",
      "companies/a/employees/b/repo/src/index.ts",
      "companies/a/employees/b/repo/objects/thing.json",
      "companies/a/employees/b/repo/.gitignore",
    ]) {
      assert.equal(isAlreadyCompressed(name), false, name);
    }
  });
});

/** An archive that only queues what it is handed, so a test decides when each file is read and written. */
function queueingArchive() {
  const queued: Array<{ name: string; source: Readable }> = [];
  const entryListeners: Array<() => void> = [];
  const archive = {
    append(source: unknown, data?: { name?: string }) {
      queued.push({ name: data?.name ?? "", source: source as Readable });
      return archive as never;
    },
    on(_event: "entry", listener: () => void) {
      entryListeners.push(listener);
    },
  };
  const writeOne = () => {
    for (const listener of entryListeners) listener();
  };
  return { archive, queued, writeOne };
}

async function readAll(source: Readable): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of source) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks).toString("utf8");
}

describe("files that change while a backup is written", () => {
  test("leaves out a file deleted before its turn, and archives one deleted after it was opened", async () => {
    const dir = path.join(tempDir, "companies", "release-lab");
    const [recording, reflog, notes] = ["recording.mp4.part", "reflog", "notes.txt"].map((name) =>
      path.join(dir, name),
    );
    await fs.writeFile(recording, "recording");
    await fs.writeFile(reflog, "reflog");
    await fs.writeFile(notes, "notes");
    const { archive, queued, writeOne } = queueingArchive();
    const files = openFilesAhead(archive, 2);

    await files.add(recording, "recording.mp4.part");
    // The recording finishes and is renamed: the open file is still read whole.
    await fs.rename(recording, path.join(dir, "recording.mp4"));
    await files.add(reflog, "reflog");
    // Two are waiting, so the third waits its turn — and is pruned meanwhile.
    let thirdAdded = false;
    const third = files.add(notes, "notes.txt").then(() => {
      thirdAdded = true;
    });
    await fs.rm(notes);
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.equal(thirdAdded, false);

    assert.equal(await readAll(queued[0].source), "recording");
    writeOne();
    await third;

    assert.deepEqual(
      queued.map((entry) => entry.name),
      ["recording.mp4.part", "reflog"],
    );
    assert.equal(await readAll(queued[1].source), "reflog");
  });

  test("writes a whole archive while files are renamed and deleted around it", async () => {
    const dir = path.join(tempDir, "companies", "release-lab");
    const big = path.join(dir, "big.bin");
    await fs.writeFile(big, randomBytes(4 * 1024 * 1024));
    const [renamed, kept, pruned] = ["renamed.txt", "kept.txt", "pruned.txt"].map((name) =>
      path.join(dir, name),
    );
    for (const file of [renamed, kept, pruned]) await fs.writeFile(file, path.basename(file));
    const zipPath = path.join(tempDir, "volatile.zip");
    const archive = new (
      archiverRuntime as unknown as { ZipArchive: new () => archiver.Archiver }
    ).ZipArchive();
    const written = new Promise<void>((resolve, reject) => {
      const output = fsSync
        .createWriteStream(zipPath)
        .on("close", () => resolve())
        .on("error", reject);
      archive.on("error", reject);
      archive.pipe(output);
    });
    const files = openFilesAhead(archive, 2);

    await files.add(big, "big.bin");
    await files.add(renamed, "renamed.txt");
    await fs.rename(renamed, `${renamed}.done`);
    await fs.rm(pruned);
    await files.add(kept, "kept.txt");
    await files.add(pruned, "pruned.txt");
    await archive.finalize();
    await written;

    assert.deepEqual(
      (await archiveEntries(zipPath)).map((entry) => entry.path),
      ["big.bin", "renamed.txt", "kept.txt"],
    );
    assert.equal(await archiveText(zipPath, "renamed.txt"), "renamed.txt");
  });

  test("closes the files still waiting when the backup stops", async () => {
    const marker = path.join(tempDir, "companies", "release-lab", "marker.txt");
    await fs.writeFile(marker, "marker");
    const { archive, queued } = queueingArchive();
    const files = openFilesAhead(archive, 1);
    await files.add(marker, "first");
    const waiting = files.add(marker, "second");

    files.close();
    await waiting;

    assert.equal(files.closed, true);
    assert.deepEqual(
      queued.map((entry) => entry.name),
      ["first"],
    );
    assert.equal(queued[0].source.destroyed, true);
  });
});

/**
 * What a backup holds in memory.
 *
 * One install restarted every 90 minutes for a week, with `JavaScript heap out
 * of memory`, and every Run in flight ended in error each time. The archive was
 * nearly written when it happened, and each boot started the backup again. Two
 * things grew with the number of files, and only their sum hit the limit: the
 * walk ran ahead of the compressor without bound, because a small file is read
 * whole and closes long before it is written; and ending the archive queued
 * about 20 small writes per file in one synchronous loop.
 */
describe("the memory a backup holds", () => {
  function newArchive(options?: archiver.ArchiverOptions): archiver.Archiver {
    return new (
      archiverRuntime as unknown as {
        ZipArchive: new (options?: archiver.ArchiverOptions) => archiver.Archiver;
      }
    ).ZipArchive(options);
  }

  /** Pipe `archive` to a file at `zipPath`; settles once the file is closed. */
  function writeTo(archive: archiver.Archiver, zipPath: string): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      const output = fsSync
        .createWriteStream(zipPath)
        .on("close", () => resolve())
        .on("error", reject);
      archive.on("error", reject);
      archive.pipe(output);
    });
  }

  test("a small file keeps its place until the archive has written it", async () => {
    const dir = path.join(tempDir, "companies", "release-lab");
    const [first, second] = ["first.txt", "second.txt"].map((name) => path.join(dir, name));
    await fs.writeFile(first, "first");
    await fs.writeFile(second, "second");
    const { archive, queued, writeOne } = queueingArchive();
    const files = openFilesAhead(archive, 1);

    await files.add(first, "first.txt");
    // Read whole and closed, which is all the archive's buffers need of a small
    // file: it is still only in memory, waiting for its turn to be compressed.
    assert.equal(await readAll(queued[0].source), "first");
    assert.equal(queued[0].source.destroyed, true);

    let secondAdded = false;
    const next = files.add(second, "second.txt").then(() => {
      secondAdded = true;
    });
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.equal(secondAdded, false, "the walk ran ahead of what the archive had written");

    writeOne();
    await next;
    assert.equal(queued.length, 2);
  });

  test("the walk stays within the limit of a real archive", async () => {
    const dir = path.join(tempDir, "companies", "release-lab", "checkout");
    await fs.mkdir(dir, { recursive: true });
    const count = 300;
    await Promise.all(
      Array.from({ length: count }, (_, i) =>
        fs.writeFile(path.join(dir, `file-${i}.txt`), `file ${i}`),
      ),
    );
    const zipPath = path.join(tempDir, "checkout.zip");
    const archive = newArchive();
    const written = writeTo(archive, zipPath);
    let handedOver = 0;
    let archived = 0;
    let furthestAhead = 0;
    const append = archive.append.bind(archive);
    archive.append = ((...args: Parameters<typeof append>) => {
      handedOver += 1;
      furthestAhead = Math.max(furthestAhead, handedOver - archived);
      return append(...args);
    }) as typeof archive.append;
    archive.on("entry", () => {
      archived += 1;
    });
    const ahead = 4;
    const files = openFilesAhead(archive, ahead);

    for (let i = 0; i < count; i += 1) {
      await files.add(path.join(dir, `file-${i}.txt`), `file-${i}.txt`);
    }
    await archive.finalize();
    await written;

    assert.ok(furthestAhead <= ahead, `the walk got ${furthestAhead} files ahead of the archive`);
    assert.equal((await archiveEntries(zipPath)).length, count);
    assert.equal(await archiveText(zipPath, `file-${count - 1}.txt`), `file ${count - 1}`);
  });

  for (const forceZip64 of [false, true]) {
    test(`writes the central directory only as fast as the disk takes it${forceZip64 ? ", in zip64" : ""}`, async () => {
      const zipPath = path.join(tempDir, "many.zip");
      // A smaller buffer than the 1 MB default, so that a few thousand entries
      // are many times what the stream is meant to hold.
      const archive = newArchive({ store: true, forceZip64, highWaterMark: 4 * 1024 });
      writeCentralDirectoryInSteps(archive);
      // The private names writeCentralDirectoryInSteps relies on: this is the
      // test that fails if an upgrade of archiver changes them.
      const engine = (
        archive as unknown as {
          _module: {
            engine: {
              isZip64(): boolean;
              writableLength: number;
              writableHighWaterMark: number;
              _writeCentralFileHeader(entry: unknown): void;
            };
          };
        }
      )._module.engine;
      let headers = 0;
      let mostQueued = 0;
      const writeHeader = engine._writeCentralFileHeader.bind(engine);
      engine._writeCentralFileHeader = (entry) => {
        writeHeader(entry);
        headers += 1;
        mostQueued = Math.max(mostQueued, engine.writableLength);
      };
      const written = writeTo(archive, zipPath);
      const count = 3000;
      for (let i = 0; i < count; i += 1) {
        archive.append(Buffer.from(`file ${i}`), { name: `dir/file-${i}.txt` });
      }

      await archive.finalize();
      await written;

      assert.equal(headers, count);
      assert.equal(engine.isZip64(), forceZip64);
      assert.ok(
        mostQueued <= 2 * engine.writableHighWaterMark,
        `${mostQueued} bytes of central directory queued at once`,
      );
      const entries = await archiveEntries(zipPath);
      assert.equal(entries.length, count);
      assert.equal(await archiveText(zipPath, `dir/file-${count - 1}.txt`), `file ${count - 1}`);
    });
  }
});

/**
 * Regression coverage for the staging-snapshot leak.
 *
 * Each run stages a snapshot of the database at
 * `Backup/.staging-<id>.sqlite` before zipping it. That snapshot is the size of
 * the whole database, and two things used to strand copies of it forever:
 *
 *   1. the cleanup ran only in `runBackupInner`'s `finally`, which a SIGKILL
 *      (container restart, OOM killer) skips entirely — and nothing else ever
 *      looked for the leftovers;
 *   2. the cleanup unlinked only the `.sqlite`, so the rollback journal
 *      written beside it survived *every* run, successful or not.
 *
 * On a real install that reached 121 GB of stranded snapshots.
 */

/** Absolute path of a plausible staging snapshot nobody owns. */
function orphanStagingPath(id = randomUUID()): string {
  return path.join(backupDir(), `.staging-${id}.sqlite`);
}

async function writeFileEnsuringDir(abs: string, contents: string): Promise<void> {
  await fs.mkdir(path.dirname(abs), { recursive: true });
  await fs.writeFile(abs, contents);
}

async function exists(abs: string): Promise<boolean> {
  try {
    await fs.stat(abs);
    return true;
  } catch {
    return false;
  }
}

async function listBackupDir(): Promise<string[]> {
  try {
    return (await fs.readdir(backupDir())).sort();
  } catch {
    return [];
  }
}

/** What an archive lists, read the way the App reads one. */
function archiveEntries(abs: string): Promise<ZipEntry[]> {
  return readZipFile(abs, async (zip) => zip.entries);
}

/** The text of the archive's entry at `name`, if it lists one. */
function archiveText(abs: string, name: string): Promise<string | undefined> {
  return readZipFile(abs, async (zip) => {
    const entry = zip.entries.find((listed) => listed.path === name);
    return entry && (await zip.read(entry)).toString("utf8");
  });
}

/** An upload of `bytes`, the way the upload route hands one over. */
function uploadOf(bytes: Buffer): IncomingMessage {
  const body = Object.assign(new PassThrough(), {
    headers: { "content-length": String(bytes.length) },
  });
  body.end(bytes);
  return body as unknown as IncomingMessage;
}

/** Run `fn` with the SQLite snapshot path enabled, restoring the driver after. */
async function withSqliteDriver<T>(fn: () => Promise<T>): Promise<T> {
  const previous = mutable.db.driver;
  mutable.db.driver = "sqlite";
  try {
    return await fn();
  } finally {
    mutable.db.driver = previous;
  }
}

/**
 * Replace `AppDataSource.createQueryRunner` so the SQL a run issues can be
 * observed or subverted. Returns a restore function. The real runner still
 * does the work unless `onQuery` throws.
 */
function patchQuery(onQuery: (sql: string, params: unknown[]) => void | Promise<void>): () => void {
  type Runner = ReturnType<typeof AppDataSource.createQueryRunner>;
  const originalCreate = AppDataSource.createQueryRunner.bind(AppDataSource);
  // better-sqlite3 hands back one shared query runner, so a wrapper installed
  // on the instance outlives this patch unless every one is put back — left
  // alone they stack, and a later test inherits this test's behaviour.
  const wrapped: Array<{ runner: Runner; query: Runner["query"] }> = [];

  (AppDataSource as unknown as { createQueryRunner: unknown }).createQueryRunner = () => {
    const runner = originalCreate();
    const originalQuery = runner.query.bind(runner);
    wrapped.push({ runner, query: runner.query });
    // Forward every argument: TypeORM passes a third `useStructuredResult`
    // flag on the read path, and swallowing it breaks unrelated queries.
    runner.query = async (...args: Parameters<Runner["query"]>) => {
      const result = await originalQuery(...args);
      const [sql, params] = args;
      if (typeof sql === "string") {
        await onQuery(sql, (params as unknown[] | undefined) ?? []);
      }
      return result;
    };
    return runner;
  };

  return () => {
    (AppDataSource as unknown as { createQueryRunner: unknown }).createQueryRunner = originalCreate;
    for (const entry of wrapped.reverse()) entry.runner.query = entry.query;
    wrapped.length = 0;
  };
}

/**
 * Wrap the better-sqlite3 handle's `backup()` — the call that stages the
 * snapshot — so a test can observe or subvert the moment it lands. Returns a
 * restore function. The real backup still does the work unless `onSnapshot`
 * throws.
 */
function patchSnapshot(onSnapshot: (dest: string) => void | Promise<void>): () => void {
  type Handle = { backup(dest: string, ...rest: unknown[]): Promise<unknown> };
  const handle = (AppDataSource.driver as unknown as { databaseConnection: Handle })
    .databaseConnection;
  const hadOwn = Object.prototype.hasOwnProperty.call(handle, "backup");
  const original = handle.backup;
  handle.backup = async function (this: Handle, dest: string, ...rest: unknown[]) {
    const result = await original.call(this, dest, ...rest);
    await onSnapshot(String(dest));
    return result;
  };
  return () => {
    if (hadOwn) handle.backup = original;
    else delete (handle as Partial<Handle>).backup;
  };
}

/**
 * Have the disk fill while the database is copied, so the backup has been
 * stopped for low space by the time its archive starts. Returns a function
 * that puts the snapshot back; `setFreeSpaceForTests()` restores the disk.
 */
function stopWhenSnapshotLands(): () => void {
  let low = false;
  let sawLow = () => {};
  const lowSeen = new Promise<void>((resolve) => {
    sawLow = resolve;
  });
  setFreeSpaceForTests({
    checkMs: 5,
    read: async () => {
      if (!low) return 1024 ** 4;
      sawLow();
      return 1024;
    },
  });
  return patchSnapshot(async () => {
    low = true;
    await lowSeen;
    // The guard records the stop a moment after it reads the free space.
    await new Promise<void>((resolve) => setImmediate(resolve));
  });
}

/**
 * Put off the open that creates an archive's `.part`: libuv's thread pool runs
 * it, and a busy server gets to it late. Once the archive asks for its file,
 * `schedule` is handed the open and decides when it runs.
 */
function putOffArchiveOpen(
  t: TestContext,
  schedule: (open: () => void) => void,
): {
  /** Run the open now, or as soon as the archive asks for it. */
  openNow(): void;
  /** Resolves once the open has run, or at once if the archive never asked for it. */
  settled(): Promise<void>;
} {
  const realOpen = fsSync.open as unknown as (...args: unknown[]) => void;
  let open: (() => void) | null = null;
  let now = false;
  let markOpened = () => {};
  const opened = new Promise<void>((resolve) => {
    markOpened = resolve;
  });
  t.mock.method(fsSync, "open", (...args: unknown[]) => {
    if (!String(args[0]).endsWith(".zip.part")) return realOpen(...args);
    const done = args.pop() as (...result: unknown[]) => void;
    let started = false;
    open = () => {
      if (started) return;
      started = true;
      realOpen(...args, (...result: unknown[]) => {
        done(...result);
        markOpened();
      });
    };
    if (now) open();
    else schedule(open);
  });
  return {
    openNow() {
      now = true;
      open?.();
    },
    async settled() {
      // A file stream asks for its file a tick after it is made.
      await new Promise<void>((resolve) => setImmediate(resolve));
      if (open) await opened;
    },
  };
}

describe("staging snapshot sweep", () => {
  test("removes an orphaned staging snapshot left by a killed run", async () => {
    const orphan = orphanStagingPath();
    await writeFileEnsuringDir(orphan, "pretend 15GB snapshot");

    assert.equal(sweepOrphanedStagingArtifacts(), 1);
    assert.equal(await exists(orphan), false);
  });

  test("removes the SQLite sidecars that used to survive every run", async () => {
    const base = orphanStagingPath();
    const sidecars = ["-journal", "-wal", "-shm"].map((suffix) => `${base}${suffix}`);
    await writeFileEnsuringDir(base, "snapshot");
    for (const sidecar of sidecars) await writeFileEnsuringDir(sidecar, "sidecar");

    assert.equal(sweepOrphanedStagingArtifacts(), 4);
    for (const abs of [base, ...sidecars]) {
      assert.equal(await exists(abs), false, `${path.basename(abs)} should be gone`);
    }
  });

  test("sweeps a sidecar whose snapshot is already gone", async () => {
    // Exactly the state the old cleanup left behind: the `.sqlite` was
    // unlinked by the `finally`, the journal beside it was not.
    const stranded = `${orphanStagingPath()}-journal`;
    await writeFileEnsuringDir(stranded, "orphaned journal");

    assert.equal(sweepOrphanedStagingArtifacts(), 1);
    assert.equal(await exists(stranded), false);
  });

  test("clears a whole backlog of stranded snapshots in one pass", async () => {
    const orphans = Array.from({ length: 9 }, () => orphanStagingPath());
    for (const orphan of orphans) await writeFileEnsuringDir(orphan, "snapshot");

    assert.equal(sweepOrphanedStagingArtifacts(), 9);
    assert.deepEqual(await listBackupDir(), []);
  });

  test("never touches archives or unrelated files", async () => {
    const keep = [
      path.join(backupDir(), "backup-2026-08-21-145706.zip"),
      path.join(backupDir(), "uploaded-2026-05-04-161705.zip"),
      path.join(backupDir(), "backup-2026-09-02-195253.zip.part"),
      path.join(backupDir(), "notes.txt"),
      path.join(backupDir(), "staging-without-leading-dot.sqlite"),
    ];
    for (const abs of keep) await writeFileEnsuringDir(abs, "keep me");
    const orphan = orphanStagingPath();
    await writeFileEnsuringDir(orphan, "snapshot");

    assert.equal(sweepOrphanedStagingArtifacts(), 1);
    assert.equal(await exists(orphan), false);
    for (const abs of keep) {
      assert.equal(await exists(abs), true, `${path.basename(abs)} must survive the sweep`);
    }
  });

  test("is idempotent and a no-op on a clean directory", async () => {
    await writeFileEnsuringDir(orphanStagingPath(), "snapshot");
    assert.equal(sweepOrphanedStagingArtifacts(), 1);
    assert.equal(sweepOrphanedStagingArtifacts(), 0);
    assert.equal(sweepOrphanedStagingArtifacts(), 0);
  });

  test("does not throw when the Backup directory does not exist", async () => {
    await fs.rm(backupDir(), { recursive: true, force: true });
    assert.equal(sweepOrphanedStagingArtifacts(), 0);
  });
});

describe("backup run staging hygiene", () => {
  test("leaves no staging artifact behind after a successful SQLite run", async () => {
    getEffectiveInstanceSecrets();

    const backup = await withSqliteDriver(() => runBackup("manual"));
    assert.equal(backup.status, "completed");

    const leftovers = (await listBackupDir()).filter((name) => name.startsWith(".staging-"));
    assert.deepEqual(leftovers, [], `staging artifacts survived the run: ${leftovers.join(", ")}`);
  });

  test("removes the journal SQLite leaves beside the snapshot", async () => {
    getEffectiveInstanceSecrets();

    // Whether writing the snapshot leaves a journal is a SQLite build detail,
    // so plant one at the moment the snapshot lands rather than depending on it.
    let stagedJournal = "";
    const restore = patchSnapshot(async (dest) => {
      stagedJournal = `${dest}-journal`;
      await fs.writeFile(stagedJournal, "rollback journal");
    });

    try {
      const backup = await withSqliteDriver(() => runBackup("manual"));
      assert.equal(backup.status, "completed");
    } finally {
      restore();
    }

    assert.notEqual(stagedJournal, "", "the snapshot patch never fired");
    assert.equal(await exists(stagedJournal), false, "the staging journal was left behind");
  });

  test("still ships the snapshot as app.sqlite once cleanup is in play", async () => {
    getEffectiveInstanceSecrets();
    const marker = path.join(tempDir, "companies", "release-lab", "marker.txt");
    await fs.writeFile(marker, "snapshot proof");

    const backup = await withSqliteDriver(() => runBackup("manual"));
    const names = (await archiveEntries(backupFilePath(backup.filename))).map(
      (entry) => entry.path,
    );

    assert.ok(names.includes("app.sqlite"), "the archive lost its database snapshot");
    assert.ok(names.includes("companies/release-lab/marker.txt"));
    assert.equal(
      names.some((name) => name.includes(".staging-")),
      false,
      "staging artifacts must never be archived",
    );
  });

  test("cleans up the snapshot when the run fails", async () => {
    getEffectiveInstanceSecrets();

    // Write the snapshot, then blow up — the shape of a run that dies after
    // staging. The `finally` must still collect it.
    const restore = patchSnapshot(async (dest) => {
      await fs.writeFile(dest, "half-staged snapshot");
      await fs.writeFile(`${dest}-journal`, "rollback journal");
      throw new Error("simulated snapshot failure");
    });

    try {
      await assert.rejects(
        withSqliteDriver(() => runBackup("manual")),
        /simulated snapshot failure/,
      );
    } finally {
      restore();
    }

    const leftovers = (await listBackupDir()).filter((name) => name.startsWith(".staging-"));
    assert.deepEqual(leftovers, [], `failed run stranded: ${leftovers.join(", ")}`);
  });

  test("sweeps snapshots stranded by an earlier killed run before staging its own", async () => {
    getEffectiveInstanceSecrets();
    const stranded = Array.from({ length: 3 }, () => orphanStagingPath());
    for (const orphan of stranded) await writeFileEnsuringDir(orphan, "snapshot from a dead run");

    const backup = await runBackup("manual");
    assert.equal(backup.status, "completed");

    for (const orphan of stranded) {
      assert.equal(await exists(orphan), false, `${path.basename(orphan)} should have been swept`);
    }
  });

  test("refuses to sweep the snapshot of a run that is still in flight", async () => {
    getEffectiveInstanceSecrets();

    // Sweep from inside the run, at the one moment the live snapshot is on
    // disk. Without the in-flight guard this deletes the file the run is about
    // to archive.
    let sweptDuringRun = -1;
    let snapshotPresentDuringRun = false;
    const restore = patchSnapshot(async (dest) => {
      snapshotPresentDuringRun = await exists(dest);
      sweptDuringRun = sweepOrphanedStagingArtifacts();
      assert.equal(await exists(dest), true, "the live snapshot was swept out from under the run");
    });

    let backup;
    try {
      backup = await withSqliteDriver(() => runBackup("manual"));
    } finally {
      restore();
    }

    assert.equal(snapshotPresentDuringRun, true, "expected a staged snapshot mid-run");
    assert.equal(sweptDuringRun, 0, "the sweep must skip a live run's snapshot");
    assert.equal(backup.status, "completed");

    const entries = await archiveEntries(backupFilePath(backup.filename));
    assert.ok(entries.some((entry) => entry.path === "app.sqlite"));
  });

  test("releases the in-flight marker once the run is over", async () => {
    getEffectiveInstanceSecrets();

    let stagingPath = "";
    const restore = patchSnapshot((dest) => {
      stagingPath = dest;
    });
    try {
      await withSqliteDriver(() => runBackup("manual"));
    } finally {
      restore();
    }
    assert.notEqual(stagingPath, "", "never observed a staging path");

    // A later run reusing that exact path must be sweepable, or a single
    // backup would pin it as un-collectable for the life of the process.
    await writeFileEnsuringDir(stagingPath, "debris reusing the old id");
    assert.equal(sweepOrphanedStagingArtifacts(), 1);
    assert.equal(await exists(stagingPath), false);
  });
});

describe("boot recovery", () => {
  test("sweeps snapshots stranded by a crash on the next boot", async () => {
    // The production shape of the leak: the container is SIGKILLed part-way
    // through a backup, so `runBackupInner`'s `finally` never runs. Restarting
    // is the first opportunity to reclaim the space, and before this it was
    // never taken — the snapshots simply accumulated, one per killed run.
    const stranded = Array.from({ length: 4 }, () => orphanStagingPath());
    for (const orphan of stranded) await writeFileEnsuringDir(orphan, "snapshot from a dead run");
    const strandedJournal = `${stranded[0]}-journal`;
    await writeFileEnsuringDir(strandedJournal, "rollback journal");

    // A real archive alongside them must come through untouched.
    getEffectiveInstanceSecrets();

    // Under the SQLite driver throughout: that is what a self-hosted install
    // runs, and it is the configuration whose scheduler leases are in-process.
    const survivor = await withSqliteDriver(async () => {
      const created = await runBackup("manual");
      await bootBackups();
      return created;
    });

    for (const orphan of [...stranded, strandedJournal]) {
      assert.equal(await exists(orphan), false, `${path.basename(orphan)} survived boot`);
    }
    assert.equal(await exists(backupFilePath(survivor.filename)), true);
  });
});

describe("staging snapshot lifetime", () => {
  test("releases the snapshot as soon as the archive lands, not at the end of the run", async () => {
    // The snapshot used to be held until the run's `finally`, which sits after
    // off-box delivery and retention. Delivery streams the whole archive to a
    // NAS or remote volume and can run for hours on a large install, so the
    // snapshot doubled peak disk usage for that entire window — and anything
    // that killed the process during it stranded a database-sized file.
    getEffectiveInstanceSecrets();

    let stagingPath = "";
    let snapshotLiveAfterZip: boolean | null = null;
    const restoreSnapshot = patchSnapshot((dest) => {
      stagingPath = dest;
    });
    const restore = patchQuery(async (sql) => {
      // The first UPDATE of the backup row after the snapshot is staged is the
      // one marking it completed — the first thing the run does once the zip
      // is renamed into place, and well before delivery or retention.
      if (!stagingPath || snapshotLiveAfterZip !== null) return;
      if (/^\s*update/i.test(sql) && /backup/i.test(sql)) {
        snapshotLiveAfterZip = await exists(stagingPath);
      }
    });

    let backup;
    try {
      backup = await withSqliteDriver(() => runBackup("manual"));
    } finally {
      restore();
      restoreSnapshot();
    }

    assert.notEqual(stagingPath, "", "never observed a staged snapshot");
    assert.equal(snapshotLiveAfterZip, false, "the snapshot outlived the archive it was staged for");
    assert.equal(backup.status, "completed");

    // Releasing early must not cost the archive its database.
    const entries = await archiveEntries(backupFilePath(backup.filename));
    assert.ok(entries.some((entry) => entry.path === "app.sqlite"));
  });
});

/**
 * Regression coverage for archives that shipped without their database.
 *
 * SQLite won't copy pages from the connection while it is part-way through a
 * write, and better-sqlite3 reports that refusal on the first step as a
 * finished copy of nothing and deletes the file. The run then zipped the data
 * directory without `app.sqlite` and recorded itself as completed — an archive
 * that restores to an empty install.
 */
describe("backups never ship without the database", () => {
  type Progress = { totalPages: number; remainingPages: number };
  type Handle = {
    backup(dest: string, options?: { progress?: (progress: Progress) => unknown }): Promise<Progress>;
  };

  /**
   * Replace the shared handle's `backup()` with `fake`, which may call through
   * to the real one. Returns a restore function.
   */
  function fakeBackup(
    fake: (real: Handle["backup"], dest: string, options?: Parameters<Handle["backup"]>[1]) => Promise<Progress>,
  ): () => void {
    const handle = (AppDataSource.driver as unknown as { databaseConnection: Handle })
      .databaseConnection;
    const hadOwn = Object.prototype.hasOwnProperty.call(handle, "backup");
    const original = handle.backup;
    const real = original.bind(handle);
    handle.backup = (dest, options) => fake(real, dest, options);
    return () => {
      if (hadOwn) handle.backup = original;
      else delete (handle as Partial<Handle>).backup;
    };
  }

  /** What better-sqlite3 resolves when SQLite refuses the first step. */
  const refused: Progress = { totalPages: 0, remainingPages: 0 };

  async function archivesOnDisk(): Promise<string[]> {
    return (await listBackupDir()).filter((name) => /\.zip(\.part)?$/.test(name));
  }

  test("better-sqlite3 reports a copy refused mid-write as finished, with no file", async () => {
    // The behaviour the snapshot guards against, on a database of its own: a
    // write open on the source connection makes SQLite refuse the first step.
    type RawDatabase = {
      exec(sql: string): void;
      backup(dest: string): Promise<Progress>;
      close(): void;
    };
    // The better-sqlite3 TypeORM already loaded, so the same native binding.
    const Database = (AppDataSource.driver as unknown as { sqlite: new (file: string) => RawDatabase })
      .sqlite;
    const source = new Database(path.join(tempDir, "busy.sqlite"));
    try {
      source.exec("CREATE TABLE notes (body text)");
      source.exec("BEGIN");
      source.exec("INSERT INTO notes VALUES ('unfinished')");
      const dest = path.join(tempDir, "busy-copy.sqlite");
      const progress = await source.backup(dest);
      assert.deepEqual(progress, refused);
      assert.equal(await exists(dest), false);
      source.exec("ROLLBACK");
    } finally {
      source.close();
    }
  });

  test("fails rather than archive without the database while SQLite keeps refusing", async () => {
    getEffectiveInstanceSecrets();
    setSnapshotBusyLimitForTests(1_500);
    let attempts = 0;
    const restore = fakeBackup(async () => {
      attempts += 1;
      return refused;
    });
    try {
      await assert.rejects(
        withSqliteDriver(() => runBackup("manual")),
        /Could not copy the database/,
      );
    } finally {
      restore();
      setSnapshotBusyLimitForTests(null);
    }

    assert.ok(attempts > 1, "a refused copy was never retried");
    assert.deepEqual(await archivesOnDisk(), [], "a backup without its database was written");
    const leftovers = (await listBackupDir()).filter((name) => name.startsWith(".staging-"));
    assert.deepEqual(leftovers, [], `failed run stranded: ${leftovers.join(", ")}`);
  });

  test("copies the database once SQLite lets it", async () => {
    getEffectiveInstanceSecrets();
    let attempts = 0;
    const restore = fakeBackup((real, dest, options) => {
      attempts += 1;
      return attempts === 1 ? Promise.resolve(refused) : real(dest, options);
    });
    let backup;
    try {
      backup = await withSqliteDriver(() => runBackup("manual"));
    } finally {
      restore();
    }

    assert.equal(attempts, 2);
    assert.equal(backup.status, "completed");
    const entries = await archiveEntries(backupFilePath(backup.filename));
    assert.ok(
      entries.some((entry) => entry.path === "app.sqlite" && entry.uncompressedSize > 0),
      "the archive lost its database snapshot",
    );
  });

  test("abandons a copy that stops moving", async () => {
    getEffectiveInstanceSecrets();
    // A copy that SQLite keeps refusing mid-way reports the same count again
    // and again; with no wait allowed, the second report gives up.
    const restore = fakeBackup(async (_real, _dest, options) => {
      const stalled = { totalPages: 10, remainingPages: 4 };
      options?.progress?.(stalled);
      options?.progress?.(stalled);
      return { totalPages: 10, remainingPages: 0 };
    });
    setSnapshotBusyLimitForTests(0);
    try {
      await assert.rejects(
        withSqliteDriver(() => runBackup("manual")),
        /Could not copy the database/,
      );
    } finally {
      setSnapshotBusyLimitForTests(null);
      restore();
    }
    assert.deepEqual(await archivesOnDisk(), []);
  });

  test("refuses to restore an archive that has no database", async () => {
    getEffectiveInstanceSecrets();
    // Written the way a Postgres install writes one: no SQLite snapshot inside.
    const withoutDatabase = await runBackup("manual");
    const marker = path.join(tempDir, "companies", "release-lab", "marker.txt");
    await fs.writeFile(marker, "must survive");

    await withSqliteDriver(() =>
      assert.rejects(restoreFromBackup(withoutDatabase.id), /does not contain the database/),
    );
    assert.equal(await fs.readFile(marker, "utf8"), "must survive", "the restore wiped data/");
  });

  test("rejects an uploaded archive that has no database", async () => {
    getEffectiveInstanceSecrets();
    const withoutDatabase = await runBackup("manual");
    const bytes = await fs.readFile(backupFilePath(withoutDatabase.filename));
    const body = Object.assign(new PassThrough(), {
      headers: { "content-length": String(bytes.length) },
    });
    body.end(bytes);

    await withSqliteDriver(() =>
      assert.rejects(
        ingestUploadedArchive(body as unknown as IncomingMessage),
        /does not contain the database/,
      ),
    );
    const uploads = (await listBackupDir()).filter((name) => name.startsWith("uploaded-"));
    assert.deepEqual(uploads, [], "a rejected upload was kept");
  });
});

/**
 * Regression coverage for a rejected upload that took the server down.
 *
 * Reading an archive's central directory opens the file a second time, and
 * an archive that lists no files — a backup of a data directory with nothing
 * in it comes out that way — was answered before that open had run. The
 * upload was then removed, the open failed on its own, and a stream error
 * nobody listened for was an uncaught exception. It depended on how soon
 * libuv's thread pool got to the open, so it struck about one CI run in four.
 */
describe("a rejected upload", () => {
  test("is removed only once nothing is still opening it, however busy the server", async () => {
    const drain = occupyThreadPool();
    try {
      await withSqliteDriver(() =>
        assert.rejects(
          ingestUploadedArchive(uploadOf(emptyZip())),
          /does not contain the database/,
        ),
      );
    } finally {
      // An open still waiting in the pool runs now; one that outlived the
      // upload fails here as an uncaught exception, and fails the test.
      await drain();
    }
    const uploads = (await listBackupDir()).filter((name) => name.startsWith("uploaded-"));
    assert.deepEqual(uploads, [], "a rejected upload was kept");
  });
});

/**
 * Regression coverage for a restore that could not read its backup.
 *
 * Extracting read each entry through a file stream nobody listened to for
 * errors, so a backup that went missing part-way was an uncaught exception,
 * which stops the App, and the restore waited on that stream for good. A
 * damaged entry failed it with zlib's own words, which reached Admin → Backups
 * as "Internal server error". Either stops the restore after this install's
 * data has been removed, so the reason says where all of it went.
 */
describe("a restore that can't read its backup", () => {
  /** Why restoring `id` failed, with the database it closed connected again. */
  async function restoreFailure(id: string): Promise<unknown> {
    try {
      await restoreFromBackup(id);
    } catch (err) {
      return err;
    } finally {
      // The restore closes the database before it extracts, and a failure
      // after that leaves it closed.
      if (!AppDataSource.isInitialized) await AppDataSource.initialize();
    }
    assert.fail("the restore succeeded");
  }

  async function assertPlainReason(failure: unknown): Promise<void> {
    assert.ok(failure instanceof BackupError, `not a plain reason: ${String(failure)}`);
    assert.equal(failure.status, 409);
    assert.match(failure.message, /part-way through the restore/);
    const safety = (await listBackupDir()).filter((name) => /^backup-.+\.zip$/.test(name));
    assert.equal(safety.length, 1, "no safety backup was taken");
    assert.ok(failure.message.includes(safety[0]), "the reason does not name the safety backup");
  }

  test("fails with a plain reason when an entry is damaged", async () => {
    getEffectiveInstanceSecrets();
    const damaged = withDamagedEntry(
      await zipOf({ "companies/restored/marker.txt": "from the backup" }),
    );
    const backup = await ingestUploadedArchive(uploadOf(damaged));

    await assertPlainReason(await restoreFailure(backup.id));
  });

  test("fails with a plain reason, never an uncaught exception, when the backup goes missing part-way", async (t) => {
    getEffectiveInstanceSecrets();
    const backup = await ingestUploadedArchive(
      uploadOf(await zipOf({ "companies/restored/marker.txt": "from the backup" })),
    );
    // The restore makes each entry's folder just before it reads the entry:
    // that is where the backup goes missing.
    const folder = path.join(tempDir, "companies", "restored");
    const mkdir = fsSync.mkdirSync;
    let removed = false;
    t.mock.method(fsSync, "mkdirSync", (...args: Parameters<typeof mkdir>) => {
      if (!removed && String(args[0]) === folder) {
        removed = true;
        fsSync.unlinkSync(backupFilePath(backup.filename));
      }
      return mkdir(...args);
    });

    const failure = await restoreFailure(backup.id);
    assert.equal(removed, true, "the restore never reached the entry");
    await assertPlainReason(failure);
  });
});
