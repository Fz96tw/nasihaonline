// DB-backed tests for the MCP forum + comment tools (objective 7). Run with
//   REFLECTION_TEST_DATABASE_URL=postgresql://…/some_scratch_db npm run test:db
// Note: writes enqueue the same "forum-sync" search-index job as the web
// routes. Against a scratch DB that job's thread id doesn't exist wherever a
// worker runs it, which makes the worker delete a non-existent search doc (no-op).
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

const HOUR = 3_600_000;
const SITE = "https://nasiha.forums.test";

type Data = { status: string; preview?: string; confirmationToken?: string; result?: Record<string, unknown>; replayed?: boolean };

describe("MCP forum and comment tools (DB-backed)", { skip }, () => {
  let db: typeof import("@/lib/db").db;
  let forums: typeof import("@/lib/mcp/tools/forums");
  let runner: typeof import("@/lib/mcp/runner");
  let redis: typeof import("@/lib/redis").redis;
  type User = Awaited<ReturnType<typeof db.user.create>>;
  const users: Record<string, User> = {};
  const ids: Record<string, string> = {};
  const createdForumSlugs: string[] = [];
  const suffix = `${Date.now()}`;
  const prefix = `test_mcp_forums_${suffix}`;

  const ctxFor = (user: User) =>
    ({
      member: { user, permissions: ["member", "self"], clientId: "client_forums_test", scopes: [], token: "", expiresAt: 0 },
      permittedTools: [],
      siteUrl: SITE,
    }) as never;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  type AnyTool = { handler: (args: any, ctx: any) => Promise<{ data: unknown }> };
  const call = async (tool: AnyTool, args: object, user: User) => (await tool.handler(args, ctxFor(user))).data as Data;
  const confirm = async (tool: AnyTool, args: object, user: User) => {
    const preview = await call(tool, args, user);
    assert.equal(preview.status, "needs_confirmation");
    return call(tool, { ...args, confirmationToken: preview.confirmationToken }, user);
  };
  const hidden = (promise: Promise<unknown>) =>
    assert.rejects(promise, (error: Error) => error instanceof runner.McpToolError && /Not found or not visible/.test(error.message));

  before(async () => {
    ({ db } = await import("@/lib/db"));
    ({ redis } = await import("@/lib/redis"));
    forums = await import("@/lib/mcp/tools/forums");
    runner = await import("@/lib/mcp/runner");

    const make = (key: string) =>
      db.user.create({
        data: {
          clerkUserId: `${prefix}_${key}`,
          email: `${prefix}_${key}@mcp.test`,
          name: `Forum ${key} ${suffix}`,
          role: "member",
          tier: "active",
          profile: { create: { listInDirectory: true } },
        },
      });
    users.me = await make("me");
    users.author = await make("author");
    users.invitee = await make("invitee");
    users.limited = await make("limited");

    for (const [slug, name] of [
      [`mcp-test-${suffix}`, `MCP Test Forum ${suffix}`],
      ["library-discussions", "Library Discussions"],
      ["events", "Events"],
      ["from-the-web", "From the Web"],
    ]) {
      const existing = await db.forum.findUnique({ where: { slug } });
      if (existing) ids[slug] = existing.id;
      else {
        ids[slug] = (await db.forum.create({ data: { slug, name, active: true } })).id;
        createdForumSlugs.push(slug);
      }
    }
    const forumId = ids[`mcp-test-${suffix}`];
    const thread = (title: string, extra: Record<string, unknown> = {}) =>
      db.forumThread.create({
        data: {
          forumId,
          authorId: users.author.id,
          title: `${title} ${suffix}`,
          posts: { create: [{ authorId: users.author.id, body: `Opening post of ${title}` }] },
          ...extra,
        },
      });
    ids.openThread = (await thread("Open thread")).id;
    ids.invitedThread = (await thread("Invited thread", { visibility: "invited", invitees: { create: [{ userId: users.invitee.id }] } })).id;
    ids.removedThread = (await thread("Removed thread", { removed: true })).id;

    ids.publicItem = (
      await db.knowledgeItem.create({
        data: {
          title: `Commentable item ${suffix}`,
          description: "d",
          contentType: "blog_post",
          level: "all_levels",
          contributorId: users.author.id,
          status: "published",
          visibility: "public",
          licenseConsented: true,
          publishedAt: new Date(),
        },
      })
    ).id;
    ids.restrictedItem = (
      await db.knowledgeItem.create({
        data: {
          title: `Restricted commentable ${suffix}`,
          description: "d",
          contentType: "blog_post",
          level: "all_levels",
          contributorId: users.author.id,
          status: "published",
          visibility: "restricted",
          licenseConsented: true,
          publishedAt: new Date(),
          invitees: { create: [{ userId: users.invitee.id }] },
        },
      })
    ).id;
    ids.event = (
      await db.event.create({
        data: {
          title: `Commentable event ${suffix}`,
          type: "lecture",
          hostId: users.author.id,
          startsAt: new Date(Date.now() + 24 * HOUR),
          endsAt: new Date(Date.now() + 25 * HOUR),
          visibility: "community",
          open: true,
          publishedAt: new Date(),
        },
      })
    ).id;
    ids.article = (
      await db.externalArticle.create({
        data: {
          url: `https://example.test/article-${suffix}`,
          title: `Commentable article ${suffix}`,
          excerpt: "e",
          sourceName: "Example",
          status: "approved",
          approvedAt: new Date(),
        },
      })
    ).id;
  });

  after(async () => {
    if (!db) return;
    const userIds = Object.values(users).map((user) => user.id);
    await db.notification.deleteMany({ where: { recipientId: { in: userIds } } });
    await db.forumThread.deleteMany({ where: { OR: [{ authorId: { in: userIds } }, { externalArticleId: ids.article }] } });
    await db.externalArticle.deleteMany({ where: { id: ids.article } });
    await db.event.deleteMany({ where: { hostId: { in: userIds } } });
    await db.knowledgeItem.deleteMany({ where: { contributorId: { in: userIds } } });
    await db.forum.deleteMany({ where: { slug: { in: createdForumSlugs } } });
    await db.mcpCallLog.deleteMany({ where: { userId: { in: userIds } } });
    await db.user.deleteMany({ where: { id: { in: userIds } } });
    await redis.del(`ratelimit:mcp:member:${users.limited?.id}:writes:hour`).catch(() => {});
    await redis.quit().catch(() => {});
    await (await import("@/lib/queues/search-index-queue")).closeSearchIndexQueue();
    await db.$disconnect();
  });

  it("[AC:e935a85c:ac_1] add_comment (comment_create) covers every commentable item type except peer review", () => {
    assert.deepEqual([...forums.COMMENTABLE_ITEM_TYPES], ["library_item", "event", "web_article"]);
    assert.equal(forums.createCommentTool.inputSchema.shape.itemType.safeParse("peer_review").success, false);
  });

  it("[AC:e935a85c:ac_2] [AC:e935a85c:ac_4] create a thread, reply, and comment on each item type — each confirmed first — with the web's notifications", async () => {
    const slug = `mcp-test-${suffix}`;
    const preview = await call(forums.createThreadTool, { forumSlug: slug, title: "Asked via assistant", body: "What do you all think?" }, users.me);
    assert.equal(await db.forumThread.count({ where: { authorId: users.me.id } }), 0, "preview posts nothing");
    const created = await call(forums.createThreadTool, { forumSlug: slug, title: "Asked via assistant", body: "What do you all think?", confirmationToken: preview.confirmationToken }, users.me);
    const newThread = await db.forumThread.findUniqueOrThrow({ where: { id: created.result!.threadId as string }, include: { posts: true } });
    assert.equal(newThread.visibility, "community");
    assert.equal(newThread.posts[0].body, "What do you all think?");
    assert.equal(created.result!.url, `${SITE}/forums/${slug}/${newThread.id}`);

    const reply = await confirm(forums.replyToThreadTool, { threadId: ids.openThread, body: "Adding a thought" }, users.me);
    assert.equal(reply.status, "done");
    // Same notification the web route's createForumPost sends the thread's author.
    const note = await db.notification.findFirst({ where: { recipientId: users.author.id, type: "forum_reply_mention" } });
    assert.match(note!.message, new RegExp(`replied in "Open thread ${suffix}"`));

    for (const [itemType, itemId] of [["library_item", ids.publicItem], ["event", ids.event], ["web_article", ids.article]] as const) {
      const done = await confirm(forums.createCommentTool, { itemType, itemId, body: `A comment on ${itemType}` }, users.me);
      assert.equal(done.status, "done", itemType);
      const post = await db.forumPost.findUniqueOrThrow({ where: { id: done.result!.postId as string } });
      assert.equal(post.body, `A comment on ${itemType}`);
      const comments = (await call(forums.getCommentsTool, { itemType, itemId }, users.author)) as unknown as { posts: { body: string }[] };
      assert.ok(comments.posts.some((entry) => entry.body === `A comment on ${itemType}`), itemType);
    }
  });

  it("[INV:mcp-web-parity] [AC:e935a85c:ac_3] refused on threads and items the member can't see, and on removed threads; validation is the web's", async () => {
    await hidden(call(forums.replyToThreadTool, { threadId: ids.invitedThread, body: "x" }, users.me));
    await hidden(call(forums.getThreadTool, { threadId: ids.invitedThread }, users.me));
    await hidden(call(forums.replyToThreadTool, { threadId: ids.removedThread, body: "x" }, users.me));
    await hidden(call(forums.createCommentTool, { itemType: "library_item", itemId: ids.restrictedItem, body: "x" }, users.me));
    const invitee = await call(forums.getThreadTool, { threadId: ids.invitedThread }, users.invitee);
    assert.ok(invitee);
    assert.equal(forums.replyToThreadTool.inputSchema.shape.body.safeParse("x".repeat(10_001)).success, false);

    const search = (await call(forums.searchThreadsTool, { forumSlug: `mcp-test-${suffix}`, limit: 50 }, users.me)) as unknown as { threads: { id: string }[] };
    const found = new Set(search.threads.map((row) => row.id));
    assert.ok(found.has(ids.openThread));
    assert.ok(!found.has(ids.invitedThread));
    assert.ok(!found.has(ids.removedThread));
  });

  it("[AC:bd979f9b:ac_4] forum_create_thread takes optional skills, by name, for a help request", async () => {
    const slug = `mcp-test-${suffix}`;
    const skill = await db.skill.create({ data: { name: `MCP Help Skill ${suffix}`, slug: `mcp-help-skill-${suffix}` } });
    try {
      const topic = await db.knowledgeCategory.findFirstOrThrow({ select: { id: true } });
      const args = {
        forumSlug: slug,
        title: "Need a hand via assistant",
        body: "Can anyone help?",
        topicIds: [topic.id],
        askingForHelp: true,
        // Case doesn't matter; an unknown name is left out.
        skills: [skill.name.toLowerCase(), "Not a real skill"],
      };
      const preview = await call(forums.createThreadTool, args, users.me);
      assert.match(preview.preview as string, new RegExp(`Skills needed: ${skill.name}\\.`));
      const done = await call(forums.createThreadTool, { ...args, confirmationToken: preview.confirmationToken }, users.me);
      const threadId = done.result!.threadId as string;
      const saved = await db.forumThreadSkill.findMany({ where: { forumThreadId: threadId }, select: { skillId: true } });
      assert.deepEqual(saved.map((row) => row.skillId), [skill.id]);
      assert.equal((await db.forumThread.findUniqueOrThrow({ where: { id: threadId } })).isHelpRequest, true);
    } finally {
      await db.skill.delete({ where: { id: skill.id } });
    }
  });

  it("[AC:e935a85c:ac_5] a retried post with the same idempotency key is not duplicated", async () => {
    const args = { threadId: ids.openThread, body: "Only once please", idempotencyKey: `idem-${suffix}` };
    const preview = await call(forums.replyToThreadTool, args, users.me);
    const first = await call(forums.replyToThreadTool, { ...args, confirmationToken: preview.confirmationToken }, users.me);
    const again = await call(forums.replyToThreadTool, { ...args, confirmationToken: preview.confirmationToken }, users.me);
    assert.equal(again.replayed, true);
    assert.equal(again.result!.postId, first.result!.postId);
    assert.equal(await db.forumPost.count({ where: { threadId: ids.openThread, body: "Only once please" } }), 1);
  });

  it("[AC:e935a85c:ac_6] the post rate limit is enforced with a clear error", async () => {
    // Fill this member's hourly write budget (30), then try to post.
    await redis.set(`ratelimit:mcp:member:${users.limited.id}:writes:hour`, "30", "EX", 3600);
    const preview = await call(forums.replyToThreadTool, { threadId: ids.openThread, body: "Spam?" }, users.limited);
    await assert.rejects(
      call(forums.replyToThreadTool, { threadId: ids.openThread, body: "Spam?", confirmationToken: preview.confirmationToken }, users.limited),
      (error: Error) => error instanceof runner.McpToolError && /hourly limit for actions through AI assistants/.test(error.message),
    );
    assert.equal(await db.forumPost.count({ where: { authorId: users.limited.id } }), 0);
  });
});
