import assert from "node:assert/strict";
import { describe, test } from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { StaticRouter } from "react-router-dom";

import type { Company, DecisionRelatedActivity } from "../../lib/api.js";
import { DecisionActivityList, DecisionActivityNotice } from "./DecisionActivity.js";

const company = { id: "company", slug: "seller" } as Company;

const completed: DecisionRelatedActivity["signatures"][number] = {
  provider: "docusign",
  providerLabel: "DocuSign",
  document: "Master Services Agreement",
  status: "completed",
  statusLabel: "completed: every party signed",
  at: new Date(Date.now() - 2 * 24 * 60 * 60_000).toISOString(),
  parties: ["dgwin@buyer.test"],
  onBehalfOf: "Dana Gwin",
  threadId: "thread-signed",
  accountId: "mailbox",
  afterAsked: false,
};

const reply: DecisionRelatedActivity["threads"][number] = {
  threadId: "thread-reply",
  accountId: "mailbox",
  subject: "Re: MSA",
  lastMessageAt: new Date(Date.now() - 60 * 60_000).toISOString(),
  messageCount: 4,
  lastFrom: { name: "Owner", address: "owner@seller.test", side: "us" },
  snippet: "Owner Person, VP of Sales",
  afterAsked: true,
};

function notice(activity: DecisionRelatedActivity | null) {
  return renderToStaticMarkup(
    React.createElement(DecisionActivityNotice, { activity, onShow: () => undefined }),
  );
}

describe("the line under a waiting question", () => {
  test("a completed envelope is said first, with the way to check", () => {
    const html = notice({
      parties: ["buyer.test"],
      signatures: [completed],
      threads: [reply],
      attention: true,
    });
    assert.match(html, /DocuSign: “Master Services Agreement” completed: every party signed/);
    assert.match(html, /Check before answering/);
    assert.match(html, /data-decision-activity/);
  });

  test("mail since the question was asked is said when no envelope ended", () => {
    const html = notice({ parties: ["buyer.test"], signatures: [], threads: [reply], attention: true });
    assert.match(html, /New mail since this was asked: “Re: MSA”, your company replied/);
  });

  test("nothing is shown when nothing needs a look", () => {
    assert.equal(notice(null), "");
    assert.equal(
      notice({ parties: ["buyer.test"], signatures: [], threads: [{ ...reply, afterAsked: false }], attention: false }),
      "",
    );
  });
});

describe("Details' list", () => {
  test("links every envelope and thread into Mail", () => {
    const html = renderToStaticMarkup(
      React.createElement(
        StaticRouter,
        { location: "/" },
        React.createElement(DecisionActivityList, {
          company,
          activity: { parties: ["buyer.test"], signatures: [completed], threads: [reply], attention: true },
        }),
      ),
    );
    assert.match(html, /href="\/c\/seller\/mail\/t\/thread-signed\?account=mailbox"/);
    assert.match(html, /href="\/c\/seller\/mail\/t\/thread-reply\?account=mailbox"/);
    assert.match(html, /for buyer\.test/);
    assert.match(html, /since asked/);
  });
});
