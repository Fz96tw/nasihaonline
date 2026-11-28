import assert from "node:assert/strict";
import { test } from "node:test";
import { summarizeMcpUsage } from "./usage.ts";

test("[AC:b3d27141:ac_3] usage summary: connected members, calls per tool and error/refusal rates", () => {
  const summary = summarizeMcpUsage({
    windowDays: 30,
    connectedMembers: 12,
    activeMembers: 7,
    counts: [
      { tool: "library_search", outcome: "ok", count: 70 },
      { tool: "library_search", outcome: "error", count: 2 },
      { tool: "library_search", outcome: "denied", count: 3 },
      { tool: "inbox_send_message", outcome: "needs_confirmation", count: 10 },
      { tool: "inbox_send_message", outcome: "ok", count: 8 },
      { tool: "inbox_send_message", outcome: "rate_limited", count: 4 },
      { tool: "events_list", outcome: "invalid", count: 3 },
    ],
  });
  assert.equal(summary.connectedMembers, 12);
  assert.equal(summary.activeMembers, 7);
  assert.equal(summary.totalCalls, 100);
  assert.equal(summary.errorRate, 0.02);
  assert.equal(summary.refusedRate, 0.06);
  assert.equal(summary.rateLimitedRate, 0.04);
  assert.deepEqual(summary.tools[0], { tool: "library_search", calls: 75, errors: 2, refused: 3, rateLimited: 0, pendingConfirmation: 0 });
  assert.deepEqual(summary.tools[1], { tool: "inbox_send_message", calls: 22, errors: 0, refused: 0, rateLimited: 4, pendingConfirmation: 10 });
});

test("no activity yields zero rates rather than NaN", () => {
  const summary = summarizeMcpUsage({ windowDays: 30, connectedMembers: 0, activeMembers: 0, counts: [] });
  assert.deepEqual([summary.totalCalls, summary.errorRate, summary.tools.length], [0, 0, 0]);
});
