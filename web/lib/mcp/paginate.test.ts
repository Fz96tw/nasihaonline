import assert from "node:assert/strict";
import { test } from "node:test";
import { MAX_PAGE_SIZE, decodeCursor, encodeCursor, paginate } from "./paginate.ts";

const items = Array.from({ length: 120 }, (_, index) => index);

test("[AC:2b187d51:ac_4] pages default to 20, follow nextCursor to the end, and report the total", () => {
  const first = paginate(items, {});
  assert.ok(first);
  assert.equal(first.items.length, 20);
  assert.equal(first.total, 120);
  assert.deepEqual(first.items.slice(0, 2), [0, 1]);

  let cursor = first.nextCursor;
  const seen = [...first.items];
  while (cursor) {
    const next = paginate(items, { cursor, limit: 50 })!;
    seen.push(...next.items);
    cursor = next.nextCursor;
  }
  assert.deepEqual(seen, items);
});

test("[AC:2b187d51:ac_4] limit is capped at 50 and floored at 1", () => {
  assert.equal(paginate(items, { limit: 500 })!.items.length, MAX_PAGE_SIZE);
  assert.equal(paginate(items, { limit: 0 })!.items.length, 1);
});

test("malformed cursors are rejected rather than silently restarting", () => {
  assert.equal(paginate(items, { cursor: "not-a-cursor" }), null);
  assert.equal(decodeCursor(Buffer.from(JSON.stringify({ o: -3 })).toString("base64url")), null);
  assert.equal(decodeCursor(encodeCursor(40)), 40);
  assert.equal(paginate(items, { cursor: encodeCursor(200) })!.items.length, 0);
});
