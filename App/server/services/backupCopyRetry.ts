import fs from "node:fs";
import cron, { ScheduledTask } from "node-cron";
import { In } from "typeorm";
import { AppDataSource } from "../db/datasource.js";
import { Backup } from "../db/entities/Backup.js";
import { BackupDestination } from "../db/entities/BackupDestination.js";
import { config } from "../../config.js";
import { copiesByBackup } from "./backupCopies.js";
import { isDeliveryRunning } from "./backupDestinations.js";
import {
  backupFilePath,
  copyBackupAgain,
  isBackupRunning,
  isRestoreInProgress,
} from "./backups.js";
import { withSchedulerLease } from "./schedulerLeases.js";

/**
 * Trying failed off-box copies again, on their own.
 *
 * A copy that failed used to stay failed until the next backup was copied, or
 * someone pressed Try again. A NAS that is unreachable for a while — rebooting,
 * or behind a VPN that has logged out — fails the one copy made while it is
 * away, and when the backups after it didn't run either, the last one never
 * left the server at all, however soon the NAS was back.
 *
 * Every hour, the newest backup still on this server is copied again to each
 * enabled destination where its copy failed, once that destination is due: an
 * hour after its last attempt, then as long again as it has been failing, up
 * to twelve hours, so a destination that is down for days is asked twice a day
 * rather than every hour. A newer backup takes the old one's place, and a
 * paused destination, or a copy that arrived, was removed or was never
 * attempted, is left alone. Each try is an ordinary copy: History follows it,
 * and master admins hear about the failures, and the recovery, as for any other.
 */

/** Minute 20 of every hour: clear of backups and retention, which start on the hour. */
const RETRY_CRON = "20 * * * *";
const RETRY_MINUTE = 20;
/** The least a destination waits between tries. */
export const MIN_RETRY_WAIT_MS = 60 * 60_000;
/** The most a destination that keeps failing waits between tries. */
export const MAX_RETRY_WAIT_MS = 12 * 60 * 60_000;
/**
 * A try may start this much before its wait is up, so that one due a few
 * seconds after a tick — the time the last copy took to start — runs at that
 * tick rather than an hour later.
 */
const RETRY_SLACK_MS = 10 * 60_000;

let retryTask: ScheduledTask | null = null;
let runningRetry: Promise<string[]> | null = null;

/**
 * When a destination's failed copy is due to be tried again: as long after its
 * last attempt as it had been failing by then, at least an hour and at most
 * twelve. Null when it has never been attempted. The wait doubles with each
 * failed try, from the destination's own record, so no count is kept.
 */
export function copyRetryDueAt(
  dest: Pick<BackupDestination, "lastAttemptAt" | "failingSince">,
): Date | null {
  if (!dest.lastAttemptAt) return null;
  const last = new Date(dest.lastAttemptAt).getTime();
  const failingFor = dest.failingSince
    ? Math.max(0, last - new Date(dest.failingSince).getTime())
    : 0;
  const wait = Math.min(MAX_RETRY_WAIT_MS, Math.max(MIN_RETRY_WAIT_MS, failingFor));
  return new Date(last + wait);
}

function isDue(dest: BackupDestination, now: Date): boolean {
  const dueAt = copyRetryDueAt(dest);
  return !dueAt || now.getTime() >= dueAt.getTime() - RETRY_SLACK_MS;
}

type FailedCopies = { backup: Backup; destinations: BackupDestination[] };

/**
 * The newest backup taken here, while its archive is still on this server, and
 * each enabled destination its copy failed to reach. Only the newest matters:
 * once it is there, an older one is not worth the hours a copy takes.
 */
async function failedCopiesOfNewestBackup(): Promise<FailedCopies | null> {
  const backup = await AppDataSource.getRepository(Backup).findOne({
    where: { status: "completed", kind: In(["scheduled", "manual"]) },
    order: { createdAt: "DESC" },
  });
  if (!backup) return null;
  try {
    await fs.promises.access(backupFilePath(backup.filename));
  } catch {
    return null;
  }
  const copies = (await copiesByBackup([backup.id])).get(backup.id) ?? [];
  const failed = copies.filter((copy) => copy.status === "failed");
  if (failed.length === 0) return null;
  const destinations = await AppDataSource.getRepository(BackupDestination).find({
    where: { id: In(failed.map((copy) => copy.destinationId)), enabled: true },
    order: { createdAt: "ASC" },
  });
  return destinations.length > 0 ? { backup, destinations } : null;
}

/**
 * Copy the newest backup again to every destination where its copy failed and
 * that is due, one after another, and wait until each has settled. Resolves
 * with the ids of the destinations tried. Concurrent callers share one run.
 */
export async function retryFailedCopies(now = new Date()): Promise<string[]> {
  if (runningRetry) return runningRetry;
  runningRetry = retryFailedCopiesInner(now).finally(() => {
    runningRetry = null;
  });
  return runningRetry;
}

async function retryFailedCopiesInner(now: Date): Promise<string[]> {
  // A backup being taken copies itself off-box when it is written, a copy
  // under way holds the link, and a restore is replacing the database these
  // copies are recorded in. The next tick looks again.
  if (isRestoreInProgress() || isBackupRunning() || isDeliveryRunning()) return [];
  const failed = await failedCopiesOfNewestBackup();
  if (!failed) return [];
  const due = failed.destinations.filter((dest) => isDue(dest, now));
  if (due.length === 0) return [];
  // eslint-disable-next-line no-console
  console.log(
    `[backups] trying the copy of ${failed.backup.filename} to ${due.map((dest) => `"${dest.name}"`).join(", ")} again`,
  );
  const ids = due.map((dest) => dest.id);
  return (await copyBackupAgain(failed.backup, ids)) ? ids : [];
}

/**
 * When each destination whose copy of the newest backup failed will be tried
 * again, by destination id: the first hourly tick at which it is due. For
 * Admin → Backups, which says so beside the destination.
 */
export async function plannedCopyRetries(now = new Date()): Promise<Map<string, Date>> {
  const planned = new Map<string, Date>();
  if (config.security.multiTenant) return planned;
  const failed = await failedCopiesOfNewestBackup();
  if (!failed) return planned;
  for (const dest of failed.destinations) {
    const dueAt = copyRetryDueAt(dest);
    const from = dueAt ? Math.max(now.getTime(), dueAt.getTime() - RETRY_SLACK_MS) : now.getTime();
    planned.set(dest.id, nextTickAtOrAfter(new Date(from)));
  }
  return planned;
}

/** The first tick of {@link RETRY_CRON}, in the server's local time like the cron, at or after `at`. */
function nextTickAtOrAfter(at: Date): Date {
  const tick = new Date(at);
  tick.setMinutes(RETRY_MINUTE, 0, 0);
  if (tick.getTime() < at.getTime()) tick.setHours(tick.getHours() + 1);
  return tick;
}

export function bootBackupCopyRetry(): void {
  if (config.security.multiTenant) return;
  stopBackupCopyRetry();
  retryTask = cron.schedule(
    RETRY_CRON,
    () => {
      withSchedulerLease("backup-copy-retry", 60 * 60_000, () => retryFailedCopies()).catch(
        (err) => {
          // eslint-disable-next-line no-console
          console.error("[backups] trying failed off-box copies again failed:", err);
        },
      );
    },
    { name: "backup-copy-retry" },
  );
}

export function stopBackupCopyRetry(): void {
  retryTask?.stop();
  retryTask = null;
}
