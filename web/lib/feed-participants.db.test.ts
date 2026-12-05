// DB-backed test for the participant avatar stack on a forum thread's What's
// New reply row. Same safety rules as the other .db.test.ts files: it only
// runs against a scratch/test database (REFLECTION_TEST_DATABASE_URL).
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

const MINUTE = 60_000;

describe("forum reply row participants (DB-backed)", { skip }, () => {
  let db: typeof import("@/lib/db").db;
  let getFeedPage: typeof import("@/lib/feed-server").getFeedPage;
  type FeedItem = import("@/lib/feed").FeedItem;
  const prefix = `test_feed_participants_${Date.now()}`;
  const userIds: Record<string, string> = {};
  const threadIds: string[] = [];
  let forumId: string;

  // Creates a thread whose posts are written oldest → newest by `authors`
  // (authors[0] starts it); `removed` marks posts by index as removed. The
  // thread is bumped to its newest post so it gets a reply row.
  const thread = async (title: string, authors: string[], removed: number[] = []) => {
    const start = Date.now() - 60 * MINUTE;
    const created = await db.forumThread.create({
      data: { forumId, authorId: userIds[authors[0]], title: `${prefix} ${title}`, createdAt: new Date(start) },
    });
    for (let index = 0; index < authors.length; index++) {
      const key = authors[index];
      await db.forumPost.create({
        data: {
          threadId: created.id,
          authorId: userIds[key],
          body: `${title} post ${index}`,
          createdAt: new Date(start + index * MINUTE),
          removed: removed.includes(index),
        },
      });
    }
    await db.forumThread.update({
      where: { id: created.id },
      data: { lastActivityAt: new Date(start + (authors.length - 1) * MINUTE) },
    });
    threadIds.push(created.id);
    return created.id;
  };

  const rowsFor = async (threadId: string) => {
    const page = await getFeedPage({ cursor: null, types: ["forum_thread"], viewerId: userIds.viewer, viewerRole: "member", pageSize: 100 });
    const rows = page.items.filter((item: FeedItem) => item.href.includes(threadId));
    return { reply: rows.find((item) => item.isReply), own: rows.find((item) => !item.isReply) };
  };
  const names = (item: FeedItem | undefined) => item?.otherParticipants?.members.map((member) => member.name);

  before(async () => {
    ({ db } = await import("@/lib/db"));
    ({ getFeedPage } = await import("@/lib/feed-server"));
    forumId = (await db.forum.upsert({ where: { slug: "general" }, update: { active: true }, create: { name: "General", slug: "general" } })).id;
    // An organizational account, like the NASIHA user that starts Weekly
    // Reflection threads ("system:" clerkUserId prefix).
    userIds.nasiha = (
      await db.user.create({
        data: { clerkUserId: `system:${prefix}`, email: `${prefix}_nasiha@system.invalid`, name: "NASIHA", role: "member", tier: "active" },
      })
    ).id;
    for (const key of ["viewer", "starter", "a", "b", "c", "d", "e", "f"]) {
      userIds[key] = (
        await db.user.create({
          data: {
            clerkUserId: `${prefix}_${key}`,
            email: `${prefix}_${key}@example.test`,
            name: `${key.toUpperCase()} Member`,
            role: "member",
            tier: "active",
            profile: { create: {} },
          },
        })
      ).id;
    }
  });

  after(async () => {
    await db.forumPost.deleteMany({ where: { threadId: { in: threadIds } } });
    await db.forumThread.deleteMany({ where: { id: { in: threadIds } } });
    await db.user.deleteMany({ where: { OR: [{ clerkUserId: { startsWith: prefix } }, { clerkUserId: `system:${prefix}` }] } });
    await db.$disconnect();
  });

  it("[AC:d0fd155b:ac_1] a reply row lists the starter and earlier repliers, most recent first, without the row's replier", async () => {
    // starter, a, b, then a again (latest a post is newer than b's), then c replies last.
    const id = await thread("ordering", ["starter", "a", "b", "a", "c"]);
    const { reply } = await rowsFor(id);
    assert.ok(reply, "the thread has a reply row");
    assert.equal(reply.author.name, "C Member", "the row is credited to the latest replier");
    assert.deepEqual(names(reply), ["A Member", "B Member", "STARTER Member"]);
    assert.equal(reply.otherParticipants?.total, 3);
  });

  it("[AC:d0fd155b:ac_2] at most 3 participants are sent for avatars, with the full count for the +N chip", async () => {
    const id = await thread("overflow", ["starter", "a", "b", "c", "d", "e", "f"]);
    const { reply } = await rowsFor(id);
    assert.equal(reply?.otherParticipants?.members.length, 3);
    assert.equal(reply?.otherParticipants?.total, 6, "starter + a..e, minus f (the row's replier)");
    assert.deepEqual(names(reply), ["E Member", "D Member", "C Member"]);
  });

  it("[AC:d0fd155b:ac_4] removed posts don't count toward participants", async () => {
    // b's only post is removed; a's removed post doesn't matter because a has another.
    const id = await thread("removed", ["starter", "a", "b", "a", "c"], [1, 2]);
    const { reply } = await rowsFor(id);
    assert.deepEqual(names(reply), ["A Member", "STARTER Member"]);
    assert.equal(reply?.otherParticipants?.total, 2);
  });

  it("[AC:d0fd155b:ac_5] no participants when nobody else posted, and never on the thread's own row", async () => {
    const solo = await thread("solo", ["starter", "starter"]);
    const soloRows = await rowsFor(solo);
    assert.ok(soloRows.reply, "the starter's own reply still makes a reply row");
    assert.equal(soloRows.reply.otherParticipants, undefined);

    const busy = await thread("own-row", ["starter", "a", "b"]);
    const busyRows = await rowsFor(busy);
    assert.ok(busyRows.own, "the thread's own row is present");
    assert.equal(busyRows.own.otherParticipants, undefined);
    assert.ok(busyRows.reply?.otherParticipants, "while its reply row has participants");
  });

  it("[AC:d0fd155b:ac_1] an organizational starter (Weekly Reflection's NASIHA account) is never listed", async () => {
    const id = await thread("reflection", ["nasiha", "a", "b"]);
    const { reply } = await rowsFor(id);
    assert.deepEqual(names(reply), ["A Member"], "only the other member, not NASIHA");
    assert.equal(reply?.otherParticipants?.total, 1);

    const onlyNasiha = await thread("reflection-first-reply", ["nasiha", "a"]);
    assert.equal((await rowsFor(onlyNasiha)).reply?.otherParticipants, undefined, "a first reply shows no stack at all");
  });

  it("[AC:d0fd155b:ac_6] participants for the whole page come from one grouped post query", async () => {
    const delegate = db.forumPost as unknown as { groupBy: (...args: unknown[]) => unknown };
    const original = delegate.groupBy;
    let calls = 0;
    delegate.groupBy = (...args: unknown[]) => {
      calls += 1;
      return original.apply(delegate, args);
    };
    try {
      const page = await getFeedPage({ cursor: null, types: ["forum_thread"], viewerId: userIds.viewer, viewerRole: "member", pageSize: 100 });
      const withParticipants = page.items.filter((item) => threadIds.some((id) => item.href.includes(id)) && item.otherParticipants);
      assert.ok(withParticipants.length >= 4, `several reply rows carry participants (got ${withParticipants.length})`);
      assert.equal(calls, 1);
    } finally {
      delegate.groupBy = original;
    }
  });
});
