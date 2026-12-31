// DB-backed acceptance tests for objective 6b6b9c5a: a reply in a From the
// Web article's discussion is a member post, so What's New lists it as a
// Forum reply row (not a From the Web row), drawn from the forum-thread query
// so a burst of new, undiscussed releases can't push it out. Runs only against
// a scratch/test database, like the other .db.test.ts files:
//   REFLECTION_TEST_DATABASE_URL=postgresql://…/some_scratch_db npm run test:db
// Every row it creates is removed in after().
import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";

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

describe("What's New: From the Web discussion replies are Forum rows (DB-backed)", { skip }, () => {
  let db: typeof import("@/lib/db").db;
  let feed: typeof import("@/lib/feed-server");
  let forums: typeof import("@/lib/forums-server");
  let articles: typeof import("@/lib/curated-articles-server");
  type FeedItem = import("@/lib/feed").FeedItem;

  const suffix = `${Date.now()}`;
  let adminId: string;
  let starterId: string;
  let replierId: string;
  let viewerId: string;
  let taggedCommunityId: string;
  let otherCommunityId: string;
  const userIds: string[] = [];
  const articleIds: string[] = [];
  const communityIds: string[] = [];

  async function member(key: string, role: "admin" | "member" = "member") {
    const user = await db.user.create({
      data: {
        clerkUserId: `test_fad_${key}_${suffix}`,
        email: `fad-${key}-${suffix}@example.test`,
        name: `FAD ${key}`,
        role,
        tier: "active",
        profile: { create: { listInDirectory: true, followsAllCommunities: true } },
      },
    });
    userIds.push(user.id);
    return user.id;
  }

  async function article(key: string, data: Record<string, unknown> = {}) {
    const row = await db.externalArticle.create({
      data: {
        url: `https://fad.example.test/${key}-${suffix}`,
        title: `FAD ${key} ${suffix}`,
        excerpt: "A curated story",
        sourceName: "FAD Pub",
        status: "approved",
        approvedAt: new Date(),
        ...data,
      },
    });
    articleIds.push(row.id);
    return row;
  }

  /** An article with a started discussion (by starterId) and, unless `replyBy` is null, one real reply. */
  async function discussed(key: string, replyBy: string | null = replierId, data: Record<string, unknown> = {}) {
    const row = await article(key, data);
    const { threadId } = await articles.startCuratedArticleDiscussion(row.id, starterId);
    const reply = replyBy
      ? await forums.createForumPost(threadId, replyBy, { body: `Reply on ${key}`, parentId: null, deidentificationConfirmed: false })
      : null;
    return { article: row, threadId, reply };
  }

  const page = (params: Partial<Parameters<typeof feed.getFeedPage>[0]> = {}) =>
    feed.getFeedPage({ cursor: null, viewerId, pageSize: 100, ...params });
  const rowsFor = (items: FeedItem[], threadId: string) => items.filter((item) => item.href.includes(threadId));

  before(async () => {
    ({ db } = await import("@/lib/db"));
    feed = await import("@/lib/feed-server");
    forums = await import("@/lib/forums-server");
    articles = await import("@/lib/curated-articles-server");
    await db.forum.upsert({
      where: { slug: "from-the-web" },
      update: { active: true },
      create: { name: "From the Web", slug: "from-the-web", displayOrder: 9 },
    });
    for (const key of ["tagged", "other"]) {
      const community = await db.community.create({ data: { name: `FAD ${key} ${suffix}`, slug: `fad-${key}-${suffix}` } });
      communityIds.push(community.id);
    }
    [taggedCommunityId, otherCommunityId] = communityIds;
    adminId = await member("admin", "admin");
    starterId = await member("starter");
    replierId = await member("replier");
    viewerId = await member("viewer");
  });

  after(async () => {
    if (!db) return;
    await db.forumThread.deleteMany({ where: { externalArticleId: { in: articleIds } } });
    await db.externalArticle.deleteMany({ where: { id: { in: articleIds } } });
    await db.community.deleteMany({ where: { id: { in: communityIds } } });
    // Replies notify the thread's participants, and unpublishing is an audited admin action.
    await db.forumPost.deleteMany({ where: { authorId: { in: userIds } } });
    await db.notification.deleteMany({ where: { recipientId: { in: userIds } } });
    await db.adminActionLog.deleteMany({ where: { actorId: { in: userIds } } });
    await db.user.deleteMany({ where: { id: { in: userIds } } });
  });

  it("[AC:6b6b9c5a:ac_1] a reply in an article's discussion is a Forum reply row with the article's title and community tags, under Forum not From the Web", async () => {
    const { article: row, threadId, reply } = await discussed("ac1", replierId, {
      communities: { create: { communityId: taggedCommunityId } },
    });
    assert.ok(reply);

    const [replyRow, ...extra] = rowsFor((await page()).items, threadId);
    assert.equal(extra.length, 0, "one row for the thread: the reply, no New thread row");
    assert.equal(replyRow?.type, "forum_thread");
    assert.equal(replyRow?.id, reply.id);
    assert.equal(replyRow?.isReply, true);
    assert.equal(replyRow?.title, row.title);
    assert.equal(replyRow?.excerpt, "Replied in the article discussion");
    assert.equal(replyRow?.author.id, replierId);
    assert.equal(replyRow?.href, `/forums/from-the-web/${threadId}?ref=whats-new#post-${reply.id}`);
    assert.deepEqual(replyRow?.communities, [`FAD tagged ${suffix}`]);

    const forumPill = (await page({ types: ["forum_thread"] })).items;
    assert.ok(forumPill.some((item) => item.id === reply.id), "listed under the Forum pill");
    const articlePill = (await page({ types: ["article"] })).items;
    assert.ok(!articlePill.some((item) => item.id === reply.id), "not listed under From the Web");
    assert.ok(articlePill.some((item) => item.id === row.id), "the article's own row stays under From the Web");
  });

  it("[AC:6b6b9c5a:ac_2] 21+ newer undiscussed releases don't push the reply row out", async () => {
    const { threadId, reply } = await discussed("ac2");
    assert.ok(reply);
    const replyAt = new Date(reply.createdAt);
    const later = new Date(replyAt.getTime() + 1000);
    for (let i = 0; i < 25; i += 1) {
      await article(`ac2-new-${i}`, { approvedAt: new Date(later.getTime() + i * 1000), lastActivityAt: new Date(later.getTime() + i * 1000) });
    }

    for (const items of [(await page()).items, (await page({ pageSize: 20 })).items, (await page({ types: ["forum_thread"], pageSize: 20 })).items]) {
      const replyRow: FeedItem | undefined = rowsFor(items, threadId).find((item) => item.id === reply.id);
      assert.ok(replyRow, "the reply row is still on the first page");
      assert.equal(replyRow.timestamp, replyAt.toISOString(), "at the reply's time");
    }
  });

  it("[AC:6b6b9c5a:ac_3] the Following pane shows the reply row when the viewer follows the replier", async () => {
    const { threadId, reply } = await discussed("ac3");
    assert.ok(reply);
    const following = (await page({ authorIds: [replierId] })).items;
    const replyRow = rowsFor(following, threadId).find((item) => item.id === reply.id);
    assert.equal(replyRow?.type, "forum_thread");
    assert.equal(replyRow?.excerpt, "Replied in the article discussion");

    // Following only the member who clicked Discuss (the automatic opening post) shows nothing for it.
    const starterOnly = (await page({ authorIds: [starterId] })).items;
    assert.equal(rowsFor(starterOnly, threadId).length, 0);
  });

  it("[AC:6b6b9c5a:ac_4] a discussion with only its automatic opening post has no row, and its starter isn't a participant until they really reply", async () => {
    const { article: row, threadId } = await discussed("ac4", null);
    assert.equal(rowsFor((await page()).items, threadId).length, 0, "no row in the mixed feed");
    assert.equal(rowsFor((await page({ types: ["forum_thread"] })).items, threadId).length, 0, "none under Forum");
    assert.equal(rowsFor((await page({ authorIds: [starterId] })).items, threadId).length, 0, "none in Following");

    const reply = await forums.createForumPost(threadId, replierId, { body: "First real reply", parentId: null, deidentificationConfirmed: false });
    const replyRow = rowsFor((await page()).items, threadId).find((item) => item.id === reply.id);
    assert.ok(replyRow);
    assert.ok(!(replyRow.participants?.people ?? []).some((person) => person.id === starterId), "the starter's automatic post doesn't count");
    const own = (await page({ types: ["article"] })).items.find((item) => item.id === row.id);
    assert.deepEqual(own?.bannerParticipants?.people.map((person) => person.id), [replierId]);

    const starterReply = await forums.createForumPost(threadId, starterId, { body: "Now I reply", parentId: null, deidentificationConfirmed: false });
    const starterRow = rowsFor((await page()).items, threadId).find((item) => item.id === starterReply.id);
    assert.equal(starterRow?.author.id, starterId);
    assert.deepEqual(starterRow?.participants?.people.map((person) => person.id), [replierId]);
    const ownAfter = (await page({ types: ["article"] })).items.find((item) => item.id === row.id);
    assert.deepEqual(new Set(ownAfter?.bannerParticipants?.people.map((person) => person.id)), new Set([replierId, starterId]));
  });

  it("[AC:6b6b9c5a:ac_5] an unpublished article's discussion, or one tagged only with communities the viewer hasn't joined, shows no reply rows", async () => {
    // Unpublished by an admin (which also hides the thread)…
    const rejected = await discussed("ac5-rejected");
    await articles.setCuratedArticleStatus(rejected.article.id, adminId, "rejected");
    // …or with its status changed while the thread itself stays live.
    const pending = await discussed("ac5-pending");
    await db.externalArticle.update({ where: { id: pending.article.id }, data: { status: "pending" } });
    for (const items of [(await page()).items, (await page({ types: ["forum_thread"] })).items, (await page({ authorIds: [replierId] })).items]) {
      assert.equal(rowsFor(items, rejected.threadId).length, 0);
      assert.equal(rowsFor(items, pending.threadId).length, 0);
    }

    const tagged = await discussed("ac5-tagged", replierId, { communities: { create: { communityId: taggedCommunityId } } });
    const untagged = await discussed("ac5-untagged");
    const onlyOther = (await page({ communityIds: [otherCommunityId] })).items;
    assert.equal(rowsFor(onlyOther, tagged.threadId).length, 0, "tagged only with a community the viewer hasn't joined");
    assert.equal(rowsFor(onlyOther, untagged.threadId).length, 1, "an untagged article's discussion is for everyone");
    const joined = (await page({ communityIds: [taggedCommunityId] })).items;
    assert.equal(rowsFor(joined, tagged.threadId).length, 1, "shown to members of the tagged community");
  });
});
