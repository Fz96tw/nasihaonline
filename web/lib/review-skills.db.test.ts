// DB-backed test for peer-review "expertise wanted" skills: storing them on
// create/edit, suggesting reviewers whose profile skills match, and flagging
// matching open calls in the "Members Seeking Reviewers" feed. Same safety
// rules as the other .db.test.ts files: runs only against a scratch/test
// database, e.g.
//   REFLECTION_TEST_DATABASE_URL=postgresql://…/some_scratch_db npm run test:db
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

describe("Peer review skills (DB-backed)", { skip }, () => {
  let db: typeof import("@/lib/db").db;
  let review: typeof import("@/lib/review-server");
  type Actor = Parameters<typeof import("@/lib/review-server").updateReviewItem>[1];

  const suffix = Date.now();
  let submitter: Actor;
  let categoryId: string;
  let skillA: string;
  let skillB: string;
  let skillC: string;
  const members: Record<string, string> = {};

  async function makeUser(
    label: string,
    opts: { skills?: string[]; listInDirectory?: boolean; tier?: "active" | "friend"; openTo?: "mentoring"[] } = {},
  ) {
    const user = await db.user.create({
      data: {
        clerkUserId: `test_review_skills_${label}_${suffix}`,
        email: `review-skills-${label}-${suffix}@example.test`,
        name: `Skills ${label} ${suffix}`,
        role: "member",
        tier: opts.tier ?? "active",
        profile: {
          create: {
            listInDirectory: opts.listInDirectory ?? true,
            openTo: opts.openTo ?? [],
            skills: { create: (opts.skills ?? []).map((skillId) => ({ skillId })) },
          },
        },
      },
    });
    members[label] = user.id;
    return user;
  }

  function createInput(skillIds: string[] | undefined) {
    return {
      title: `Skills item ${Math.random()}`,
      description: "About it",
      contentType: "article" as const,
      level: "all_levels" as const,
      categoryIds: [categoryId],
      tagIds: [],
      skillIds,
      youtubeUrl: null,
      externalUrl: "https://example.test/doc",
      deidentificationConfirmed: false,
      invitedUserIds: [],
      seekingReviewers: true,
      volunteerNote: null,
      file: null,
      heroImage: null,
    };
  }

  before(async () => {
    ({ db } = await import("@/lib/db"));
    review = await import("@/lib/review-server");

    const skill = (label: string) =>
      db.skill.create({ data: { name: `Skill ${label} ${suffix}`, slug: `skill-${label}-${suffix}` } });
    [skillA, skillB, skillC] = (await Promise.all([skill("a"), skill("b"), skill("c")])).map((s) => s.id);

    submitter = (await makeUser("submitter", { skills: [skillA, skillB] })) as Actor;
    await makeUser("both", { skills: [skillA, skillB] });
    await makeUser("oneMentor", { skills: [skillA], openTo: ["mentoring"] });
    await makeUser("one", { skills: [skillB] });
    await makeUser("unrelated", { skills: [skillC] });
    await makeUser("hidden", { skills: [skillA, skillB], listInDirectory: false });
    await makeUser("friend", { skills: [skillA, skillB], tier: "friend" });

    const community = await db.community.create({
      data: { name: `Skills community ${suffix}`, slug: `skills-community-${suffix}` },
    });
    categoryId = (
      await db.knowledgeCategory.create({
        data: { name: `Skills category ${suffix}`, slug: `skills-category-${suffix}`, communityId: community.id },
      })
    ).id;
  });

  it("create stores requested skills, dropping duplicates and unknown ids", async () => {
    const item = await review.createReviewItem(submitter.id, createInput([skillA, skillA, "no-such-skill", skillB]));
    const rows = await db.reviewItemSkill.findMany({ where: { reviewItemId: item.id } });
    assert.deepEqual(rows.map((row) => row.skillId).sort(), [skillA, skillB].sort());

    const forEdit = await review.getReviewItemForEdit(item.id);
    assert.deepEqual(forEdit?.skillIds.sort(), [skillA, skillB].sort());
    const detail = await review.getReviewItemDetail(item.id, submitter);
    assert.deepEqual(detail?.skills.map((s) => s.id).sort(), [skillA, skillB].sort());
  });

  it("update keeps skills when skillIds is omitted, and replaces them when given", async () => {
    const item = await review.createReviewItem(submitter.id, createInput([skillA]));
    const input = createInput(undefined);
    const edit = {
      title: input.title,
      description: input.description,
      contentType: input.contentType,
      level: input.level,
      categoryIds: input.categoryIds,
      tagIds: input.tagIds,
      youtubeUrl: input.youtubeUrl,
      externalUrl: input.externalUrl,
      deidentificationConfirmed: input.deidentificationConfirmed,
      volunteerNote: input.volunteerNote,
      file: null,
      heroImage: null,
    };

    await review.updateReviewItem(item.id, submitter, edit);
    let rows = await db.reviewItemSkill.findMany({ where: { reviewItemId: item.id } });
    assert.deepEqual(rows.map((row) => row.skillId), [skillA]);

    await review.updateReviewItem(item.id, submitter, { ...edit, skillIds: [skillB, skillC] });
    rows = await db.reviewItemSkill.findMany({ where: { reviewItemId: item.id } });
    assert.deepEqual(rows.map((row) => row.skillId).sort(), [skillB, skillC].sort());

    await review.updateReviewItem(item.id, submitter, { ...edit, skillIds: [] });
    assert.equal(await db.reviewItemSkill.count({ where: { reviewItemId: item.id } }), 0);
  });

  it("suggests Directory-visible members by skill overlap, best match first", async () => {
    const suggested = await review.getSuggestedReviewers(submitter.id, [skillA, skillB]);
    const ids = suggested.map((reviewer) => reviewer.id);

    // Two matches outrank one; at one match, open-to-mentoring breaks the tie.
    assert.deepEqual(ids.slice(0, 3), [members.both, members.oneMentor, members.one]);
    assert.deepEqual(suggested[0].matchedSkills.length, 2);
    for (const excluded of ["submitter", "unrelated", "hidden", "friend"]) {
      assert.ok(!ids.includes(members[excluded]), `${excluded} should not be suggested`);
    }

    const withoutBoth = await review.getSuggestedReviewers(submitter.id, [skillA, skillB], [members.both]);
    assert.ok(!withoutBoth.some((reviewer) => reviewer.id === members.both));
    assert.deepEqual(await review.getSuggestedReviewers(submitter.id, []), []);
  });

  it("flags and floats open calls that match the viewer's skills", async () => {
    const matching = await review.createReviewItem(submitter.id, createInput([skillC]));
    // Created later, so it would sort first by recency alone.
    const other = await review.createReviewItem(submitter.id, createInput([skillB]));

    const feed = await review.getSeekingReviewersFeed(members.unrelated);
    const matchIndex = feed.findIndex((item) => item.id === matching.id);
    const otherIndex = feed.findIndex((item) => item.id === other.id);
    assert.ok(matchIndex >= 0 && otherIndex >= 0);
    assert.ok(matchIndex < otherIndex, "matching call should come first");
    assert.deepEqual(feed[matchIndex].matchingSkills.map((s) => s.id), [skillC]);
    assert.deepEqual(feed[otherIndex].matchingSkills, []);
    assert.deepEqual(feed[otherIndex].skills.map((s) => s.id), [skillB]);
  });
});
