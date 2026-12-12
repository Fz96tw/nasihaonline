// Forum feed rows' participant avatar stack (rankThreadParticipants + threadParticipantsForRow).
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { FEED_THREAD_PARTICIPANT_LIMIT, rankThreadParticipants, threadParticipantsForRow } from "./feed.ts";

const at = (minutes: number) => new Date(Date.UTC(2026, 11, 1, 0, minutes));
const person = (id: string, minutes: number) => ({ id, name: id.toUpperCase(), avatarUrl: null, lastPostAt: at(minutes) });

describe("rankThreadParticipants", () => {
  it("[AC:a2ee9d9e:ac_4] orders members the viewer follows first, then everyone by most recent post", () => {
    const ranked = rankThreadParticipants([person("a", 1), person("b", 5), person("c", 3), person("d", 2)], new Set(["a", "d"]));
    assert.deepEqual(ranked.map((p) => p.id), ["d", "a", "b", "c"]);
  });

  it("drops the internal lastPostAt field", () => {
    const [first] = rankThreadParticipants([person("a", 1)], new Set());
    assert.deepEqual(first, { id: "a", name: "A", avatarUrl: null });
  });
});

describe("threadParticipantsForRow", () => {
  const ranked = rankThreadParticipants(
    Array.from({ length: 12 }, (_, i) => person(`p${i}`, 100 - i)),
    new Set(),
  );

  it("[AC:a2ee9d9e:ac_3] [AC:a2ee9d9e:ac_2] leaves out the row's own author and caps the stack, while total counts everyone else", () => {
    const result = threadParticipantsForRow(ranked, "p0");
    assert.ok(result);
    assert.equal(result.people.length, FEED_THREAD_PARTICIPANT_LIMIT);
    assert.equal(result.total, 11);
    assert.ok(!result.people.some((p) => p.id === "p0"));
    assert.equal(result.people[0].id, "p1");
  });

  it("[AC:a2ee9d9e:ac_6] is undefined when the row's author is the thread's only participant", () => {
    assert.equal(threadParticipantsForRow([{ id: "solo", name: "Solo", avatarUrl: null }], "solo"), undefined);
    assert.equal(threadParticipantsForRow(undefined, "solo"), undefined);
  });
});
