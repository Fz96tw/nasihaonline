// POST /api/me/engagement-cards and /api/me/spotlight bodies (§4.19).
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { engagementCardActionSchema } from "./engagement-cards.ts";

describe("engagementCardActionSchema", () => {
  test("[INV:engagement-state-own-row] [AC:a10d4d96:ac_7] a body naming another member is reduced to the card key and action (no user id gets through)", () => {
    const result = engagementCardActionSchema.safeParse({ cardKey: "help:a", action: "seen", userId: "someone-else" });
    assert.ok(result.success);
    assert.deepEqual(result.data, { cardKey: "help:a", action: "seen" });
  });

  test("[INV:engagement-state-own-row] [AC:a10d4d96:ac_7] the Your Nasiha list's 'hidden' action is gone", () => {
    assert.equal(engagementCardActionSchema.safeParse({ cardKey: "help:a", action: "hidden" }).success, false);
  });

  test("[INV:engagement-state-own-row] [AC:a10d4d96:ac_7] refuses unknown actions and malformed keys", () => {
    assert.equal(engagementCardActionSchema.safeParse({ cardKey: "help:a", action: "delete" }).success, false);
    assert.equal(engagementCardActionSchema.safeParse({ cardKey: "no prefix", action: "acted" }).success, false);
    assert.equal(engagementCardActionSchema.safeParse({}).success, false);
  });

  test("[INV:engagement-state-own-row] [AC:a10d4d96:ac_9] error case: a non-JSON body, an over-long or odd key, or a wrong-typed action is refused", () => {
    // The route turns an unparseable body into null before validating.
    assert.equal(engagementCardActionSchema.safeParse(null).success, false);
    assert.equal(engagementCardActionSchema.safeParse({ cardKey: `help-thread:${"a".repeat(250)}`, action: "acted" }).success, false);
    assert.equal(engagementCardActionSchema.safeParse({ cardKey: "help-thread:a b", action: "acted" }).success, false);
    assert.equal(engagementCardActionSchema.safeParse({ cardKey: "help-thread:a", action: 1 }).success, false);
    assert.equal(engagementCardActionSchema.safeParse({ cardKey: ["help-thread:a"], action: "acted" }).success, false);
  });
});

