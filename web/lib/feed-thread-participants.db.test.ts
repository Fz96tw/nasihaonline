// DB-backed acceptance tests for the What's New forum rows' participant avatar
// stack (objective a2ee9d9e): real threads and posts go through getFeedPage,
// and the resulting rows are rendered with the real FeedRow to check what a
// member sees. Runs only against a scratch/test database, like the other
// .db.test.ts files:
//   REFLECTION_TEST_DATABASE_URL=postgresql://…/some_scratch_db npm run test:db
// Every row it creates is removed in after().
import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import * as React from "react";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

const url = process.env.REFLECTION_TEST_DATABASE_URL;
const dbName = url ? new URL(url).pathname.slice(1) : "";
const skip = !url
  ? "set REFLECTION_TEST_DATABASE_URL to a scratch database to run"
  : !/scratch|test/i.test(dbName)
    ? `refusing to run against "${dbName}": database name must contain "scratch" or "test"`
    : false;

if (url && !skip) {
  process.env.DATABASE_URL = url;
  delete process.env.RESEND_API_KEY;
}

// tsx compiles the components' JSX in classic mode (tsconfig has jsx:
// "preserve", which only Next's own compiler handles), so it needs React global.
(globalThis as { React?: typeof React }).React = React;

const MINUTE = 60 * 1000;

describe("What's New forum rows: thread participants (DB-backed)", { skip }, () => {
  let db: typeof import("@/lib/db").db;
  let feed: typeof import("@/lib/feed-server");
  let FeedRow: typeof import("@/components/feed/feed-row").FeedRow;
  type FeedItem = import("@/lib/feed").FeedItem;

  const suffix = `${Date.now()}`;
  let forumId: string;
  // Thread times count back from now so the feed's first page holds them.
  let clock = Date.now() - 60 * MINUTE;
  const tick = () => new Date((clock += MINUTE));

  async function member(key: string, data: Record<string, unknown> = {}) {
    return db.user.create({
      data: {
        clerkUserId: `test_ftp_${key}_${suffix}`,
        email: `ftp-${key}-${suffix}@example.test`,
        name: `FTP ${key}`,
        role: "member",
        tier: "active",
        ...data,
        profile: { create: { listInDirectory: true, followsAllCommunities: true } },
      },
    });
  }

  /** A thread by `starterId` with one reply per entry of `replies`, oldest first. */
  async function thread(
    starterId: string,
    replies: { authorId: string; removed?: boolean }[],
    data: Record<string, unknown> = {},
  ) {
    const createdAt = tick();
    const posts = [
      { authorId: starterId, body: "Opening post", createdAt },
      ...replies.map((reply) => ({ authorId: reply.authorId, body: "A reply", removed: !!reply.removed, createdAt: tick() })),
    ];
    return db.forumThread.create({
      data: {
        forumId,
        authorId: starterId,
        title: `FTP thread ${suffix}`,
        createdAt,
        lastActivityAt: posts[posts.length - 1].createdAt,
        posts: { create: posts },
        ...data,
      },
    });
  }

  async function rowsFor(viewerId: string, threadId: string) {
    const page = await feed.getFeedPage({ cursor: null, types: ["forum_thread"], viewerId, pageSize: 100 });
    const rows = page.items.filter((item) => item.type === "forum_thread" && item.href.includes(threadId));
    return { own: rows.find((row) => !row.isReply), reply: rows.find((row) => row.isReply), all: page.items };
  }

  const render = (item: FeedItem) => renderToStaticMarkup(createElement(FeedRow, { item, currentUserId: item.author.id ?? undefined }));
  const ids = (item: FeedItem | undefined) => item?.participants?.people.map((person) => person.id) ?? [];

  async function sweep() {
    const userIds = (await db.user.findMany({ where: { clerkUserId: { startsWith: "test_ftp_" } }, select: { id: true } })).map((u) => u.id);
    if (userIds.length) {
      await db.memberFollow.deleteMany({ where: { OR: [{ followerId: { in: userIds } }, { followedId: { in: userIds } }] } });
      await db.forumPost.deleteMany({ where: { authorId: { in: userIds } } });
      await db.forumThread.deleteMany({ where: { authorId: { in: userIds } } });
      await db.user.deleteMany({ where: { id: { in: userIds } } });
    }
    await db.forum.deleteMany({ where: { slug: { startsWith: "ftp-general-" } } });
  }

  before(async () => {
    ({ db } = await import("@/lib/db"));
    feed = await import("@/lib/feed-server");
    ({ FeedRow } = await import("@/components/feed/feed-row"));
    await sweep();
    forumId = (
      await db.forum.create({ data: { name: `FTP General ${suffix}`, slug: `ftp-general-${suffix}`, description: "test" } })
    ).id;
  });

  after(async () => {
    if (db) await sweep();
  });

  it("[AC:a2ee9d9e:ac_1] a thread's own row and its reply row both show the other participants as small avatars with \"N replies\" instead of the 💬 icon", async () => {
    const viewer = await member("v1");
    const starter = await member("s1");
    const a = await member("a1");
    const b = await member("b1");
    const t = await thread(starter.id, [{ authorId: a.id }, { authorId: b.id }]);
    const { own, reply } = await rowsFor(viewer.id, t.id);
    assert.ok(own && reply, "both rows are in the feed");

    assert.deepEqual(new Set(ids(own)), new Set([a.id, b.id]));
    assert.deepEqual(new Set(ids(reply)), new Set([starter.id, a.id]));

    const html = render(own);
    assert.match(html, />2 replies</);
    assert.ok(!html.includes('title="Comments"'), "the plain 💬 count is replaced");
    // Stack avatars are 20px (h-5 w-5); the row author's avatar is the 32px sm size (h-8 w-8).
    assert.equal((html.match(/h-5 w-5/g) ?? []).length, 2);
    assert.match(html, /h-8 w-8/);

    const single = await thread(starter.id, [{ authorId: a.id }]);
    const singleRow = (await rowsFor(viewer.id, single.id)).own;
    assert.ok(singleRow);
    assert.match(render(singleRow), />1 reply</);
  });

  it("[AC:a2ee9d9e:ac_2] the stack holds at most 8 avatars (5 below the sm breakpoint) with \"+N\" chips for the rest", async () => {
    const viewer = await member("v2");
    const starter = await member("s2");
    const repliers = [];
    for (let i = 0; i < 11; i++) repliers.push(await member(`r2-${i}`));
    const t = await thread(starter.id, repliers.map((r) => ({ authorId: r.id })));
    const { own } = await rowsFor(viewer.id, t.id);
    assert.ok(own?.participants);
    assert.equal(own.participants.people.length, 8);
    assert.equal(own.participants.total, 11);

    const html = render(own);
    assert.equal((html.match(/h-5 w-5/g) ?? []).length, 8);
    // Avatars 6–8 are hidden on narrow screens.
    assert.equal((html.match(/hidden sm:inline-flex/g) ?? []).length, 3);
    // Narrow: 11 − 5 shown = +6; wide: 11 − 8 shown = +3.
    assert.match(html, /sm:hidden[^"]*">\+6</);
    assert.match(html, /hidden sm:flex[^"]*">\+3</);
  });

  it("[AC:a2ee9d9e:ac_3] the row's own author is never in its participant stack, even after several replies of their own", async () => {
    const viewer = await member("v3");
    const starter = await member("s3");
    const a = await member("a3");
    const t = await thread(starter.id, [{ authorId: a.id }, { authorId: starter.id }, { authorId: a.id }]);
    const { own, reply } = await rowsFor(viewer.id, t.id);
    assert.ok(own && reply);
    assert.equal(own.author.id, starter.id);
    assert.ok(!ids(own).includes(starter.id));
    assert.equal(reply.author.id, a.id);
    assert.ok(!ids(reply).includes(a.id));
    assert.deepEqual(ids(reply), [starter.id]);
  });

  it("[AC:a2ee9d9e:ac_4] members the viewer follows come first, then the rest, each most recently active first", async () => {
    const viewer = await member("v4");
    const starter = await member("s4");
    const [p, q, r, s] = [await member("p4"), await member("q4"), await member("r4"), await member("s4b")];
    // Reply order (oldest → newest): p, q, r, s, then the starter closes it off.
    const t = await thread(starter.id, [{ authorId: p.id }, { authorId: q.id }, { authorId: r.id }, { authorId: s.id }, { authorId: starter.id }]);
    await db.memberFollow.createMany({ data: [{ followerId: viewer.id, followedId: p.id }, { followerId: viewer.id, followedId: r.id }] });
    const { own } = await rowsFor(viewer.id, t.id);
    assert.deepEqual(ids(own), [r.id, p.id, s.id, q.id]);
  });

  it("[AC:a2ee9d9e:ac_5] the stack's tooltip and screen-reader label give the reply count and the participants' names", async () => {
    const viewer = await member("v5");
    const starter = await member("s5");
    const a = await member("a5");
    const b = await member("b5");
    const t = await thread(starter.id, [{ authorId: a.id }, { authorId: b.id }]);
    const { own } = await rowsFor(viewer.id, t.id);
    assert.ok(own);
    const label = "2 replies from FTP b5, FTP a5";
    const html = render(own);
    assert.ok(html.includes(`title="${label}"`), html);
    assert.ok(html.includes(`aria-label="${label}"`), html);

    // Past the 8-avatar cap the label says how many more there are.
    const many = [];
    for (let i = 0; i < 10; i++) many.push(await member(`m5-${i}`));
    const big = await thread(starter.id, many.map((m) => ({ authorId: m.id })));
    const bigRow = (await rowsFor(viewer.id, big.id)).own;
    assert.ok(bigRow);
    assert.match(render(bigRow), /aria-label="10 replies from [^"]+ and 2 more"/);
  });

  it("[AC:a2ee9d9e:ac_6] a thread with nobody but the row's author posting keeps the plain 💬 reply count", async () => {
    const viewer = await member("v6");
    const starter = await member("s6");
    const t = await thread(starter.id, [{ authorId: starter.id }]);
    const { own, reply } = await rowsFor(viewer.id, t.id);
    assert.ok(own && reply);
    for (const row of [own, reply]) {
      assert.equal(row.participants, undefined);
      const html = render(row);
      assert.ok(html.includes('title="Comments"'), "plain 💬 count shown");
      assert.ok(!html.includes("h-5 w-5"), "no avatar stack");
    }
  });

  it("[AC:a2ee9d9e:ac_7] members whose only posts are removed, and suspended members, are left out of the stack and the count", async () => {
    const viewer = await member("v7");
    const starter = await member("s7");
    const live = await member("live7");
    const removedOnly = await member("removed7");
    const suspended = await member("susp7", { suspended: true });
    const mixed = await member("mixed7");
    const t = await thread(starter.id, [
      { authorId: live.id },
      { authorId: removedOnly.id, removed: true },
      { authorId: suspended.id },
      { authorId: mixed.id, removed: true },
      { authorId: mixed.id },
    ]);
    const { own } = await rowsFor(viewer.id, t.id);
    assert.ok(own?.participants);
    assert.deepEqual(new Set(ids(own)), new Set([live.id, mixed.id]));
    assert.equal(own.participants.total, 2);
  });

  it("[INV:content-visibility-everywhere] [AC:a2ee9d9e:ac_8] an invite-only thread's participants never reach a viewer who can't open it", async () => {
    const outsider = await member("out8");
    const invitee = await member("in8");
    const starter = await member("s8");
    const secret = await member("secret8");
    const t = await thread(starter.id, [{ authorId: secret.id }], {
      visibility: "invited",
      invitees: { create: [{ userId: invitee.id }] },
    });

    const outsiderView = await rowsFor(outsider.id, t.id);
    assert.equal(outsiderView.own, undefined);
    assert.equal(outsiderView.reply, undefined);
    assert.ok(
      !outsiderView.all.some((item) => item.participants?.people.some((person) => person.id === secret.id)),
      "the invite-only thread's replier appears in no row's stack",
    );

    // The invitee can open it, so they do see who is in it.
    const inviteeView = await rowsFor(invitee.id, t.id);
    assert.ok(ids(inviteeView.own).includes(secret.id));
  });
});
