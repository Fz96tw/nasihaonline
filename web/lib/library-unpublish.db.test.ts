// DB-backed test for unpublishing a live Library item and republishing it
// (unpublishKnowledgeItem → updateKnowledgeItem → reviewKnowledgeItem), plus
// the discussion thread being hidden while the item is down. Same safety rules
// as the other .db.test.ts files: runs only against a scratch/test database,
//   REFLECTION_TEST_DATABASE_URL=postgresql://…/some_scratch_db npm run test:db
// Emails are not sent (RESEND_API_KEY unset).
import assert from "node:assert/strict";
import { before, describe, it } from "node:test";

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

describe("Library unpublish / republish (DB-backed)", { skip }, () => {
  let db: typeof import("@/lib/db").db;
  let library: typeof import("@/lib/library-server");
  let forums: typeof import("@/lib/forums-server");
  type Actor = Parameters<typeof import("@/lib/library-server").updateKnowledgeItem>[1];

  let author: Actor;
  let admin: Actor;
  let outsider: Actor;
  let inviteeId: string;
  let categoryId: string;
  let communityId: string;
  let forumId: string;
  let curateRuleId: string;
  const suffix = Date.now();

  before(async () => {
    ({ db } = await import("@/lib/db"));
    library = await import("@/lib/library-server");
    forums = await import("@/lib/forums-server");

    const member = (key: string, extra: Record<string, unknown> = {}) =>
      db.user.create({
        data: {
          clerkUserId: `test_unpub_${key}_${suffix}`,
          email: `unpub-${key}-${suffix}@example.test`,
          name: `Unpub ${key}`,
          role: "member",
          tier: "active",
          profile: { create: { listInDirectory: true } },
          ...extra,
        },
      });
    author = (await member("author")) as Actor;
    admin = (await member("admin", { role: "admin" })) as Actor;
    outsider = (await member("outsider")) as Actor;
    inviteeId = (await member("invitee")).id;

    const community = await db.community.create({
      data: { name: `Unpub community ${suffix}`, slug: `unpub-community-${suffix}` },
    });
    communityId = community.id;
    categoryId = (
      await db.knowledgeCategory.create({
        data: { name: `Unpub category ${suffix}`, slug: `unpub-category-${suffix}`, communityId },
      })
    ).id;
    forumId = (await db.forum.create({ data: { name: `Unpub forum ${suffix}`, slug: `unpub-forum-${suffix}` } })).id;
    // A throwaway, inactive rule just to hang the "already earned" event off.
    // Deliberately not the real curate_resource rule: other suites assert on
    // the scratch DB's set of active rules.
    curateRuleId = (
      await db.contributionRule.create({
        data: { activityKey: `test_unpub_${suffix}`, label: "Unpub test rule", type: "earned", hours: 1, active: false },
      })
    ).id;
  });

  async function createLiveItem(visibility: "public" | "restricted" = "public") {
    const publishedAt = new Date("2026-01-15T10:00:00Z");
    const item = await db.knowledgeItem.create({
      data: {
        title: `Unpub item ${Math.random()}`,
        description: "About it",
        body: "<p>Body</p>",
        contentType: "blog_post",
        level: "all_levels",
        contributorId: author.id,
        visibility,
        status: "published",
        publishedAt,
        licenseConsented: true,
        categories: { create: [{ categoryId }] },
        communities: { create: [{ communityId }] },
        invitees: visibility === "restricted" ? { create: [{ userId: inviteeId }] } : undefined,
      },
    });
    // Hours already credited by the original publish.
    await db.contributionEvent.create({
      data: {
        ruleId: curateRuleId,
        actorId: author.id,
        note: "Library submission",
        source: "library_submission",
        knowledgeItemId: item.id,
      },
    });
    const thread = await db.forumThread.create({
      data: { forumId, authorId: outsider.id, title: item.title, knowledgeItemId: item.id },
    });
    return { item, threadId: thread.id, publishedAt };
  }

  function editInput(title: string) {
    return {
      title,
      body: "<p>Edited body</p>",
      contentType: "blog_post" as const,
      level: "all_levels" as const,
      communityIds: [communityId],
      categoryIds: [categoryId],
      tagIds: [],
      youtubeUrl: null,
      externalUrl: null,
      deidentificationConfirmed: false,
      showTitleOverlay: false,
      file: null,
      heroImage: null,
    };
  }

  async function threadVisibleTo(threadId: string, viewerId: string | undefined, isPrivileged = false) {
    const thread = await db.forumThread.findUniqueOrThrow({
      where: { id: threadId },
      select: {
        visibility: true,
        authorId: true,
        removed: true,
        invitees: { select: { userId: true } },
        event: forums.EVENT_THREAD_ACCESS_SELECT,
        knowledgeItem: forums.KNOWLEDGE_ITEM_THREAD_ACCESS_SELECT,
        forum: forums.FORUM_COMMUNITY_ACCESS_SELECT,
      },
    });
    return forums.isThreadVisible(thread, viewerId, isPrivileged, null);
  }

  it("the contributor can unpublish a live item; it then shows only as their preview", async () => {
    const { item } = await createLiveItem();
    const result = await library.unpublishKnowledgeItem(item.id, author);
    assert.equal(result.status, "unpublished");

    assert.equal(await library.getPublishedKnowledgeItemById(item.id, outsider.id, false), null);
    assert.equal(await library.getPublishedKnowledgeItemById(item.id, null, false), null);
    assert.equal(await library.getKnowledgeItemPreviewById(item.id, outsider.id, false), null);
    assert.ok(await library.getKnowledgeItemPreviewById(item.id, author.id, false));
    assert.ok(await library.getKnowledgeItemPreviewById(item.id, admin.id, true));

    const log = await db.adminActionLog.findFirst({ where: { entityId: item.id } });
    assert.equal(log?.action, "content.self_unpublished");
  });

  it("another member can't unpublish it, and only a live item can be unpublished", async () => {
    const { item } = await createLiveItem();
    await assert.rejects(library.unpublishKnowledgeItem(item.id, outsider), /not found/);
    assert.equal((await db.knowledgeItem.findUniqueOrThrow({ where: { id: item.id } })).status, "published");

    await library.unpublishKnowledgeItem(item.id, author);
    await assert.rejects(library.unpublishKnowledgeItem(item.id, author), /Only a published resource/);
  });

  it("a Steward/admin unpublishing someone else's item notifies the contributor", async () => {
    const { item } = await createLiveItem();
    await library.unpublishKnowledgeItem(item.id, admin);
    const notes = await db.notification.findMany({ where: { recipientId: author.id, link: `/library/${item.id}` } });
    assert.equal(notes.length, 1);
    const log = await db.adminActionLog.findFirst({ where: { entityId: item.id } });
    assert.equal(log?.action, "content.unpublished");
  });

  it("hides the discussion while the item is down, from everyone but the contributor and staff", async () => {
    const { item, threadId } = await createLiveItem();
    assert.equal(await threadVisibleTo(threadId, outsider.id), true);

    await library.unpublishKnowledgeItem(item.id, author);
    assert.equal(await threadVisibleTo(threadId, outsider.id), false, "thread starter who isn't the contributor");
    assert.equal(await threadVisibleTo(threadId, undefined), false, "signed out");
    assert.equal(await threadVisibleTo(threadId, author.id), true, "contributor");
    assert.equal(await threadVisibleTo(threadId, admin.id, true), true, "staff");
  });

  it("saving keeps it unpublished; submitting sends it to review; republishing keeps date, hours, invitees and thread", async () => {
    const { item, threadId, publishedAt } = await createLiveItem("restricted");
    await library.unpublishKnowledgeItem(item.id, author);

    const saved = await library.updateKnowledgeItem(item.id, author, editInput("Edited while down"), "save");
    assert.equal(saved.status, "unpublished");

    const submitted = await library.updateKnowledgeItem(item.id, author, editInput("Edited while down"), "submit");
    assert.equal(submitted.status, "pending_review");
    assert.equal(await threadVisibleTo(threadId, inviteeId), false, "still hidden while pending");

    const published = await library.reviewKnowledgeItem(item.id, "publish");
    assert.equal(published.status, "published");

    const after = await db.knowledgeItem.findUniqueOrThrow({
      where: { id: item.id },
      select: { publishedAt: true, visibility: true, invitees: { select: { userId: true } }, forumThread: { select: { id: true } } },
    });
    assert.equal(after.publishedAt?.toISOString(), publishedAt.toISOString(), "original publish date kept");
    assert.equal(after.visibility, "restricted");
    assert.deepEqual(after.invitees.map((i) => i.userId), [inviteeId]);
    assert.equal(after.forumThread?.id, threadId, "same discussion thread");
    assert.equal(await db.contributionEvent.count({ where: { knowledgeItemId: item.id } }), 1, "no second hours credit");
    assert.equal(await threadVisibleTo(threadId, inviteeId), true, "discussion visible again");
  });

  it("an unpublished item can't use draft mode, and a live item can't use save mode", async () => {
    const { item } = await createLiveItem();
    await assert.rejects(library.updateKnowledgeItem(item.id, author, editInput(item.title), "save"), /Only an unpublished/);
    await library.unpublishKnowledgeItem(item.id, author);
    await assert.rejects(library.updateKnowledgeItem(item.id, author, editInput(item.title), "draft"), /Only a draft/);
  });
});
