// The Directory's client-side filters (§4.4), as /members?openTo=&interest=
// links apply them (§4.19).
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { matchesDirectoryFilters, type DirectoryFilterValues } from "./directory-match.ts";

const none: DirectoryFilterValues = { tier: "all", skillIds: [], interestAreas: [], openTo: [] };
const member = (interestAreas: string[], openTo: string[]) => ({ tier: "active", skills: [], interestAreas, openTo });

describe("matchesDirectoryFilters", () => {
  test("[AC:abba4bb3:ac_6] openTo=mentoring&interest=music keeps only mentors who share that interest", () => {
    const filters = { ...none, openTo: ["mentoring"], interestAreas: ["music"] };
    assert.equal(matchesDirectoryFilters(member(["music"], ["mentoring"]), filters), true);
    assert.equal(matchesDirectoryFilters(member(["music"], ["being_mentored"]), filters), false);
    assert.equal(matchesDirectoryFilters(member(["law"], ["mentoring"]), filters), false);
  });

  test("[AC:abba4bb3:ac_7] no link filters (e.g. all values were unknown) keeps everyone", () => {
    assert.equal(matchesDirectoryFilters(member([], []), none), true);
  });
});
