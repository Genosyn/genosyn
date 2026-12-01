import { IsNull, MoreThanOrEqual } from "typeorm";

import { AppDataSource } from "../db/datasource.js";
import { ChannelMessage } from "../db/entities/ChannelMessage.js";

/**
 * An AI Employee may not post the same news to a channel twice.
 *
 * Each Run starts fresh. The journal line that records a post scrolls out of
 * the next Run's briefing within a day, so a Routine that finds the same
 * condition every morning announces it every morning, each copy reworded and
 * each one ending "do not re-post". A channel is where people look for what
 * needs them; a feed of self-maintenance teaches them to stop looking.
 *
 * So before an employee's top-level post lands in a channel, it is compared
 * with that employee's own top-level posts there over the last week, by the
 * share of content words they have in common (Jaccard over stemmed words,
 * without stop words or anything holding a digit — dates, counts and IDs are
 * what a repeat changes). Calibrated on a live channel: a daily monitor's
 * reworded repeats scored 0.30–0.61 against their predecessors, while the same
 * employee's genuinely different posts — deal escalations, weekly digests,
 * audits — never passed 0.28.
 *
 * A near-repeat is refused with the earlier post, and the ways forward: reply
 * in its thread when something material changed, keep self-maintenance in the
 * Workstream or Journal, or post nothing. Replies in a thread, DMs, other
 * channels, other authors and anything older than a week are never compared.
 */

export const REPEAT_POST_WINDOW_MS = 7 * 24 * 60 * 60_000;
export const REPEAT_POST_SIMILARITY = 0.3;
/** Below this many content words a post is too short to call a repeat. */
export const REPEAT_POST_MIN_WORDS = 6;
/** Recent messages read from the channel, newest first. */
const RECENT_MESSAGES_READ = 200;

const STOP_WORDS = new Set(
  (
    "a an the to for of on in at by with and or we our us i my you your it its this that these those " +
    "be is are was were been has have had do does did should shall would can could will whether if " +
    "about from vs versus not no so as but than then there here they them their he she his her who " +
    "whom also just only any all each per via into out up down over under again more most other some " +
    "such own same too very what which how when where why please now"
  ).split(" "),
);

function stem(word: string): string {
  const lower = word.toLocaleLowerCase().replace(/['’]s$/u, "");
  return lower.length > 3 && lower.endsWith("s") && !lower.endsWith("ss")
    ? lower.slice(0, -1)
    : lower;
}

/** The content words a post is about. */
export function postWords(text: string): Set<string> {
  const words = text.match(/[\p{L}\p{N}][\p{L}\p{N}'’-]*/gu) ?? [];
  return new Set(
    words
      .filter((word) => !/\p{N}/u.test(word))
      .map(stem)
      .filter((word) => word.length > 1 && !STOP_WORDS.has(word)),
  );
}

/** Shared words over all words (Jaccard), 0–1. */
export function postSimilarity(left: Set<string>, right: Set<string>): number {
  if (left.size === 0 || right.size === 0) return 0;
  let shared = 0;
  for (const word of left) if (right.has(word)) shared++;
  return shared / (left.size + right.size - shared);
}

export type RepeatedPost = {
  messageId: string;
  createdAt: Date;
  /** The earlier post's first line, for the refusal. */
  firstLine: string;
  similarity: number;
};

/**
 * The employee's own recent top-level post in this channel that the new one
 * repeats, or null.
 */
export async function findRepeatedChannelPost(args: {
  channelId: string;
  employeeId: string;
  content: string;
  now?: Date;
}): Promise<RepeatedPost | null> {
  const words = postWords(args.content);
  if (words.size < REPEAT_POST_MIN_WORDS) return null;
  const since = new Date((args.now ?? new Date()).getTime() - REPEAT_POST_WINDOW_MS);
  // (channelId, deletedAt, createdAt, id) bounds this to the channel's last week.
  const recent = await AppDataSource.getRepository(ChannelMessage).find({
    where: { channelId: args.channelId, deletedAt: IsNull(), createdAt: MoreThanOrEqual(since) },
    order: { createdAt: "DESC", id: "DESC" },
    take: RECENT_MESSAGES_READ,
    select: {
      id: true,
      authorKind: true,
      authorEmployeeId: true,
      parentMessageId: true,
      content: true,
      createdAt: true,
    },
  });
  let best: RepeatedPost | null = null;
  for (const message of recent) {
    if (message.authorKind !== "ai" || message.authorEmployeeId !== args.employeeId) continue;
    if (message.parentMessageId) continue;
    const earlier = postWords(message.content);
    if (earlier.size < REPEAT_POST_MIN_WORDS) continue;
    const similarity = postSimilarity(words, earlier);
    if (similarity >= REPEAT_POST_SIMILARITY && (!best || similarity > best.similarity)) {
      best = {
        messageId: message.id,
        createdAt: message.createdAt,
        firstLine:
          message.content
            .split(/\r?\n/)
            .map((line) => line.replace(/[*_#>`]/g, "").trim())
            .find(Boolean)
            ?.slice(0, 160) ?? "",
        similarity,
      };
    }
  }
  return best;
}

/** What the employee reads when its post repeats an earlier one. */
export function repeatedPostError(repeat: RepeatedPost, channelLabel: string): string {
  return [
    `Not posted: this repeats what you posted in #${channelLabel} on ${repeat.createdAt.toISOString().slice(0, 16).replace("T", " ")} UTC ("${repeat.firstLine}", message ${repeat.messageId}).`,
    "A channel is for what a person needs to know or act on, and the same news twice teaches people to stop reading it.",
    "If something material changed, reply in that post's thread with send_workspace_message and parentMessageId. If this is self-maintenance or nothing changed, record it in your Workstream or Journal instead and post nothing.",
  ].join(" ");
}
