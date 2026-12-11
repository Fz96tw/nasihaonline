// POST /api/me/engagement-cards body (§4.19).
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { engagementCardActionSchema } from "./engagement-cards.ts";

describe("engagementCardActionSchema", () => {
  test("[AC:a10d4d96:ac_7] a body naming another member is reduced to the card key and action (no user id gets through)", () => {
    const result = engagementCardActionSchema.safeParse({ cardKey: "next-event:a:b", action: "dismissed", userId: "someone-else" });
    assert.ok(result.success);
    assert.deepEqual(result.data, { cardKey: "next-event:a:b", action: "dismissed" });
  });

  test("[AC:a10d4d96:ac_7] refuses unknown actions and malformed keys", () => {
    assert.equal(engagementCardActionSchema.safeParse({ cardKey: "next-event:a", action: "delete" }).success, false);
    assert.equal(engagementCardActionSchema.safeParse({ cardKey: "no prefix", action: "acted" }).success, false);
    assert.equal(engagementCardActionSchema.safeParse({}).success, false);
  });
});
