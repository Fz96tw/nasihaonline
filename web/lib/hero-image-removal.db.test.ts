// DB-backed test for removing a hero/banner image from a Library item and a
// peer-review item on edit, and for the shared-key guard that keeps a
// review item and its published Library copy from deleting each other's
// image. Same safety rules as the other .db.test.ts files: runs only
// against a scratch/test database, e.g.
//   REFLECTION_TEST_DATABASE_URL=postgresql://…/some_scratch_db npm run test:db
// Hero keys here are made up. The object-storage delete runs after the DB
// commit and the test env has no MinIO credentials, so storage errors are
// ignored (storageTolerant) and only the DB outcome is asserted.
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

describe("Hero image removal (DB-backed)", { skip }, () => {
  let db: typeof import("@/lib/db").db;
  let library: typeof import("@/lib/library-server");
  let review: typeof import("@/lib/review-server");
  let heroRefs: typeof import("@/lib/knowledge-hero-image-server");
  type Actor = Parameters<typeof import("@/lib/library-server").updateKnowledgeItem>[1];

  let author: Actor;
  let categoryId: string;
  let communityId: string;
  const suffix = Date.now();
  const fakeKey = (label: string) => `test-hero-${label}-${suffix}.png`;

  before(async () => {
    ({ db } = await import("@/lib/db"));
    library = await import("@/lib/library-server");
    review = await import("@/lib/review-server");
    heroRefs = await import("@/lib/knowledge-hero-image-server");

    author = (await db.user.create({
      data: {
        clerkUserId: `test_hero_author_${suffix}`,
        email: `hero-author-${suffix}@example.test`,
        name: "Hero author",
        role: "member",
        tier: "active",
        profile: { create: { listInDirectory: true } },
      },
    })) as Actor;
    const community = await db.community.create({ data: { name: `Hero community ${suffix}`, slug: `hero-community-${suffix}` } });
    communityId = community.id;
    categoryId = (
      await db.knowledgeCategory.create({
        data: { name: `Hero category ${suffix}`, slug: `hero-category-${suffix}`, communityId },
      })
    ).id;
  });

  async function createLibraryItem(heroImageUrl: string | null) {
    return db.knowledgeItem.create({
      data: {
        title: `Hero item ${Math.random()}`,
        description: "About it",
        body: "<p>Body</p>",
        contentType: "blog_post",
        level: "all_levels",
        contributorId: author.id,
        visibility: "public",
        status: "published",
        licenseConsented: true,
        heroImageUrl,
        showTitleOverlay: heroImageUrl !== null,
        categories: { create: [{ categoryId }] },
        communities: { create: [{ communityId }] },
      },
    });
  }

  /** Runs an update whose post-commit MinIO delete may fail in this env; any other error still fails the test. */
  async function storageTolerant(run: () => Promise<unknown>) {
    try {
      await run();
    } catch (error) {
      if ((error as { name?: string }).name !== "S3Error" && (error as { code?: string }).code !== "ECONNREFUSED") throw error;
    }
  }

  function libraryEdit(extra: { removeHeroImage?: boolean; showTitleOverlay?: boolean }) {
    return {
      title: "Edited",
      body: "<p>Body</p>",
      contentType: "blog_post" as const,
      level: "all_levels" as const,
      communityIds: [communityId],
      categoryIds: [categoryId],
      tagIds: [],
      youtubeUrl: null,
      externalUrl: null,
      deidentificationConfirmed: false,
      showTitleOverlay: extra.showTitleOverlay ?? true,
      file: null,
      heroImage: null,
      removeHeroImage: extra.removeHeroImage,
    };
  }

  it("library: removeHeroImage clears the banner and the title overlay", async () => {
    const item = await createLibraryItem(fakeKey("lib-remove"));
    await storageTolerant(() => library.updateKnowledgeItem(item.id, author, libraryEdit({ removeHeroImage: true })));
    const row = await db.knowledgeItem.findUniqueOrThrow({ where: { id: item.id } });
    assert.equal(row.heroImageUrl, null);
    assert.equal(row.showTitleOverlay, false);
  });

  it("library: an edit without removeHeroImage keeps the banner", async () => {
    const key = fakeKey("lib-keep");
    const item = await createLibraryItem(key);
    await library.updateKnowledgeItem(item.id, author, libraryEdit({}));
    const row = await db.knowledgeItem.findUniqueOrThrow({ where: { id: item.id } });
    assert.equal(row.heroImageUrl, key);
    assert.equal(row.showTitleOverlay, true);
  });

  it("peer review: removeHeroImage clears the banner, and the published library copy keeps its shared key", async () => {
    const key = fakeKey("shared");
    const published = await createLibraryItem(key);
    const reviewItem = await db.reviewItem.create({
      data: {
        title: "Review item",
        description: "About it",
        contentType: "article",
        level: "all_levels",
        submitterId: author.id,
        externalUrl: "https://example.test/doc",
        heroImageUrl: key,
        publishedKnowledgeItemId: published.id,
        categories: { create: [{ categoryId }] },
      },
    });

    // No storage call happens here: the guard sees the library copy still uses the key.
    await review.updateReviewItem(reviewItem.id, author, {
      title: "Review item",
      description: "About it",
      contentType: "article",
      level: "all_levels",
      categoryIds: [categoryId],
      tagIds: [],
      youtubeUrl: null,
      externalUrl: "https://example.test/doc",
      deidentificationConfirmed: false,
      volunteerNote: null,
      file: null,
      heroImage: null,
      removeHeroImage: true,
    });

    const reviewRow = await db.reviewItem.findUniqueOrThrow({ where: { id: reviewItem.id } });
    assert.equal(reviewRow.heroImageUrl, null);
    const libraryRow = await db.knowledgeItem.findUniqueOrThrow({ where: { id: published.id } });
    assert.equal(libraryRow.heroImageUrl, key);
    // The library copy still uses the key, so the guard must not delete the object.
    assert.equal(await heroRefs.isKnowledgeHeroImageReferenced(key), true);

    await storageTolerant(() => library.updateKnowledgeItem(published.id, author, libraryEdit({ removeHeroImage: true })));
    assert.equal(await heroRefs.isKnowledgeHeroImageReferenced(key), false);
  });
});
