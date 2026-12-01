import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, beforeEach, test } from "node:test";

import { AppDataSource } from "../db/datasource.js";
import { Channel } from "../db/entities/Channel.js";
import { ChannelMessage } from "../db/entities/ChannelMessage.js";
import { closeTestDb, initTestDb, insert, resetTestDb, testCompanyId } from "../test/dbHarness.js";
import {
  REPEAT_POST_SIMILARITY,
  findRepeatedChannelPost,
  postSimilarity,
  postWords,
  repeatedPostError,
} from "./channelRepeats.js";

// Shaped like a daily monitor's notices: the same news, reworded, counts changed.
const MONITOR_MONDAY =
  "GitHub feed checkpoint lost (eviction #34), recovered. The saved checkpoint failed to resume twice because its anchor event fell out of the feed's retention window. A fresh-scope scan recovered the window and committed a new checkpoint; no external events were lost. Do not re-post this.";
const MONITOR_TUESDAY =
  "GitHub monitor: eviction #35. The saved feed checkpoint failed resume twice (anchor missing from the retained feed). Fresh-scope scan recovered it and a new checkpoint was committed. No external events lost. Do not re-post this notice.";
const ESCALATION =
  "Overdue invoice is blocking the expansion. INV-0001 is 21 days overdue and the buyer asked about adding licenses on the same contract; we told him the expansion waits until the open invoice is settled. Ask: chase accounts payable and confirm the license count once payment is in.";
const DIGEST =
  "Needs you this week, ranked by deal value: decide the account owner for the stalled renewal, confirm closed-won and raise the invoice, approve the refund for the nonprofit's trial misunderstanding, and give a product answer on the plan-update claim.";

before(initTestDb);
after(closeTestDb);

let companyId: string;
let channel: Channel;
const employeeId = randomUUID();

beforeEach(async () => {
  await resetTestDb();
  companyId = testCompanyId();
  channel = await insert(Channel, { companyId, slug: "important", name: "important", kind: "public" });
});

async function post(content: string, fields: Partial<ChannelMessage> = {}) {
  const row = await insert(ChannelMessage, {
    channelId: channel.id,
    authorKind: "ai",
    authorEmployeeId: employeeId,
    content,
    ...fields,
  });
  if (fields.createdAt) {
    await AppDataSource.getRepository(ChannelMessage).update(row.id, { createdAt: fields.createdAt });
  }
  return row;
}

test("a reworded repeat scores over the bar; different news stays well under it", () => {
  const monday = postWords(MONITOR_MONDAY);
  assert.ok(postSimilarity(monday, postWords(MONITOR_TUESDAY)) >= REPEAT_POST_SIMILARITY);
  assert.ok(postSimilarity(monday, postWords(ESCALATION)) < REPEAT_POST_SIMILARITY);
  assert.ok(postSimilarity(postWords(ESCALATION), postWords(DIGEST)) < REPEAT_POST_SIMILARITY);
  assert.ok(!postWords("eviction #34 on 2026-11-20").has("34"), "numbers are what a repeat changes");
});

test("the same employee's repeat in the same channel within a week is found", async () => {
  const first = await post(MONITOR_MONDAY);
  const repeat = await findRepeatedChannelPost({
    channelId: channel.id,
    employeeId,
    content: MONITOR_TUESDAY,
  });
  assert.equal(repeat?.messageId, first.id);
  assert.match(repeat!.firstLine, /^GitHub feed checkpoint lost/);
  const error = repeatedPostError(repeat!, "important");
  assert.match(error, /Not posted: this repeats what you posted in #important/);
  assert.match(error, /parentMessageId/);
});

test("other authors, thread replies, deleted posts, old posts and other news are never compared", async () => {
  await post(MONITOR_MONDAY, { authorEmployeeId: randomUUID() });
  await post(MONITOR_MONDAY, { authorKind: "user", authorEmployeeId: null, authorUserId: "someone" });
  await post(MONITOR_MONDAY, { parentMessageId: randomUUID() });
  await post(MONITOR_MONDAY, { deletedAt: new Date() });
  await post(MONITOR_MONDAY, { createdAt: new Date(Date.now() - 8 * 24 * 60 * 60_000) });
  await post(ESCALATION);
  assert.equal(
    await findRepeatedChannelPost({ channelId: channel.id, employeeId, content: MONITOR_TUESDAY }),
    null,
  );
  assert.equal(
    await findRepeatedChannelPost({ channelId: channel.id, employeeId, content: DIGEST }),
    null,
  );
  assert.equal(
    await findRepeatedChannelPost({ channelId: channel.id, employeeId, content: "Done, thanks." }),
    null,
    "a short post is too short to call a repeat",
  );
});
