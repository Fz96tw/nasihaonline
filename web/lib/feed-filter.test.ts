// The Help wanted pill (§4.13/§4.19): ?type=help maps to forum threads flagged as help requests.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { feedFilterQuery, isFeedFilter } from "./feed.ts";

describe("feedFilterQuery", () => {
  test("[AC:1c958414:ac_5] ?type=help asks for help-request forum threads only", () => {
    assert.equal(isFeedFilter("help"), true);
    assert.deepEqual(feedFilterQuery("help"), { types: ["forum_thread"], helpOnly: true });
  });

  test("[AC:1c958414:ac_5] the Forum pill and the unfiltered feed don't narrow to help requests", () => {
    assert.deepEqual(feedFilterQuery("forum_thread"), { types: ["forum_thread"] });
    assert.deepEqual(feedFilterQuery(undefined), {});
  });
});
