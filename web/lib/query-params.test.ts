// /members?openTo=&interest= (§4.19 Need help? / Can help? links) and
// /post/new?forum= (§4.13): the pure param readers behind those pages.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { parseEnumList, pickDefaultForum } from "./query-params.ts";

const OPEN_TO = ["mentoring", "being_mentored", "collaboration"] as const;
const INTERESTS = ["music", "law", "medicine"] as const;

describe("parseEnumList", () => {
  test("[AC:abba4bb3:ac_6] reads openTo and a comma-separated interest list", () => {
    assert.deepEqual(parseEnumList("mentoring", OPEN_TO), ["mentoring"]);
    assert.deepEqual(parseEnumList("music,law", INTERESTS), ["music", "law"]);
  });

  test("[AC:abba4bb3:ac_7] unknown openTo or interest values are ignored, leaving no filter", () => {
    assert.deepEqual(parseEnumList("everything", OPEN_TO), []);
    assert.deepEqual(parseEnumList("astrology,<script>", INTERESTS), []);
    assert.deepEqual(parseEnumList(undefined, INTERESTS), []);
    assert.deepEqual(parseEnumList("", OPEN_TO), []);
  });

  test("[AC:abba4bb3:ac_7] a mix keeps only the known values, deduped", () => {
    assert.deepEqual(parseEnumList("music, bogus ,music,law", INTERESTS), ["music", "law"]);
  });

  test("[AC:abba4bb3:ac_9] error case: repeated, empty and padded values apply each known value once", () => {
    assert.deepEqual(parseEnumList("mentoring,,mentoring, mentoring ,", OPEN_TO), ["mentoring"]);
    assert.deepEqual(parseEnumList(",,,", OPEN_TO), []);
    assert.deepEqual(parseEnumList(" , law ,LAW,", INTERESTS), ["law"]);
  });
});

describe("pickDefaultForum", () => {
  const forums = [
    { slug: "community-x", communityId: "c1" },
    { slug: "general", communityId: null },
    { slug: "need-help", communityId: null },
  ];

  test("[AC:1c958414:ac_2] ?forum=need-help pre-selects Need help", () => {
    assert.equal(pickDefaultForum(forums, "need-help")?.slug, "need-help");
  });

  test("[AC:1c958414:ac_2] any other reachable slug pre-selects that forum", () => {
    assert.equal(pickDefaultForum(forums, "community-x")?.slug, "community-x");
  });

  test("[AC:1c958414:ac_8] error case: with no Need help forum on offer, ?forum=need-help falls back to General", () => {
    assert.equal(pickDefaultForum(forums.filter((forum) => forum.slug !== "need-help"), "need-help")?.slug, "general");
  });

  test("[AC:1c958414:ac_2] an unknown (or unreachable) slug falls back to General", () => {
    assert.equal(pickDefaultForum(forums, "no-such-forum")?.slug, "general");
    assert.equal(pickDefaultForum(forums, undefined)?.slug, "general");
  });

  test("without General, falls back to the first community-less forum, then anything", () => {
    assert.equal(pickDefaultForum([forums[0], forums[2]], undefined)?.slug, "need-help");
    assert.equal(pickDefaultForum([forums[0]], "x")?.slug, "community-x");
    assert.equal(pickDefaultForum([], "x"), undefined);
  });
});
