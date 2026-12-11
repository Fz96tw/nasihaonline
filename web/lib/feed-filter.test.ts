// The Help wanted pill (§4.13/§4.19): ?type=help maps to forum threads in the Need help forum.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { feedFilterQuery, isFeedFilter } from "./feed.ts";

describe("feedFilterQuery", () => {
  test("[AC:1c958414:ac_5] ?type=help asks for forum threads in the Need help forum only", () => {
    assert.equal(isFeedFilter("help"), true);
    assert.deepEqual(feedFilterQuery("help"), { types: ["forum_thread"], helpOnly: true });
  });

  test("[AC:1c958414:ac_5] the Forum pill and the unfiltered feed don't narrow to Need help", () => {
    assert.deepEqual(feedFilterQuery("forum_thread"), { types: ["forum_thread"] });
    assert.deepEqual(feedFilterQuery(undefined), {});
  });
});
