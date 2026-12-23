// Nasiha Wrap rules (PRD §4.21): lifecycle, the shared access check, the
// stats cache and the small calculations. Pure: loads lib/wrap.ts directly.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import {
  canViewWrap,
  canViewWrapStats,
  findOverlappingWrap,
  getCommunityWith,
  getWrapWith,
  pickPersona,
  planWrapAction,
  planWrapEdit,
  topCounts,
  unionMinutes,
  rankPeople,
  WRAP_PEOPLE_POINTS,
  WRAP_STATS_VERSION,
  wrapPhase,
  WrapError,
  type WrapStats,
  type WrapStatsDeps,
  type WrapStatusValue,
  type WrapWindow,
} from "./wrap.ts";
import { wrapActionSchema, wrapDayInputs, wrapFieldsSchema } from "./validation/wrap.ts";

const NOW = new Date("2026-12-28T12:00:00Z");
const day = (iso: string) => new Date(`${iso}T00:00:00Z`);

function wrap(status: WrapStatusValue, overrides: Partial<WrapWindow> = {}): WrapWindow {
  return { id: "w1", title: "Your 2026 on NASIHA", status, showStart: day("2026-12-26"), showEnd: day("2027-02-01"), ...overrides };
}

const admin = { id: "admin", role: "admin", suspended: false };
const member = { id: "m1", role: "member", suspended: false };
const other = { id: "m2", role: "member", suspended: false };

const ZERO = {
  sessionsHosted: 0,
  sessionsAttended: 0,
  conferenceMinutes: 0,
  oneOnOnes: 0,
  hoursEarned: 0,
  hoursSpent: 0,
  libraryItems: 0,
  forumThreads: 0,
  forumReplies: 0,
  peerReviews: 0,
  reviewItemsSubmitted: 0,
  opensOfWork: 0,
  newFollowers: 0,
};
const STATS: WrapStats = { version: WRAP_STATS_VERSION, ...ZERO, sessionsAttended: 3, topTopics: ["Healthcare"], topPeople: [], persona: "learner" };

describe("Nasiha Wrap: lifecycle rules", () => {
  test("[AC:a9697d6f:ac_1] the create/edit form's dates become whole UTC days, and a wrap can be edited in any state", () => {
    const parsed = wrapFieldsSchema.parse({
      title: "  Your 2026 on NASIHA ",
      activityStart: "2026-01-01",
      activityEnd: "2026-12-31",
      showStart: "2026-12-26",
      showEnd: "2027-01-31",
      closingMessage: "",
    });
    assert.equal(parsed.title, "Your 2026 on NASIHA");
    assert.equal(parsed.closingMessage, null);
    assert.deepEqual(parsed.activityStart, day("2026-01-01"));
    assert.deepEqual(parsed.activityEnd, day("2027-01-01"), "the last day is included");
    assert.deepEqual(wrapDayInputs(parsed), {
      activityStart: "2026-01-01",
      activityEnd: "2026-12-31",
      showStart: "2026-12-26",
      showEnd: "2027-01-31",
    });
    assert.equal(wrapFieldsSchema.safeParse({ ...parsed, title: "", activityStart: "2026-01-01" }).success, false);
    assert.equal(
      wrapFieldsSchema.safeParse({ title: "x", activityStart: "2026-12-31", activityEnd: "2026-01-01", showStart: "2026-12-26", showEnd: "2027-01-31" })
        .success,
      false,
      "an activity period that ends before it starts is refused",
    );

    const fields = { ...parsed };
    const withPeriod = (status: WrapStatusValue) => ({ ...wrap(status), activityStart: parsed.activityStart, activityEnd: parsed.activityEnd });
    for (const status of ["draft", "pilot", "live", "ended", "withdrawn"] as const) {
      assert.deepEqual(planWrapEdit(withPeriod(status), fields, { now: NOW, others: [] }), { clearCache: false });
    }
    // A live wrap's new show window can't overlap another live or scheduled wrap.
    const other = wrap("live", { id: "w9", title: "Other wrap", showStart: day("2027-01-15"), showEnd: day("2027-03-01") });
    assert.throws(
      () => planWrapEdit(withPeriod("live"), fields, { now: NOW, others: [other] }),
      (error: unknown) => error instanceof WrapError && /overlaps "Other wrap"/.test(error.message),
    );
    assert.deepEqual(planWrapEdit(withPeriod("draft"), fields, { now: NOW, others: [other] }), { clearCache: false }, "drafts are checked at launch");
    assert.deepEqual(planWrapEdit(withPeriod("pilot"), { ...fields, activityEnd: day("2026-12-01") }), { clearCache: true });
  });

  test("[AC:a9697d6f:ac_4] starting a pilot with no members is refused with a clear message", () => {
    assert.throws(
      () => planWrapAction(wrap("draft"), "pilot", { now: NOW, pilotMemberCount: 0 }),
      (error: unknown) => error instanceof WrapError && error.status === 400 && /at least one member/.test(error.message),
    );
    assert.equal(planWrapAction(wrap("draft"), "pilot", { now: NOW, pilotMemberCount: 2 }).status, "pilot");
    assert.equal(wrapActionSchema.safeParse({ action: "pilot" }).success, false, "a pilot request must name its members");
  });

  test("[AC:a9697d6f:ac_18] launch moves Draft or Pilot to Live and clears cached stats; End now closes the show window", () => {
    for (const status of ["draft", "pilot"] as const) {
      const next = planWrapAction(wrap(status), "launch", { now: NOW, others: [] });
      assert.equal(next.status, "live");
      assert.equal(next.clearCache, true);
      assert.deepEqual(next.launchedAt, NOW);
    }
    const ended = planWrapAction(wrap("live"), "end", { now: NOW });
    assert.equal(ended.status, "ended");
    assert.deepEqual(ended.showEnd, NOW);
    assert.equal(wrapPhase({ ...wrap("ended"), showEnd: ended.showEnd! }, NOW), "ended");

    const scheduled = planWrapAction(wrap("live", { showStart: day("2027-01-05") }), "end", { now: NOW });
    assert.ok(scheduled.showStart!.getTime() <= scheduled.showEnd!.getTime(), "ending a scheduled wrap keeps start before end");
    assert.throws(() => planWrapAction(wrap("ended"), "launch", { now: NOW, others: [] }), WrapError);
    assert.equal(wrapPhase(wrap("live", { showEnd: day("2026-12-27") }), NOW), "ended", "a live wrap past its show window counts as ended");
  });

  test("[AC:a9697d6f:ac_19] a show window overlapping a live or scheduled wrap is refused; pilots and ended wraps never block", () => {
    const live = wrap("live", { id: "w2", title: "Q4 wrap", showStart: day("2027-01-15"), showEnd: day("2027-03-01") });
    assert.throws(
      () => planWrapAction(wrap("draft"), "launch", { now: NOW, others: [live] }),
      (error: unknown) => error instanceof WrapError && error.status === 409 && /overlaps "Q4 wrap"/.test(error.message),
    );
    assert.throws(() => planWrapAction(wrap("withdrawn"), "launch", { now: NOW, others: [live] }), WrapError, "relaunch is checked too");

    const pilot = wrap("pilot", { id: "w3" });
    const ended = wrap("live", { id: "w4", showStart: day("2026-12-01"), showEnd: day("2026-12-27") });
    const endedNow = wrap("ended", { id: "w5" });
    const draft = wrap("draft", { id: "w6" });
    assert.equal(findOverlappingWrap(wrap("draft"), [pilot, ended, endedNow, draft], NOW), null);
    assert.equal(planWrapAction(wrap("draft"), "launch", { now: NOW, others: [pilot, ended, endedNow, draft] }).status, "live");
    // Back-to-back windows don't overlap.
    const after = wrap("live", { id: "w7", showStart: day("2027-02-01"), showEnd: day("2027-03-01") });
    assert.equal(planWrapAction(wrap("draft"), "launch", { now: NOW, others: [after] }).status, "live");
    // A pilot can start while another wrap is live.
    assert.equal(planWrapAction(wrap("draft"), "pilot", { now: NOW, pilotMemberCount: 1, others: [live] }).status, "pilot");
  });

  test("[AC:a9697d6f:ac_5] Withdraw works on pilot, live and ended wraps and hides them from members; relaunch clears cached stats", () => {
    for (const status of ["pilot", "live", "ended"] as const) {
      assert.equal(planWrapAction(wrap(status), "withdraw", { now: NOW }).status, "withdrawn");
    }
    assert.throws(() => planWrapAction(wrap("draft"), "withdraw", { now: NOW }), WrapError);
    const withdrawn = wrap("withdrawn");
    assert.equal(canViewWrap(member, withdrawn, { isPilotMember: true }, NOW), false);
    assert.equal(canViewWrap(admin, withdrawn, { isPilotMember: false }, NOW), true);
    const relaunch = planWrapAction(withdrawn, "launch", { now: NOW, others: [] });
    assert.equal(relaunch.status, "live");
    assert.equal(relaunch.clearCache, true);
  });
});

describe("Nasiha Wrap: the shared access check", () => {
  test("[AC:a9697d6f:ac_2] a Draft wrap is visible only to admins, who can see any member's stats", () => {
    const draft = wrap("draft");
    assert.equal(canViewWrap(admin, draft, { isPilotMember: false }, NOW), true);
    assert.equal(canViewWrap(member, draft, { isPilotMember: false }, NOW), false);
    assert.equal(canViewWrap({ ...member, role: "moderator" }, draft, { isPilotMember: false }, NOW), false);
    assert.equal(canViewWrapStats(admin, draft, "admin", { isPilotMember: false }, NOW), true);
    assert.equal(canViewWrapStats(admin, draft, "m1", { isPilotMember: false }, NOW), true);
  });

  test("[AC:a9697d6f:ac_3] a Pilot wrap is visible only to its pilot members and admins", () => {
    const pilot = wrap("pilot");
    assert.equal(canViewWrap(member, pilot, { isPilotMember: true }, NOW), true);
    assert.equal(canViewWrap(other, pilot, { isPilotMember: false }, NOW), false);
    assert.equal(canViewWrap(admin, pilot, { isPilotMember: false }, NOW), true);
    assert.equal(canViewWrapStats(member, pilot, "m1", { isPilotMember: true }, NOW), true);
  });

  test("[AC:a9697d6f:ac_20] signed-out visitors, suspended members and non-admins are refused drafts, other pilots, withdrawn wraps and others' stats", () => {
    const live = wrap("live");
    assert.equal(canViewWrap(null, live, { isPilotMember: false }, NOW), false);
    assert.equal(canViewWrap({ ...member, suspended: true }, live, { isPilotMember: false }, NOW), false);
    assert.equal(canViewWrap({ id: "a", role: "applicant", suspended: false }, live, { isPilotMember: false }, NOW), false);
    assert.equal(canViewWrap(member, wrap("draft"), { isPilotMember: false }, NOW), false);
    assert.equal(canViewWrap(member, wrap("pilot"), { isPilotMember: false }, NOW), false);
    assert.equal(canViewWrap(member, wrap("withdrawn"), { isPilotMember: false }, NOW), false);
    assert.equal(canViewWrap(member, wrap("live", { showStart: day("2027-01-05") }), { isPilotMember: false }, NOW), false, "not before the show window opens");
    assert.equal(canViewWrap(member, live, { isPilotMember: false }, NOW), true);
    assert.equal(canViewWrap(member, wrap("ended"), { isPilotMember: false }, NOW), true, "an ended wrap stays viewable");
    assert.equal(canViewWrapStats(member, live, "m1", { isPilotMember: false }, NOW), true);
    assert.equal(canViewWrapStats(member, live, "m2", { isPilotMember: false }, NOW), false, "never another member's stats");
    assert.equal(canViewWrapStats(null, live, "m1", { isPilotMember: false }, NOW), false);
  });
});

function fakeDeps(overrides: Partial<WrapStatsDeps> = {}) {
  const cache = new Map<string, { stats: WrapStats; computedAt: Date }>();
  const calls = { compute: 0, write: 0 };
  const deps: WrapStatsDeps = {
    loadWrap: async (id) => (id === "w1" ? { id, activityStart: day("2026-01-01"), activityEnd: day("2027-01-01") } : null),
    readCache: async (w, u) => cache.get(`${w}|${u}`) ?? null,
    writeCache: async (w, u, stats, computedAt) => {
      calls.write++;
      const existing = cache.get(`${w}|${u}`);
      if (!existing || existing.stats.version !== WRAP_STATS_VERSION) cache.set(`${w}|${u}`, { stats, computedAt });
    },
    compute: async () => {
      calls.compute++;
      return STATS;
    },
    now: () => NOW,
    logError: () => {},
    ...overrides,
  };
  return { deps, cache, calls };
}

describe("Nasiha Wrap: stats engine", () => {
  test("[AC:a9697d6f:ac_9] a member's stats are computed once and cached; asking again reads the cache", async () => {
    const { deps, calls } = fakeDeps();
    const first = await getWrapWith(deps, "m1", "w1");
    const second = await getWrapWith(deps, "m1", "w1");
    assert.equal(first.status, "ready");
    assert.deepEqual(second, first);
    assert.equal(calls.compute, 1);
    assert.equal(calls.write, 1);
    assert.equal((await getWrapWith(deps, "m1", "missing")).status, "not_found");
  });

  test("stats cached by an earlier computation version are recomputed and replaced", async () => {
    const { deps, cache, calls } = fakeDeps();
    cache.set("w1|m1", { stats: { ...STATS, version: WRAP_STATS_VERSION - 1, topPeople: [{ id: "old", name: "Old" }] }, computedAt: day("2026-12-01") });
    const result = await getWrapWith(deps, "m1", "w1");
    assert.equal(result.status === "ready" && result.stats.version, WRAP_STATS_VERSION);
    assert.equal(calls.compute, 1);
    assert.equal(cache.get("w1|m1")?.stats.version, WRAP_STATS_VERSION, "the stale row is replaced");
    await getWrapWith(deps, "m1", "w1");
    assert.equal(calls.compute, 1, "then read from the cache");
  });

  test("the people slide ranks by combined points, then minutes together, then most recent, then id", () => {
    const at = (d: string) => new Date(`2026-${d}T10:00:00Z`);
    const { session, meeting, reply, sharedThread } = WRAP_PEOPLE_POINTS;
    const ranked = rankPeople(
      [
        // Host of two sessions, two replies, a shared thread: the most time together.
        { userId: "host", points: session, minutes: 60, at: at("12-02") },
        { userId: "host", points: session, minutes: 67, at: at("12-16") },
        { userId: "host", points: reply, at: at("11-01") },
        { userId: "host", points: reply, at: at("11-02") },
        { userId: "host", points: sharedThread, at: at("11-02") },
        // Same two sessions plus forum replies beats same two sessions alone.
        { userId: "forum", points: session, minutes: 50, at: at("12-02") },
        { userId: "forum", points: session, minutes: 50, at: at("12-16") },
        { userId: "forum", points: reply, at: at("10-01") },
        // Two sessions each: more minutes together wins.
        { userId: "near", points: session, minutes: 60, at: at("12-02") },
        { userId: "near", points: session, minutes: 60, at: at("12-16") },
        { userId: "far", points: session, minutes: 40, at: at("12-02") },
        { userId: "far", points: session, minutes: 40, at: at("12-16") },
        // A 1:1 and a session: same points as "near", no minutes, so after it.
        { userId: "meet", points: meeting, at: at("09-19") },
        { userId: "meet", points: session, at: at("12-02") },
      ],
      10,
    );
    assert.deepEqual(ranked, ["host", "forum", "near", "far", "meet"]);
    assert.deepEqual(
      rankPeople([{ userId: "b", points: 2, at: at("01-01") }, { userId: "a", points: 2, at: at("02-01") }], 2),
      ["a", "b"],
      "equal points and minutes: the more recent first",
    );
    assert.deepEqual(rankPeople([{ userId: "b", points: 2, at: at("01-01") }, { userId: "a", points: 2, at: at("01-01") }], 1), ["a"], "then by id");
  });

  test("[AC:a9697d6f:ac_22] if computing fails the result is not ready, nothing is cached, and the next request tries again", async () => {
    let fail = true;
    const { deps, cache, calls } = fakeDeps({
      compute: async () => {
        if (fail) throw new Error("database timeout");
        return STATS;
      },
    });
    assert.deepEqual(await getWrapWith(deps, "m1", "w1"), { status: "not_ready" });
    assert.equal(cache.size, 0);
    assert.equal(calls.write, 0);
    fail = false;
    assert.equal((await getWrapWith(deps, "m1", "w1")).status, "ready");

    const broken = fakeDeps({ loadWrap: async () => Promise.reject(new Error("down")) });
    assert.deepEqual(await getWrapWith(broken.deps, "m1", "w1"), { status: "not_ready" });
  });

  test("[AC:a9697d6f:ac_7] Conference minutes are the union of intervals inside the activity period", () => {
    const t = (hhmm: string, date = "2026-03-01") => new Date(`${date}T${hhmm}:00Z`);
    const from = day("2026-01-01");
    const to = day("2027-01-01");
    // 10:00–10:30 and 10:15–10:45 overlap (45 min), plus 11:00–11:10 (10 min).
    assert.equal(
      unionMinutes(
        [
          { start: t("10:00"), end: t("10:30") },
          { start: t("10:15"), end: t("10:45") },
          { start: t("11:00"), end: t("11:10") },
        ],
        from,
        to,
      ),
      55,
    );
    // Clipped at the period's edges.
    assert.equal(unionMinutes([{ start: t("23:30", "2025-12-31"), end: t("00:20", "2026-01-01") }], from, to), 20);
    assert.equal(unionMinutes([{ start: t("10:00", "2025-06-01"), end: t("11:00", "2025-06-01") }], from, to), 0);
    assert.deepEqual(topCounts(["a", "b", "b", "c", "c", "c"], 2), ["c", "b"]);
    assert.equal(pickPersona({ ...ZERO, sessionsHosted: 2, sessionsAttended: 5 }), "host");
    assert.equal(pickPersona({ ...ZERO, forumReplies: 4 }), "conversationalist");
    assert.equal(pickPersona(ZERO), "explorer");
  });
});

describe("Nasiha Wrap: community totals", () => {
  const TOTALS = { version: 1 as const, sessionsHeld: 12, hoursExchanged: 40, libraryItems: 6, forumPosts: 80, newMembers: 9, topTopic: "Law" };
  const PERIOD = { activityStart: new Date("2026-01-01Z"), activityEnd: new Date("2027-01-01Z") };
  function communityDeps(compute: () => Promise<typeof TOTALS>) {
    const row: { communityStats: unknown; communityComputedAt: Date | null } = { communityStats: null, communityComputedAt: null };
    const calls = { compute: 0, write: 0 };
    const deps = {
      loadWrap: async (id: string) => (id === "w1" ? { id, ...PERIOD, ...row } : null),
      writeCache: async (_id: string, stats: typeof TOTALS, at: Date) => {
        calls.write++;
        if (!row.communityComputedAt) Object.assign(row, { communityStats: stats, communityComputedAt: at });
      },
      compute: async () => {
        calls.compute++;
        return compute();
      },
      logError: () => {},
    };
    return { deps, row, calls };
  }

  test("[AC:d374f884:ac_4] computed once per wrap and then read from the cache", async () => {
    const { deps, calls } = communityDeps(async () => TOTALS);
    assert.deepEqual(await getCommunityWith(deps, "w1"), TOTALS);
    assert.deepEqual(await getCommunityWith(deps, "w1"), TOTALS);
    assert.equal(calls.compute, 1);
    assert.equal(await getCommunityWith(deps, "missing"), null);
  });

  test("[AC:d374f884:ac_5] if computing fails the result is null (no slide), nothing is cached, and the next open tries again", async () => {
    let fail = true;
    const { deps, row, calls } = communityDeps(async () => {
      if (fail) throw new Error("database timeout");
      return TOTALS;
    });
    assert.equal(await getCommunityWith(deps, "w1"), null);
    assert.equal(row.communityComputedAt, null);
    assert.equal(calls.write, 0);
    fail = false;
    assert.deepEqual(await getCommunityWith(deps, "w1"), TOTALS);

    const broken = { ...deps, loadWrap: async () => Promise.reject(new Error("down")) };
    assert.equal(await getCommunityWith(broken, "w1"), null);
    const unwritable = communityDeps(async () => TOTALS);
    assert.deepEqual(
      await getCommunityWith({ ...unwritable.deps, writeCache: async () => Promise.reject(new Error("read-only")) }, "w1"),
      TOTALS,
      "a cache write failure still shows the totals",
    );
  });
});
