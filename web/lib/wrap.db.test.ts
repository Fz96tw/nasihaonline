// DB-backed tests for Nasiha Wrap (PRD §4.21): the stats queries against real
// rows, the stats cache, and the admin lifecycle with its audit log. Run with
//   REFLECTION_TEST_DATABASE_URL=postgresql://…/some_scratch_db npm run test:db
// against a migrated, otherwise-disposable database (same variable and
// "scratch"/"test" name guard as the other DB suites).
import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";

const url = process.env.REFLECTION_TEST_DATABASE_URL;
const dbName = url ? new URL(url).pathname.slice(1) : "";
const skip = !url
  ? "set REFLECTION_TEST_DATABASE_URL to a scratch database to run"
  : !/scratch|test/i.test(dbName)
    ? `refusing to run against "${dbName}": database name must contain "scratch" or "test"`
    : false;

if (url && !skip) process.env.DATABASE_URL = url;

const PREFIX = "test_wrap_";
const DAY = 24 * 60 * 60 * 1000;

describe("Nasiha Wrap (DB-backed)", { skip }, () => {
  let db: typeof import("@/lib/db").db;
  let server: typeof import("@/lib/wrap-server");
  let stats: typeof import("@/lib/wrap-stats-server");
  const ids: Record<string, string> = {};
  const viewer = (key: string, role = "member") => ({ id: ids[key], role, suspended: false });

  const period = { start: new Date("2026-01-01T00:00:00Z"), end: new Date("2027-01-01T00:00:00Z") };
  const inside = (iso: string) => new Date(`2026-${iso}Z`);
  const outside = new Date("2025-06-01T10:00:00Z");

  const cleanup = async () => {
    // Test users, and the test's own system account ("system:test_wrap_…").
    const mine = { OR: [{ clerkUserId: { startsWith: PREFIX } }, { clerkUserId: { startsWith: `system:${PREFIX}` } }] };
    await db.adminActionLog.deleteMany({ where: { actor: mine } });
    await db.wrap.deleteMany({ where: { createdBy: mine } });
    await db.contributionLedger.deleteMany({ where: { user: mine } });
    await db.meetingRequest.deleteMany({ where: { sender: mine } });
    await db.reviewComment.deleteMany({ where: { author: mine } });
    await db.reviewItem.deleteMany({ where: { submitter: mine } });
    await db.forumThread.deleteMany({ where: { author: mine } });
    await db.forum.deleteMany({ where: { slug: { startsWith: PREFIX } } });
    await db.knowledgeItem.deleteMany({ where: { contributor: mine } });
    await db.event.deleteMany({ where: { host: mine } });
    await db.knowledgeCategory.deleteMany({ where: { slug: { startsWith: PREFIX } } });
    await db.community.deleteMany({ where: { slug: { startsWith: PREFIX } } });
    await db.user.deleteMany({ where: mine });
  };

  before(async () => {
    ({ db } = await import("@/lib/db"));
    server = await import("@/lib/wrap-server");
    stats = await import("@/lib/wrap-stats-server");
    await cleanup();

    for (const [key, role] of [
      ["admin", "admin"],
      ["a", "member"],
      ["b", "member"],
      ["c", "member"],
      ["d", "member"],
      // H's people: hosting with no record of H, room-only overlap, and a host link.
      ["h", "member"],
      ["f", "member"],
      ["g", "member"],
      ["k", "member"],
    ] as const) {
      const user = await db.user.create({
        data: { clerkUserId: `${PREFIX}${key}`, email: `${PREFIX}${key}@example.test`, name: `Wrap ${key.toUpperCase()}`, role, tier: "active" },
      });
      ids[key] = user.id;
    }

    const community = await db.community.create({ data: { name: `${PREFIX}Community`, slug: `${PREFIX}community` } });
    const topic = await db.knowledgeCategory.create({ data: { name: `${PREFIX}Healthcare`, slug: `${PREFIX}healthcare`, communityId: community.id } });
    ids.topic = topic.id;
    const secret = await db.knowledgeCategory.create({ data: { name: `${PREFIX}Secret`, slug: `${PREFIX}secret`, communityId: community.id } });

    const event = (title: string, hostKey: string, startsAt: Date, extra: Record<string, unknown> = {}) =>
      db.event.create({ data: { title, type: "webinar", hostId: ids[hostKey], startsAt, publishedAt: startsAt, ...extra } });

    // E1: B hosts, A attends, inside the period.
    const e1 = await event("E1", "b", inside("03-01T10:00:00"), { categories: { create: { categoryId: topic.id } } });
    await db.attendance.createMany({
      data: [
        { eventId: e1.id, userId: ids.b, role: "host", occurrenceDate: e1.startsAt },
        { eventId: e1.id, userId: ids.a, role: "attendee", occurrenceDate: e1.startsAt },
      ],
    });
    await db.meetingPresence.createMany({
      data: [
        { eventId: e1.id, userId: ids.a, occurrenceDate: e1.startsAt, participantSid: `${PREFIX}p1`, joinedAt: inside("03-01T10:00:00"), leftAt: inside("03-01T10:30:00") },
        { eventId: e1.id, userId: ids.a, occurrenceDate: e1.startsAt, participantSid: `${PREFIX}p2`, joinedAt: inside("03-01T10:20:00"), leftAt: inside("03-01T10:40:00") },
        { eventId: e1.id, userId: ids.a, occurrenceDate: e1.startsAt, participantSid: `${PREFIX}p3`, joinedAt: inside("03-01T11:00:00"), leftAt: null },
      ],
    });
    // E2: A attends, but before the period.
    const e2 = await event("E2", "b", outside);
    await db.attendance.create({ data: { eventId: e2.id, userId: ids.a, role: "attendee", occurrenceDate: e2.startsAt } });
    // E3: an invite-only event B and D attend without A.
    const e3 = await event("E3", "b", inside("04-01T10:00:00"), { visibility: "invited", categories: { create: { categoryId: secret.id } } });
    await db.attendance.createMany({
      data: [
        { eventId: e3.id, userId: ids.b, role: "host", occurrenceDate: e3.startsAt },
        { eventId: e3.id, userId: ids.d, role: "attendee", occurrenceDate: e3.startsAt },
      ],
    });
    // E4: cancelled; A's attendance doesn't count.
    const e4 = await event("E4", "b", inside("05-01T10:00:00"), { cancelledAt: inside("04-20T10:00:00") });
    await db.attendance.create({ data: { eventId: e4.id, userId: ids.a, role: "attendee", occurrenceDate: e4.startsAt } });

    await db.contributionLedger.createMany({
      data: [
        { userId: ids.a, type: "earned", status: "confirmed", hours: 2, createdAt: inside("03-02T10:00:00") },
        { userId: ids.a, type: "earned", status: "pending", hours: 5, createdAt: inside("03-02T10:00:00") },
        { userId: ids.a, type: "earned", status: "confirmed", hours: 3, createdAt: outside },
        { userId: ids.a, type: "spent", status: "confirmed", hours: -1, createdAt: inside("06-02T10:00:00") },
      ],
    });

    const item = (status: "published" | "draft" | "rejected", publishedAt: Date | null, title: string, visibility: "public" | "restricted" = "public") =>
      db.knowledgeItem.create({
        data: { title, contentType: "article", status, publishedAt, contributorId: ids.a, visibility, categories: { create: { categoryId: topic.id } } },
      });
    const published = await item("published", inside("02-01T10:00:00"), "A's article");
    await item("published", inside("02-02T10:00:00"), "A's restricted article", "restricted");
    await item("draft", null, "A's draft");
    await item("rejected", null, "A's rejected item");
    await item("published", outside, "A's old article");
    await db.knowledgeItemView.createMany({
      data: [
        { knowledgeItemId: published.id, userId: ids.b, createdAt: inside("02-03T10:00:00") },
        { knowledgeItemId: published.id, userId: ids.a, createdAt: inside("02-03T10:00:00") },
      ],
    });

    const forum = await db.forum.create({ data: { name: `${PREFIX}Forum`, slug: `${PREFIX}forum` } });
    const thread = (authorKey: string, title: string, extra: Record<string, unknown> = {}) =>
      db.forumThread.create({ data: { forumId: forum.id, authorId: ids[authorKey], title, createdAt: inside("07-01T10:00:00"), ...extra } });
    const ownThread = await thread("a", "A's question", { categories: { create: { categoryId: topic.id } } });
    await db.forumPost.create({ data: { threadId: ownThread.id, authorId: ids.a, body: "opening", createdAt: inside("07-01T10:00:00") } });
    await db.forumPost.create({ data: { threadId: ownThread.id, authorId: ids.b, body: "B's answer", createdAt: inside("07-02T10:00:00") } });
    await db.forumPost.create({ data: { threadId: ownThread.id, authorId: ids.a, body: "thanks", createdAt: inside("07-03T10:00:00") } });
    const bThread = await thread("b", "B's question");
    await db.forumPost.create({ data: { threadId: bThread.id, authorId: ids.b, body: "opening", createdAt: inside("07-01T10:00:00") } });
    await db.forumPost.create({ data: { threadId: bThread.id, authorId: ids.a, body: "A's reply", createdAt: inside("07-04T10:00:00") } });
    await db.forumPost.create({ data: { threadId: bThread.id, authorId: ids.a, body: "removed", removed: true, createdAt: inside("07-04T11:00:00") } });
    const group = await thread("a", "A's group message", { isGroupMessage: true, visibility: "invited" });
    await db.forumPost.create({ data: { threadId: group.id, authorId: ids.a, body: "private", createdAt: inside("07-05T10:00:00") } });
    await thread("a", "A's removed thread", { removed: true });
    await db.threadView.createMany({
      data: [
        { threadId: ownThread.id, userId: ids.c, createdAt: inside("07-02T10:00:00") },
        { threadId: group.id, userId: ids.b, createdAt: inside("07-06T10:00:00") },
      ],
    });

    const review = await db.reviewItem.create({
      data: { title: "B's draft", description: "d", contentType: "article", level: "all_levels", submitterId: ids.b, createdAt: inside("08-01T10:00:00") },
    });
    await db.reviewComment.createMany({
      data: [
        { reviewItemId: review.id, authorId: ids.a, body: "nice", createdAt: inside("08-02T10:00:00") },
        { reviewItemId: review.id, authorId: ids.a, body: "more", createdAt: inside("08-03T10:00:00") },
      ],
    });

    await db.memberFollow.create({ data: { followerId: ids.b, followedId: ids.a, createdAt: inside("09-01T10:00:00") } });
    await db.meetingRequest.createMany({
      data: [
        { senderId: ids.a, recipientId: ids.c, topic: "chat", status: "accepted", scheduledAt: inside("10-01T10:00:00") },
        { senderId: ids.a, recipientId: ids.d, topic: "declined", status: "declined", scheduledAt: inside("10-02T10:00:00") },
      ],
    });
    // E5: H hosts, with no host attendance recorded; F was credited.
    const e5 = await event("E5", "h", inside("11-01T10:00:00"));
    await db.attendance.create({ data: { eventId: e5.id, userId: ids.f, role: "attendee", occurrenceDate: e5.startsAt } });
    // E6: K hosts; H and G were only in the room (nobody credited), overlapping 10:30–11:00.
    const e6 = await event("E6", "k", inside("11-05T10:00:00"));
    await db.meetingPresence.createMany({
      data: [
        { eventId: e6.id, userId: ids.h, occurrenceDate: e6.startsAt, participantSid: `${PREFIX}h1`, joinedAt: inside("11-05T10:00:00"), leftAt: inside("11-05T11:00:00") },
        { eventId: e6.id, userId: ids.g, occurrenceDate: e6.startsAt, participantSid: `${PREFIX}g1`, joinedAt: inside("11-05T10:30:00"), leftAt: inside("11-05T11:30:00") },
      ],
    });
    await db.gameRun.create({ data: { game: "tower", userId: ids.a, startedAt: inside("11-01T10:00:00"), finishedAt: inside("11-01T10:05:00"), score: 999 } });
  });

  after(async () => {
    if (db) {
      await cleanup();
      await db.$disconnect();
    }
  });

  it("[AC:a9697d6f:ac_7] counts only activity inside the period: sessions, Conference minutes, hours, library, forum, reviews, opens, topics and people", async () => {
    const s = await stats.computeWrapStats(ids.a, period);
    assert.equal(s.sessionsAttended, 1, "E1 only: E2 is outside the period and E4 was cancelled");
    assert.equal(s.sessionsHosted, 0);
    assert.equal(s.conferenceMinutes, 40, "10:00–10:40 as a union; a connection still open is ignored");
    assert.equal(s.oneOnOnes, 1, "the declined request doesn't count");
    assert.equal(s.hoursEarned, 2, "confirmed, inside the period");
    assert.equal(s.hoursSpent, 1, "confirmed spent hours inside the period, as a positive number");
    assert.equal(s.libraryItems, 2, "published inside the period, the member's own restricted item included");
    assert.equal(s.forumThreads, 1, "not the group message or the removed thread");
    assert.equal(s.forumReplies, 2, "the reply in their own thread and in B's; not the opening post or a removed reply");
    assert.equal(s.peerReviews, 1, "one item, however many comments");
    assert.equal(s.opensOfWork, 2, "B opening the article and C opening the thread; not the member's own open");
    assert.equal(s.newFollowers, 1);
    assert.deepEqual(s.topTopics, [`${PREFIX}Healthcare`]);
    assert.deepEqual(
      s.topPeople.map((p) => p.id),
      [ids.b, ids.c],
    );

    const empty = await stats.computeWrapStats(ids.a, { start: new Date("2024-01-01Z"), end: new Date("2024-02-01Z") });
    assert.equal(empty.sessionsAttended + empty.libraryItems + empty.forumReplies + empty.conferenceMinutes, 0);
    assert.equal(empty.persona, "explorer");
  });

  it("the people slide counts hosting without a record, room-only overlap and the host, ranked by points then minutes then recency", async () => {
    const s = await stats.computeWrapStats(ids.h, period);
    // G: E6 with 30 minutes together; K: hosted E6 (Nov 5); F: credited at H's E5 (Nov 1).
    assert.deepEqual(
      s.topPeople.map((p) => p.id),
      [ids.g, ids.k, ids.f],
    );
  });

  it("[AC:a9697d6f:ac_11] never counts or names content the member couldn't see, and never reads Lantern Tower runs", async () => {
    const s = await stats.computeWrapStats(ids.a, period);
    assert.ok(!s.topPeople.some((p) => p.id === ids.d), "D was only at an invite-only event A didn't attend");
    assert.ok(!s.topTopics.includes(`${PREFIX}Secret`), "that event's topic isn't the member's");
    const json = JSON.stringify(s);
    for (const title of ["A's article", "A's restricted article", "A's question", "B's draft", "E1", "E3"]) {
      assert.ok(!json.includes(title), `stats name no content ("${title}")`);
    }
    assert.ok(!/game|tower|score|floor/i.test(Object.keys(s).join(",")), "no game fields");

    // B's stats don't count A's private group thread opens, nor anything of A's.
    const b = await stats.computeWrapStats(ids.b, period);
    assert.equal(b.opensOfWork, 0);
  });

  it("[AC:a9697d6f:ac_1] [AC:a9697d6f:ac_4] [AC:a9697d6f:ac_3] an admin creates a Draft, edits it, and pilots it only with members chosen", async () => {
    const now = new Date();
    const fields = {
      title: "Wrap test",
      activityStart: period.start,
      activityEnd: period.end,
      showStart: new Date(now.getTime() - DAY),
      showEnd: new Date(now.getTime() + 30 * DAY),
      closingMessage: null,
    };
    const wrap = await server.createWrap(ids.admin, fields);
    ids.wrap = wrap.id;
    assert.equal(wrap.status, "draft");
    await server.updateWrap(ids.admin, wrap.id, { ...fields, title: "Your 2026 on NASIHA", closingMessage: "Thank you" });
    const edited = await db.wrap.findUniqueOrThrow({ where: { id: wrap.id } });
    assert.equal(edited.title, "Your 2026 on NASIHA");
    assert.equal(edited.closingMessage, "Thank you");

    await assert.rejects(server.runWrapAction(ids.admin, wrap.id, "pilot", { memberIds: [] }), /at least one member/);
    assert.equal((await db.wrap.findUniqueOrThrow({ where: { id: wrap.id } })).status, "draft", "left in Draft");

    await server.runWrapAction(ids.admin, wrap.id, "pilot", { memberIds: [ids.a] });
    assert.equal((await db.wrap.findUniqueOrThrow({ where: { id: wrap.id } })).status, "pilot");
    assert.ok(await server.loadWrapForViewer(viewer("a"), wrap.id));
    assert.equal(await server.loadWrapForViewer(viewer("c"), wrap.id), null);
    assert.ok(await server.loadWrapForViewer(viewer("admin", "admin"), wrap.id));

    await server.updateWrap(ids.admin, wrap.id, { ...fields, title: "Your 2026 on NASIHA" });
    const actions = await db.adminActionLog.findMany({ where: { entityType: "Wrap", entityId: wrap.id }, orderBy: { createdAt: "asc" } });
    assert.deepEqual(
      actions.map((a) => a.action),
      ["wrap.create", "wrap.update", "wrap.pilot", "wrap.update"],
    );
  });

  it("[AC:a9697d6f:ac_2] [AC:a9697d6f:ac_9] an admin previews any member's stats before launch; they're computed once and then cached", async () => {
    const draft = await server.createWrap(ids.admin, {
      title: "Draft preview",
      activityStart: period.start,
      activityEnd: period.end,
      showStart: new Date("2030-01-01Z"),
      showEnd: new Date("2030-02-01Z"),
      closingMessage: null,
    });
    assert.equal(await server.loadWrapForViewer(viewer("a"), draft.id), null, "a member can't see a draft");
    assert.equal(await server.getWrapForViewer(viewer("a"), draft.id, ids.a), null);

    const own = await server.getWrapForViewer(viewer("admin", "admin"), draft.id, ids.admin);
    assert.equal(own?.status, "ready");
    const first = await server.getWrapForViewer(viewer("admin", "admin"), draft.id, ids.a);
    assert.equal(first?.status, "ready");

    // New activity after the first computation doesn't change the cached numbers.
    await db.knowledgeItem.create({
      data: { title: "later", contentType: "article", status: "published", publishedAt: inside("12-01T10:00:00"), contributorId: ids.a },
    });
    const second = await server.getWrapForViewer(viewer("admin", "admin"), draft.id, ids.a);
    assert.deepEqual(second, first);
    assert.equal(await db.wrapMemberStats.count({ where: { wrapId: draft.id, userId: ids.a } }), 1);
  });

  it("[AC:a9697d6f:ac_18] [AC:a9697d6f:ac_19] launch clears pilot stats and goes Live; an overlapping launch is refused and changes nothing; End now closes it", async () => {
    await server.getWrapForViewer(viewer("a"), ids.wrap, ids.a);
    assert.equal(await db.wrapMemberStats.count({ where: { wrapId: ids.wrap } }), 1, "cached during the pilot");

    await server.runWrapAction(ids.admin, ids.wrap, "launch");
    const live = await db.wrap.findUniqueOrThrow({ where: { id: ids.wrap } });
    assert.equal(live.status, "live");
    assert.equal(await db.wrapMemberStats.count({ where: { wrapId: ids.wrap } }), 0, "pilot stats discarded");
    assert.ok(await server.loadWrapForViewer(viewer("c"), ids.wrap), "every member sees a live wrap");

    const clash = await server.createWrap(ids.admin, {
      title: "Clash",
      activityStart: period.start,
      activityEnd: period.end,
      showStart: live.showStart,
      showEnd: live.showEnd,
      closingMessage: null,
    });
    await assert.rejects(server.runWrapAction(ids.admin, clash.id, "launch"), /overlaps/);
    assert.equal((await db.wrap.findUniqueOrThrow({ where: { id: clash.id } })).status, "draft");
    assert.equal((await db.wrap.findUniqueOrThrow({ where: { id: ids.wrap } })).status, "live");
    // A pilot is fine alongside it.
    await server.runWrapAction(ids.admin, clash.id, "pilot", { memberIds: [ids.b] });
    await db.wrap.delete({ where: { id: clash.id } });

    const before = Date.now();
    await server.runWrapAction(ids.admin, ids.wrap, "end");
    const ended = await db.wrap.findUniqueOrThrow({ where: { id: ids.wrap } });
    assert.equal(ended.status, "ended");
    assert.ok(ended.showEnd.getTime() <= Date.now() && ended.showEnd.getTime() >= before - 1000);
  });

  it("[AC:a9697d6f:ac_5] [AC:a9697d6f:ac_20] a withdrawn wrap is refused to every non-admin; editing and relaunching recomputes stats", async () => {
    await server.getWrapForViewer(viewer("a"), ids.wrap, ids.a);
    await server.runWrapAction(ids.admin, ids.wrap, "withdraw");
    assert.equal(await server.loadWrapForViewer(viewer("a"), ids.wrap), null);
    assert.equal(await server.getWrapForViewer(viewer("a"), ids.wrap, ids.a), null);
    assert.equal(await server.loadWrapForViewer(null, ids.wrap), null);
    assert.ok(await server.loadWrapForViewer(viewer("admin", "admin"), ids.wrap));

    const now = new Date();
    const wrap = await db.wrap.findUniqueOrThrow({ where: { id: ids.wrap } });
    await server.updateWrap(ids.admin, ids.wrap, {
      title: wrap.title,
      activityStart: wrap.activityStart,
      activityEnd: wrap.activityEnd,
      showStart: now,
      showEnd: new Date(now.getTime() + 7 * DAY),
      closingMessage: wrap.closingMessage,
    });
    assert.equal(await db.wrapMemberStats.count({ where: { wrapId: ids.wrap } }), 1, "still cached before relaunch");
    await server.runWrapAction(ids.admin, ids.wrap, "launch");
    assert.equal((await db.wrap.findUniqueOrThrow({ where: { id: ids.wrap } })).status, "live");
    assert.equal(await db.wrapMemberStats.count({ where: { wrapId: ids.wrap } }), 0, "relaunch discards cached stats");

    // Members still only ever get their own stats.
    assert.ok(await server.getWrapForViewer(viewer("a"), ids.wrap, ids.a));
    assert.equal(await server.getWrapForViewer(viewer("c"), ids.wrap, ids.a), null);
    const actions = await db.adminActionLog.findMany({ where: { entityType: "Wrap", entityId: ids.wrap }, select: { action: true } });
    assert.ok(actions.some((a) => a.action === "wrap.withdraw"));
    assert.ok(actions.some((a) => a.action === "wrap.relaunch"));
  });

  // --- Part 2: the member's slides (resolveWrapView, used by /wrap/[id] and its image) ---

  const wrapFields = (title: string, status: "draft" | "pilot" | "live" | "withdrawn") => ({
    title,
    activityStart: period.start,
    activityEnd: period.end,
    showStart: new Date(Date.now() - DAY),
    showEnd: new Date(Date.now() + 30 * DAY),
    closingMessage: "Thanks for a great year",
    status,
    createdById: ids.admin,
  });

  /** A live wrap of the slides tests' own, so they don't depend on the lifecycle tests above having run. */
  const liveWrap = async () => {
    if (!ids.slides) {
      const wrap = await db.wrap.create({ data: { ...wrapFields("Your 2026 on NASIHA", "live"), launchedAt: new Date() } });
      ids.slides = wrap.id;
    }
    return ids.slides;
  };

  it("[AC:b02769f7:ac_1] a member's view carries the wrap's title, closing message, their name and stats for the slides", async () => {
    const view = await server.resolveWrapView(viewer("a"), await liveWrap());
    assert.equal(view.kind, "ready");
    if (view.kind !== "ready") return;
    assert.equal(view.wrap.title, "Your 2026 on NASIHA");
    assert.equal(view.member.id, ids.a);
    assert.equal(view.member.name, "Wrap A");
    assert.equal(view.member.avatarUrl, null, "no photo uploaded: the cover shows initials");
    assert.deepEqual(Object.keys(view.avatars).sort(), view.stats.topPeople.map((p) => p.id).sort(), "a current photo lookup for each top person");
    assert.ok(view.stats.sessionsAttended >= 1);
  });

  it("[AC:b02769f7:ac_8] [AC:b02769f7:ac_9] signed out goes to sign-in; drafts, other pilots, withdrawn and missing wraps and others' stats are not found", async () => {
    assert.deepEqual(await server.resolveWrapView(null, await liveWrap()), { kind: "signin" });
    assert.deepEqual(await server.resolveWrapView(null, "no-such-wrap"), { kind: "signin" });

    const draft = await db.wrap.create({ data: wrapFields("Slides draft", "draft") });
    const pilot = await db.wrap.create({ data: { ...wrapFields("Slides pilot", "pilot"), pilotMembers: { create: { userId: ids.b } } } });
    const withdrawn = await db.wrap.create({ data: wrapFields("Slides withdrawn", "withdrawn") });

    assert.deepEqual(await server.resolveWrapView(viewer("a"), draft.id), { kind: "not_found" });
    assert.deepEqual(await server.resolveWrapView(viewer("a"), pilot.id), { kind: "not_found" });
    assert.equal((await server.resolveWrapView(viewer("b"), pilot.id)).kind, "ready", "a pilot member sees it");
    assert.deepEqual(await server.resolveWrapView(viewer("a"), withdrawn.id), { kind: "not_found" });
    assert.deepEqual(await server.resolveWrapView(viewer("a"), "no-such-wrap"), { kind: "not_found" });
    assert.deepEqual(await server.resolveWrapView(viewer("c"), await liveWrap(), ids.a), { kind: "not_found" }, "never another member's stats");
    await db.wrap.deleteMany({ where: { id: { in: [draft.id, pilot.id, withdrawn.id] } } });
  });

  it("[AC:b02769f7:ac_7] an admin opens any member's slides, even for a draft", async () => {
    const draft = await db.wrap.create({ data: wrapFields("Admin slides draft", "draft") });
    const view = await server.resolveWrapView(viewer("admin", "admin"), draft.id, ids.a);
    assert.equal(view.kind, "ready");
    if (view.kind === "ready") assert.equal(view.member.id, ids.a);
    await db.wrap.delete({ where: { id: draft.id } });
  });

  it("[AC:b02769f7:ac_10] when the stats can't be computed the view is not ready and nothing is cached", async () => {
    const failing = { ...server.wrapStatsDeps, compute: async () => Promise.reject(new Error("timeout")), logError: () => {} };
    const wrapId = await liveWrap();
    await db.wrapMemberStats.deleteMany({ where: { wrapId, userId: ids.c } });
    const view = await server.resolveWrapView(viewer("c"), wrapId, undefined, failing);
    assert.equal(view.kind, "not_ready");
    if (view.kind === "not_ready") assert.equal(view.wrap.id, wrapId);
    assert.equal(await db.wrapMemberStats.count({ where: { wrapId, userId: ids.c } }), 0);
  });

  // --- Part 3: dashboard card, What's New row, All My Activity (getWrapPrompt, getActivityWraps) ---
  // Show windows years ahead, judged at a fixed `now`, so wraps from the tests above never interfere.

  const at = (iso: string) => new Date(`${iso}T12:00:00Z`);
  const futureWrap = (title: string, status: "pilot" | "live" | "ended" | "withdrawn", start: string, end: string) =>
    db.wrap.create({
      data: {
        title,
        activityStart: period.start,
        activityEnd: period.end,
        showStart: at(start),
        showEnd: at(end),
        status,
        createdById: ids.admin,
      },
    });
  const dismiss = async (key: string, wrapId: string) => {
    const { recordEngagementCardAction } = await import("@/lib/spotlight-server");
    const { wrapCardKey } = await import("@/lib/wrap");
    await recordEngagementCardAction(ids[key], wrapCardKey(wrapId), "opted_out");
  };

  it("[AC:cd2f6f71:ac_1] [AC:cd2f6f71:ac_2] a live wrap's card goes to every member; a pilot's only to its pilot members", async () => {
    const pilot = await futureWrap("Pilot 2031", "pilot", "2031-01-01", "2031-03-01");
    await db.wrapPilotMember.create({ data: { wrapId: pilot.id, userId: ids.b } });
    const now = at("2031-02-01");
    assert.deepEqual(await server.getWrapPrompt(viewer("b"), now), {
      wrapId: pilot.id,
      title: "Pilot 2031",
      card: { greeting: "Hello there!", body: "Pilot 2031 is ready.", signoff: null },
      phase: "pilot",
    });
    assert.equal(
      (await server.getWrapPrompt({ ...viewer("b"), name: "Wrap B" }, now))?.card.greeting,
      "Hello Wrap!",
      "the member's first name fills {name}",
    );
    assert.equal(await server.getWrapPrompt(viewer("c"), now), null, "not a pilot member");
    assert.equal(await server.getWrapPrompt(viewer("admin", "admin"), now), null, "admins not on the pilot list get no card");

    await db.wrap.update({ where: { id: pilot.id }, data: { status: "live" } });
    for (const key of ["a", "b", "c"]) {
      assert.deepEqual(await server.getWrapPrompt(viewer(key), now), {
        wrapId: pilot.id,
        title: "Pilot 2031",
        card: { greeting: "Hello there!", body: "Pilot 2031 is ready.", signoff: null },
        phase: "live",
      });
    }
    assert.equal(await server.getWrapPrompt(viewer("c"), at("2030-12-01")), null, "not before the show window opens");
    ids.future = pilot.id;
  });

  it("[AC:cd2f6f71:ac_4] a dismissal hides the card for that member and wrap only, holds after a pilot launches, and the next wrap is fresh", async () => {
    const now = at("2031-02-01");
    await dismiss("c", ids.future);
    assert.equal(await server.getWrapPrompt(viewer("c"), now), null);
    assert.equal((await server.getWrapPrompt(viewer("a"), now))?.wrapId, ids.future, "other members still see it");

    const pilot = await futureWrap("Pilot 2033", "pilot", "2033-01-01", "2033-03-01");
    await db.wrapPilotMember.create({ data: { wrapId: pilot.id, userId: ids.b } });
    await dismiss("b", pilot.id);
    await db.wrap.update({ where: { id: pilot.id }, data: { status: "live" } });
    assert.equal(await server.getWrapPrompt(viewer("b"), at("2033-02-01")), null, "the pilot dismissal holds after launch");

    const later = await futureWrap("Wrap 2032", "live", "2032-01-01", "2032-03-01");
    assert.equal((await server.getWrapPrompt(viewer("c"), at("2032-02-01")))?.wrapId, later.id, "the next wrap shows a fresh card");
  });

  it("[AC:cd2f6f71:ac_4] Show the card again brings it back for members who dismissed it; dismissing again hides it", async () => {
    const now = at("2031-02-01");
    assert.equal(await server.getWrapPrompt(viewer("c"), now), null, "dismissed in the test above");
    await server.resetWrapCard(ids.admin, ids.future);
    assert.equal((await server.getWrapPrompt(viewer("c"), now))?.wrapId, ids.future, "back after the reset");
    const state = await db.engagementCardState.findFirst({ where: { userId: ids.c, cardKey: `wrap:${ids.future}` } });
    assert.ok(state, "the member's own dismissal row is left in place");

    await new Promise((resolve) => setTimeout(resolve, 10));
    await dismiss("c", ids.future);
    assert.equal(await server.getWrapPrompt(viewer("c"), now), null, "a dismissal after the reset still hides it");

    const ended = await futureWrap("Ended reset", "ended", "2036-01-01", "2036-02-01");
    await assert.rejects(server.resetWrapCard(ids.admin, ended.id), /no card to show again/);
    const log = await db.adminActionLog.findMany({ where: { entityType: "Wrap", entityId: ids.future, action: "wrap.card_reset" } });
    assert.equal(log.length, 1);
  });

  it("[AC:cd2f6f71:ac_5] once the window passes or the wrap is ended there's no card, and All My Activity lists it", async () => {
    const after = at("2031-04-01");
    assert.equal(await server.getWrapPrompt(viewer("a"), after), null);
    assert.ok((await server.getActivityWraps(viewer("a"), after)).some((w) => w.id === ids.future), "listed once its window has passed");

    const ended = await futureWrap("Ended 2034", "ended", "2034-01-01", "2034-01-10");
    const inWindow = at("2034-01-05");
    assert.equal(await server.getWrapPrompt(viewer("a"), inWindow), null, "End now removes the card");
    assert.ok((await server.getActivityWraps(viewer("a"), inWindow)).some((w) => w.id === ended.id));
  });

  it("[AC:cd2f6f71:ac_6] a withdrawn wrap shows on none of the three surfaces, for members or admins", async () => {
    const withdrawn = await futureWrap("Withdrawn 2035", "withdrawn", "2035-01-01", "2035-03-01");
    await db.wrapPilotMember.create({ data: { wrapId: withdrawn.id, userId: ids.b } });
    for (const key of ["b", "c", "admin"]) {
      const v = viewer(key, key === "admin" ? "admin" : "member");
      assert.equal(await server.getWrapPrompt(v, at("2035-02-01")), null);
      assert.ok(!(await server.getActivityWraps(v, at("2035-04-01"))).some((w) => w.id === withdrawn.id));
    }
  });
  // --- Part 4: the "Together, we…" community totals (computeCommunityStats, getWrapCommunity) ---
  // Their own activity period in 2031, so nothing else in the scratch database falls inside it.

  const community = { start: new Date("2031-03-01T00:00:00Z"), end: new Date("2031-04-01T00:00:00Z") };
  const in2031 = (day: number) => new Date(Date.UTC(2031, 2, day, 10));
  let communityReady = false;
  const seedCommunity = async () => {
    if (communityReady) return;
    communityReady = true;
    const newUser = (key: string, extra: Record<string, unknown> = {}) =>
      db.user.create({
        data: { clerkUserId: `${PREFIX}${key}`, email: `${PREFIX}${key}@example.test`, name: `New ${key}`, role: "member", tier: "active", createdAt: in2031(2), ...extra },
      });
    for (const n of [1, 2, 3, 4, 5, 6]) await newUser(`new${n}`);
    await newUser("new_suspended", { suspended: true });
    await newUser("new_applicant", { role: "applicant" });
    const system = await db.user.create({
      data: { clerkUserId: `system:${PREFIX}sys`, email: `${PREFIX}sys@example.test`, name: "NASIHA Board", role: "admin", createdAt: in2031(2) },
    });

    const session = async (day: number, extra: Record<string, unknown> = {}) => {
      const e = await db.event.create({
        data: { title: `Community ${day}`, type: "webinar", hostId: ids.b, startsAt: in2031(day), publishedAt: in2031(1), categories: { create: { categoryId: ids.topic } }, ...extra },
      });
      await db.attendance.createMany({
        data: [
          { eventId: e.id, userId: ids.b, role: "host", occurrenceDate: e.startsAt },
          { eventId: e.id, userId: ids.a, role: "attendee", occurrenceDate: e.startsAt },
        ],
      });
      return e;
    };
    for (const day of [3, 4, 5, 6]) await session(day);
    // A recurring event: two occurrences are two sessions.
    const weekly = await session(10);
    await db.attendance.create({ data: { eventId: weekly.id, userId: ids.a, role: "attendee", occurrenceDate: in2031(17) } });
    await session(20, { cancelledAt: in2031(19) });

    await db.contributionLedger.createMany({
      data: [
        { userId: ids.a, type: "earned", status: "confirmed", hours: 8, createdAt: in2031(5) },
        { userId: ids.b, type: "earned", status: "confirmed", hours: 4.5, createdAt: in2031(6) },
        { userId: ids.b, type: "earned", status: "pending", hours: 20, createdAt: in2031(6) },
        { userId: ids.a, type: "spent", status: "confirmed", hours: -2, createdAt: in2031(6) },
        { userId: system.id, type: "earned", status: "confirmed", hours: 100, createdAt: in2031(6) },
      ],
    });

    for (const [status, title] of [["published", "Community article 1"], ["published", "Community article 2"], ["draft", "Community draft"]] as const) {
      await db.knowledgeItem.create({
        data: { title, contentType: "article", status, publishedAt: status === "published" ? in2031(7) : null, contributorId: ids.a, categories: { create: { categoryId: ids.topic } } },
      });
    }

    const forum = await db.forum.findFirstOrThrow({ where: { slug: `${PREFIX}forum` } });
    const t = await db.forumThread.create({ data: { forumId: forum.id, authorId: ids.a, title: "Community question", createdAt: in2031(8) } });
    const group = await db.forumThread.create({ data: { forumId: forum.id, authorId: ids.a, title: "Community group", isGroupMessage: true, visibility: "invited", createdAt: in2031(8) } });
    const sysThread = await db.forumThread.create({ data: { forumId: forum.id, authorId: system.id, title: "Weekly Reflection", createdAt: in2031(8) } });
    await db.forumPost.createMany({
      data: [
        { threadId: t.id, authorId: ids.a, body: "opening", createdAt: in2031(8) },
        { threadId: t.id, authorId: ids.b, body: "reply", createdAt: in2031(9) },
        { threadId: t.id, authorId: ids.c, body: "reply", createdAt: in2031(9) },
        { threadId: t.id, authorId: ids.c, body: "gone", removed: true, createdAt: in2031(9) },
        { threadId: group.id, authorId: ids.a, body: "private", createdAt: in2031(9) },
        { threadId: sysThread.id, authorId: system.id, body: "prompt", createdAt: in2031(8) },
      ],
    });
  };

  const communityWrap = async (title: string) => {
    await seedCommunity();
    return server.createWrap(ids.admin, {
      title,
      activityStart: community.start,
      activityEnd: community.end,
      showStart: new Date("2041-01-01Z"),
      showEnd: new Date("2041-02-01Z"),
      closingMessage: null,
    });
  };

  it("[AC:d374f884:ac_2] counts only community totals for the period: distinct sessions at non-cancelled events, confirmed earned hours, published Library items, non-removed forum posts outside group messages and new non-system members", async () => {
    await seedCommunity();
    const totals = await stats.computeCommunityStats(community);
    assert.deepEqual(totals, {
      version: 1,
      sessionsHeld: 6,
      hoursExchanged: 12.5,
      libraryItems: 2,
      forumPosts: 3,
      newMembers: 6,
      topTopic: `${PREFIX}Healthcare`,
    });
    const text = JSON.stringify(totals);
    for (const named of ["Community", "Wrap ", "New new", "NASIHA Board", "Weekly Reflection"]) {
      assert.ok(!text.includes(named), `the totals name no people or content (${named})`);
    }
  });

  it("[AC:d374f884:ac_4] community totals are computed once per wrap and cached; editing the activity period or launching clears them", async () => {
    const wrap = await communityWrap("Community cache");
    const first = await server.getWrapCommunity(wrap.id);
    assert.equal(first?.libraryItems, 2);
    const cached = await db.wrap.findUniqueOrThrow({ where: { id: wrap.id } });
    assert.ok(cached.communityComputedAt, "cached on the wrap");

    // New activity after the first computation doesn't change the cached totals.
    const later = await db.knowledgeItem.create({
      data: { title: "Community later", contentType: "article", status: "published", publishedAt: in2031(25), contributorId: ids.a },
    });
    assert.deepEqual(await server.getWrapCommunity(wrap.id), first);

    // Editing the activity period clears them with the member stats.
    await server.updateWrap(ids.admin, wrap.id, {
      title: wrap.title,
      activityStart: community.start,
      activityEnd: new Date("2031-03-31T00:00:00Z"),
      showStart: wrap.showStart,
      showEnd: wrap.showEnd,
      closingMessage: null,
    });
    const edited = await db.wrap.findUniqueOrThrow({ where: { id: wrap.id } });
    assert.equal(edited.communityComputedAt, null);
    assert.equal(edited.communityStats, null);
    assert.equal((await server.getWrapCommunity(wrap.id))?.libraryItems, 3, "recomputed with the new activity");

    // Launching clears them too.
    await server.runWrapAction(ids.admin, wrap.id, "pilot", { memberIds: [ids.a] });
    assert.ok((await db.wrap.findUniqueOrThrow({ where: { id: wrap.id } })).communityComputedAt, "a pilot keeps them");
    await server.runWrapAction(ids.admin, wrap.id, "launch", { now: new Date("2041-01-02Z") });
    const launched = await db.wrap.findUniqueOrThrow({ where: { id: wrap.id } });
    assert.equal(launched.status, "live");
    assert.equal(launched.communityComputedAt, null);
    await db.wrap.delete({ where: { id: wrap.id } });
    await db.knowledgeItem.delete({ where: { id: later.id } });
  });

  it("[AC:d374f884:ac_1] a member's view carries the wrap's community totals for the Together slide", async () => {
    const wrap = await communityWrap("Community view");
    const view = await server.resolveWrapView(viewer("admin", "admin"), wrap.id, ids.a);
    assert.equal(view.kind, "ready");
    if (view.kind !== "ready") return;
    assert.equal(view.community?.sessionsHeld, 6);
    const { buildWrapSlides } = await import("@/lib/wrap-slides");
    const kinds = buildWrapSlides(view.stats, { title: wrap.title, closingMessage: null, memberName: "A", community: view.community }).map((s) => s.kind);
    assert.deepEqual(kinds.slice(-3), ["summary", "together", "thanks"]);
    await db.wrap.delete({ where: { id: wrap.id } });
  });

  it("[AC:d374f884:ac_5] when the community totals can't be computed the member still gets their wrap, without them, and nothing is cached", async () => {
    const wrap = await communityWrap("Community failure");
    const failing = { ...server.wrapCommunityDeps, compute: async () => Promise.reject(new Error("timeout")), logError: () => {} };
    const view = await server.resolveWrapView(viewer("admin", "admin"), wrap.id, ids.a, undefined, undefined, failing);
    assert.equal(view.kind, "ready");
    if (view.kind === "ready") assert.equal(view.community, null);
    assert.equal((await db.wrap.findUniqueOrThrow({ where: { id: wrap.id } })).communityComputedAt, null);
    await db.wrap.delete({ where: { id: wrap.id } });
  });
});
