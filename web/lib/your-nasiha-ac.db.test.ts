// DB-backed acceptance tests for Community Engagement Phase 1 (PRD §4.13,
// §4.19): review-call cards, People to meet, the onboarding and launch tiles,
// the Directory's listing gate, and the Need help forum in the feed. Each
// test title carries the Planwright criterion it proves. Runs only against a
// scratch/test database, like the other .db.test.ts files:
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

const DAY = 24 * 60 * 60 * 1000;

describe("Community Engagement Phase 1 acceptance (DB-backed)", { skip }, () => {
  let db: typeof import("@/lib/db").db;
  let cards: typeof import("@/lib/engagement-cards-server");
  let forums: typeof import("@/lib/forums-server");
  let feed: typeof import("@/lib/feed-server");
  let members: typeof import("@/lib/members-server");
  type Member = Parameters<typeof import("@/lib/engagement-cards-server").getYourNasiha>[0];

  const suffix = `${Date.now()}`;
  const reviewItemIds: string[] = [];
  const threadIds: string[] = [];
  let createdCommunityId: string | null = null;
  let createdCategoryId: string | null = null;
  let fishingCategoryId: string;
  let needHelpForumId: string;
  let otherForumId: string;
  let savedLaunchedAt: Date | null = null;
  let settingsExisted = false;

  // A profile that passes isProfileComplete.
  const completeProfile = {
    countryRegion: "Canada",
    titleSpecialty: "Engineer",
    availability: ["virtual_meeting" as const],
    expertiseAreas: ["Fly tying"],
    learningTopics: "Rivers",
  };

  async function member(key: string, data: Record<string, unknown> = {}, profile: Record<string, unknown> = {}): Promise<Member> {
    const user = await db.user.create({
      data: {
        clerkUserId: `test_ynac_${key}_${suffix}`,
        email: `ynac-${key}-${suffix}@example.test`,
        name: `YNAC ${key} ${suffix}`,
        role: "member",
        tier: "active",
        ...data,
        profile: { create: { listInDirectory: true, followsAllCommunities: true, ...profile } },
      },
    });
    return user as Member;
  }

  const keysFor = async (user: Member) => (await cards.getYourNasiha(user, null)).listCards.map((card) => card.key);
  const fresh = async (user: Member) => (await db.user.findUniqueOrThrow({ where: { id: user.id } })) as Member;

  async function reviewCall(submitterId: string, overrides: Record<string, unknown> = {}) {
    const item = await db.reviewItem.create({
      data: {
        title: `Review call ${suffix} ${reviewItemIds.length}`,
        description: "Please review",
        contentType: "article",
        level: "all_levels",
        submitterId,
        seekingReviewers: true,
        categories: { create: { categoryId: fishingCategoryId } },
        ...overrides,
      },
    });
    reviewItemIds.push(item.id);
    return item;
  }

  async function needHelpThread(authorId: string, title: string) {
    const thread = await forums.createForumThread(needHelpForumId, authorId, {
      title,
      body: "Any advice?",
      deidentificationConfirmed: false,
      visibility: "community",
      invitedUserIds: [],
      categoryIds: [fishingCategoryId],
    });
    threadIds.push(thread.id);
    return thread;
  }

  /** Removes every member this file creates (and their rows), including ones an interrupted earlier run left behind. */
  async function sweepTestMembers() {
    const ids = (await db.user.findMany({ where: { clerkUserId: { startsWith: "test_ynac_" } }, select: { id: true } })).map((u) => u.id);
    if (ids.length === 0) return;
    await db.reviewItem.deleteMany({ where: { submitterId: { in: ids } } });
    await db.meetingRequest.deleteMany({ where: { OR: [{ senderId: { in: ids } }, { recipientId: { in: ids } }] } });
    await db.forumPost.deleteMany({ where: { authorId: { in: ids } } });
    await db.forumThread.deleteMany({ where: { authorId: { in: ids } } });
    await db.user.deleteMany({ where: { id: { in: ids } } });
  }

  async function setLaunchedAt(value: Date | null) {
    await db.siteSettings.upsert({ where: { id: 1 }, update: { helpButtonsLaunchedAt: value }, create: { id: 1, helpButtonsLaunchedAt: value } });
  }

  before(async () => {
    ({ db } = await import("@/lib/db"));
    cards = await import("@/lib/engagement-cards-server");
    forums = await import("@/lib/forums-server");
    feed = await import("@/lib/feed-server");
    members = await import("@/lib/members-server");
    await sweepTestMembers();

    // Category names match INTEREST_AREA_LABELS ("Fishing" for fishing), which is what matching relies on.
    const existing = await db.knowledgeCategory.findUnique({ where: { name: "Fishing" } });
    if (existing) {
      fishingCategoryId = existing.id;
    } else {
      createdCommunityId = (await db.community.create({ data: { name: `YNAC community ${suffix}`, slug: `ynac-community-${suffix}` } })).id;
      createdCategoryId = (
        await db.knowledgeCategory.create({ data: { name: "Fishing", slug: `ynac-fishing-${suffix}`, communityId: createdCommunityId } })
      ).id;
      fishingCategoryId = createdCategoryId;
    }

    needHelpForumId = (
      await db.forum.upsert({
        where: { slug: "need-help" },
        update: { active: true },
        create: { name: "Need help", slug: "need-help", description: "test" },
      })
    ).id;
    otherForumId = (
      await db.forum.upsert({
        where: { slug: `ynac-general-${suffix}` },
        update: {},
        create: { name: `YNAC General ${suffix}`, slug: `ynac-general-${suffix}`, description: "test" },
      })
    ).id;

    const settings = await db.siteSettings.findUnique({ where: { id: 1 }, select: { helpButtonsLaunchedAt: true } });
    settingsExisted = !!settings;
    savedLaunchedAt = settings?.helpButtonsLaunchedAt ?? null;
    await setLaunchedAt(null);
  });

  after(async () => {
    if (!db) return;
    if (settingsExisted) await setLaunchedAt(savedLaunchedAt);
    else await db.siteSettings.deleteMany({ where: { id: 1 } });
    await db.forumThread.deleteMany({ where: { id: { in: threadIds } } });
    await db.forumThread.deleteMany({ where: { forumId: otherForumId } });
    await db.forum.deleteMany({ where: { id: otherForumId } });
    await sweepTestMembers();
    if (createdCategoryId) await db.knowledgeCategory.deleteMany({ where: { id: createdCategoryId } });
    if (createdCommunityId) await db.community.deleteMany({ where: { id: createdCommunityId } });
  });

  // --- 1.1 card engine ------------------------------------------------------

  it("[AC:a10d4d96:ac_4] an expert gets a matching review-call card at priority 2, everyone else at 3", async () => {
    const submitter = await member("rc-submitter", {}, { careerStage: "student" });
    const expert = await member("rc-expert", {}, { careerStage: "expert", interestAreas: ["fishing"] });
    const early = await member("rc-early", {}, { careerStage: "early_career", interestAreas: ["fishing"] });
    const item = await reviewCall(submitter.id);
    const key = `review-call:${item.id}`;
    const expertCard = (await cards.getYourNasiha(expert, null)).listCards.find((card) => card.key === key);
    const earlyCard = (await cards.getYourNasiha(early, null)).listCards.find((card) => card.key === key);
    assert.equal(expertCard?.priority, 2);
    assert.equal(earlyCard?.priority, 3);
  });

  it("[INV:content-visibility-everywhere] [INV:no-prompts-about-own-content] [AC:a10d4d96:ac_5] review-call cards skip closed and invite-only items, the member's own, and ones they've volunteered for", async () => {
    const submitter = await member("rc5-submitter", {}, { careerStage: "student" });
    const viewer = await member("rc5-viewer", {}, { careerStage: "expert", interestAreas: ["fishing"] });
    const open = await reviewCall(submitter.id);
    const closed = await reviewCall(submitter.id, { status: "closed" });
    const inviteOnly = await reviewCall(submitter.id, { seekingReviewers: false });
    const own = await reviewCall(viewer.id);
    const volunteered = await reviewCall(submitter.id);
    await db.reviewVolunteerOffer.create({ data: { reviewItemId: volunteered.id, userId: viewer.id } });

    const keys = await keysFor(viewer);
    assert.ok(keys.includes(`review-call:${open.id}`), keys.join(", "));
    for (const excluded of [closed, inviteOnly, own, volunteered]) {
      assert.ok(!keys.includes(`review-call:${excluded.id}`), `review-call:${excluded.id} should be excluded`);
    }
  });

  it("[AC:a10d4d96:ac_2] card keys carry the item id, and the list is in priority order", async () => {
    const submitter = await member("rc2-submitter", {}, { careerStage: "student" });
    const viewer = await member("rc2-viewer", {}, { careerStage: "student", interestAreas: ["fishing"] });
    const item = await reviewCall(submitter.id);
    await db.meetingRequest.create({
      data: {
        senderId: submitter.id,
        recipientId: viewer.id,
        topic: "Casting",
        proposedTimes: [new Date(Date.now() + 2 * DAY)],
        messages: { create: { senderId: submitter.id, action: "created", body: "hi" } },
      },
    });
    const list = (await cards.getYourNasiha(viewer, null)).listCards.filter((card) => card.kind !== "onboarding");
    const keys = list.map((card) => card.key);
    assert.ok(keys.includes(`review-call:${item.id}`), keys.join(", "));
    assert.ok(keys.some((key) => /^meeting-request:\w+:\w+$/.test(key)), keys.join(", "));
    const priorities = list.map((card) => card.priority);
    assert.deepEqual(priorities, [...priorities].sort((a, b) => a - b));
    assert.equal(list[0].key.startsWith("meeting-request:"), true);
  });

  // --- 1.3 Directory ----------------------------------------------------------

  it("[INV:directory-opt-out-respected] [AC:abba4bb3:ac_6] the Directory list never includes members who opted out of it", async () => {
    const listed = await member("dir-listed", {}, { openTo: ["mentoring"], interestAreas: ["fishing"] });
    const unlisted = await member("dir-unlisted", {}, { openTo: ["mentoring"], interestAreas: ["fishing"], listInDirectory: false });
    const ids = (await members.getDirectoryMembers()).map((m) => m.id);
    assert.ok(ids.includes(listed.id));
    assert.ok(!ids.includes(unlisted.id));
  });

  // --- 1.4 Need help forum ---------------------------------------------------

  it("[AC:1c958414:ac_1] the Need help forum is listed on /forums with no community, and members can follow it", async () => {
    const viewer = await member("forum-follow", {}, { followsAllCommunities: false });
    const listed = (await forums.getForumCategories(viewer.id, false)).find((forum) => forum.slug === "need-help");
    assert.ok(listed, "Need help should be listed");
    assert.equal(listed.communityId, null);
    assert.deepEqual(await forums.toggleForumFollow(needHelpForumId, viewer.id), { following: true });
  });

  it("[AC:1c958414:ac_4] [AC:1c958414:ac_5] a Need help thread is a help request in the feed; Help wanted lists only those, Forum and the full feed still include it", async () => {
    const author = await member("feed-author");
    const viewer = await member("feed-viewer");
    const help = await needHelpThread(author.id, `Which reel? ${suffix}`);
    const other = await forums.createForumThread(otherForumId, author.id, {
      title: `Ordinary thread ${suffix}`,
      body: "Hello",
      deidentificationConfirmed: false,
      visibility: "community",
      invitedUserIds: [],
      categoryIds: [],
    });
    threadIds.push(other.id);

    const ids = (items: { id: string }[]) => items.map((item) => item.id);
    const helpOnly = await feed.getFeedPage({ cursor: null, types: ["forum_thread"], helpOnly: true, viewerId: viewer.id, pageSize: 50 });
    assert.ok(ids(helpOnly.items).includes(help.id));
    assert.ok(!ids(helpOnly.items).includes(other.id));
    for (const item of helpOnly.items) assert.equal(item.helpRequest, true, `${item.id} in Help wanted isn't a Need help thread`);

    const forumPill = await feed.getFeedPage({ cursor: null, types: ["forum_thread"], viewerId: viewer.id, pageSize: 50 });
    assert.ok(ids(forumPill.items).includes(help.id));
    assert.ok(ids(forumPill.items).includes(other.id));
    assert.equal(forumPill.items.find((item) => item.id === help.id)?.helpRequest, true);
    assert.ok(!forumPill.items.find((item) => item.id === other.id)?.helpRequest);

    const all = await feed.getFeedPage({ cursor: null, viewerId: viewer.id, pageSize: 50 });
    assert.ok(ids(all.items).includes(help.id));
  });

  it("[INV:need-help-visible-to-all] [AC:1c958414:ac_6] Need help threads reach members who only follow their own communities", async () => {
    const author = await member("comm-author");
    const viewer = await member("comm-viewer", {}, { followsAllCommunities: false });
    const help = await needHelpThread(author.id, `Knots? ${suffix}`);
    const community = await db.community.create({ data: { name: `YNAC other ${suffix}`, slug: `ynac-other-${suffix}` } });
    try {
      const page = await feed.getFeedPage({
        cursor: null,
        types: ["forum_thread"],
        viewerId: viewer.id,
        communityIds: [community.id],
        pageSize: 50,
      });
      assert.ok(page.items.some((item) => item.id === help.id));
    } finally {
      await db.community.delete({ where: { id: community.id } });
    }
  });

  it("[INV:no-prompts-about-own-content] [AC:1c958414:ac_7] a matching member gets the help card for a new Need help thread; its author never does", async () => {
    const author = await member("help-author", {}, { careerStage: "student", interestAreas: ["fishing"] });
    const helper = await member("help-helper", {}, { careerStage: "student", interestAreas: ["fishing"] });
    const unrelated = await member("help-unrelated", {}, { careerStage: "student", interestAreas: ["law"] });
    const thread = await needHelpThread(author.id, `Best bait? ${suffix}`);
    const key = `help-thread:${thread.id}`;
    const card = (await cards.getYourNasiha(helper, new Date(Date.now() - 60 * 60 * 1000))).listCards.find((c) => c.key === key);
    assert.equal(card?.title, "Someone could use your help");
    assert.equal(card?.popup, true);
    assert.ok(!(await keysFor(author)).includes(key));
    assert.ok(!(await keysFor(unrelated)).includes(key));
  });

  // --- 1.5 People to meet ----------------------------------------------------

  it("[INV:directory-opt-out-respected] [AC:8c6ee936:ac_1] [AC:8c6ee936:ac_4] a student sees 'Possible mentors in {interest}' naming listed mentors, never unlisted ones or themself", async () => {
    const viewer = await member("ptm-student", {}, { ...completeProfile, careerStage: "student", interestAreas: ["camping_hiking"], openTo: ["mentoring"] });
    const mentor = await member("ptm-mentor", {}, { interestAreas: ["camping_hiking"], openTo: ["mentoring"] });
    const hidden = await member("ptm-hidden", {}, { interestAreas: ["camping_hiking"], openTo: ["mentoring"], listInDirectory: false });
    const people = (await cards.getYourNasiha(viewer, null)).listCards.find((card) => card.key.startsWith("people:"));
    assert.ok(people, "expected a People to meet card");
    assert.equal(people.title, "Possible mentors in Camping & Hiking");
    const line = people.lines.join(" ");
    assert.ok(line.includes(mentor.name!), line);
    assert.ok(!line.includes(hidden.name!), line);
    assert.ok(!line.includes(viewer.name!), line);
    assert.equal(people.action?.href, "/members?openTo=mentoring&interest=camping_hiking");
  });

  it("[AC:8c6ee936:ac_2] an expert sees 'Members looking for guidance in {interest}' naming members open to being mentored", async () => {
    const viewer = await member("ptm-expert", {}, { ...completeProfile, careerStage: "expert", interestAreas: ["camping_hiking"] });
    const mentee = await member("ptm-mentee", {}, { interestAreas: ["camping_hiking"], openTo: ["being_mentored"] });
    const people = (await cards.getYourNasiha(viewer, null)).listCards.find((card) => card.key.startsWith("people:"));
    assert.ok(people, "expected a People to meet card");
    assert.match(people.title, /^Members looking for guidance in /);
    assert.ok(people.lines.join(" ").includes(mentee.name!));
  });

  it("[AC:8c6ee936:ac_3] People to meet is list-only and never the pop-up", async () => {
    const viewer = await member("ptm-listonly", {}, { ...completeProfile, careerStage: "student", interestAreas: ["camping_hiking"] });
    await member("ptm-listonly-mentor", {}, { interestAreas: ["camping_hiking"], openTo: ["mentoring"] });
    const data = await cards.getYourNasiha(viewer, null);
    const people = data.listCards.find((card) => card.key.startsWith("people:"));
    assert.equal(people?.popup, false);
    assert.ok(!data.popupCard?.key.startsWith("people:"));
  });

  it("[AC:8c6ee936:ac_5] no People to meet while the profile banner shows, or without interest areas", async () => {
    await member("ptm-banner-mentor", {}, { interestAreas: ["camping_hiking"], openTo: ["mentoring"] });
    const banner = await member("ptm-banner", { requiresProfileOnboarding: true }, { careerStage: "student", interestAreas: ["camping_hiking"] });
    const noInterests = await member("ptm-nointerests", {}, { ...completeProfile, careerStage: "student" });
    assert.ok(!(await keysFor(banner)).some((key) => key.startsWith("people:")));
    assert.ok(!(await keysFor(noInterests)).some((key) => key.startsWith("people:")));
  });

  // --- 1.6 onboarding and launch tiles ----------------------------------------

  it("[AC:deced157:ac_1] the welcome tile is for new members with an incomplete profile, and stops once it's complete", async () => {
    const incomplete = await member("ob-incomplete", { requiresProfileOnboarding: true }, { careerStage: "student" });
    assert.ok((await keysFor(incomplete)).includes("onboarding:profile"));
    await db.profile.update({ where: { userId: incomplete.id }, data: completeProfile });
    assert.ok(!(await keysFor(await fresh(incomplete))).includes("onboarding:profile"));
  });

  it("[AC:deced157:ac_2] the intro tile starts once the profile is complete, and stops after posting or at 30 days", async () => {
    const newcomer = await member("ob-intro", { requiresProfileOnboarding: true }, { careerStage: "student", interestAreas: ["fishing"] });
    assert.ok(!(await keysFor(newcomer)).includes("onboarding:intro"), "not before the profile is complete");
    await db.profile.update({ where: { userId: newcomer.id }, data: completeProfile });
    assert.ok((await keysFor(newcomer)).includes("onboarding:intro"));

    const thread = await forums.createForumThread(otherForumId, newcomer.id, {
      title: `Hello ${suffix}`,
      body: "Hi, I'm new",
      deidentificationConfirmed: false,
      visibility: "community",
      invitedUserIds: [],
      categoryIds: [],
    });
    threadIds.push(thread.id);
    assert.ok(!(await keysFor(newcomer)).includes("onboarding:intro"), "stops after posting");

    const old = await member("ob-intro-old", { requiresProfileOnboarding: true, createdAt: new Date(Date.now() - 31 * DAY) }, {
      ...completeProfile,
      careerStage: "student",
    });
    assert.ok(!(await keysFor(old)).includes("onboarding:intro"), "stops at 30 days");
  });

  it("[AC:deced157:ac_3] grandfathered members with interests never get the add-your-interests tile", async () => {
    const withInterests = await member("ob-has-interests", {}, { careerStage: "student", interestAreas: ["fishing"] });
    const without = await member("ob-no-interests", {}, { careerStage: "student" });
    assert.ok(!(await keysFor(withInterests)).includes("onboarding:interests"));
    assert.ok((await keysFor(without)).includes("onboarding:interests"));
  });

  it("[AC:deced157:ac_7] [AC:deced157:ac_4] the launch tile needs helpButtonsLaunchedAt and only runs for 60 days after it", async () => {
    const viewer = await member("launch", {}, { ...completeProfile, careerStage: "student", interestAreas: ["fishing"] });
    await setLaunchedAt(null);
    assert.ok(!(await keysFor(viewer)).includes("launch:help-buttons"), "never without a launch date");
    await setLaunchedAt(new Date(Date.now() - DAY));
    assert.ok((await keysFor(viewer)).includes("launch:help-buttons"), "shows inside the window");
    await setLaunchedAt(new Date(Date.now() - 61 * DAY));
    assert.ok(!(await keysFor(viewer)).includes("launch:help-buttons"), "gone after 60 days");
    await setLaunchedAt(null);
  });

  it("[AC:deced157:ac_4] clicking Need help? or Can help? (acted) ends the launch tile", async () => {
    const viewer = await member("launch-acted", {}, { ...completeProfile, careerStage: "student", interestAreas: ["fishing"] });
    await setLaunchedAt(new Date(Date.now() - DAY));
    try {
      assert.ok((await keysFor(viewer)).includes("launch:help-buttons"));
      await cards.recordEngagementCardAction(viewer.id, "launch:help-buttons", "acted");
      const data = await cards.getYourNasiha(viewer, null);
      assert.ok(!data.listCards.some((card) => card.key === "launch:help-buttons"));
      assert.notEqual(data.popupCard?.key, "launch:help-buttons");
    } finally {
      await setLaunchedAt(null);
    }
  });

  it("[AC:deced157:ac_5] Don't remind me on a tile is stored per member, so no device shows it again", async () => {
    const viewer = await member("optout", { requiresProfileOnboarding: true }, { careerStage: "student" });
    assert.ok((await keysFor(viewer)).includes("onboarding:profile"));
    await cards.recordEngagementCardAction(viewer.id, "onboarding:profile", "opted_out");
    // A fresh load is what any other device gets: the state comes from the DB, not the browser.
    const data = await cards.getYourNasiha(await fresh(viewer), null);
    assert.ok(!data.listCards.some((card) => card.key === "onboarding:profile"));
    assert.notEqual(data.popupCard?.key, "onboarding:profile");
  });

  it("[INV:engagement-state-own-row] [AC:a10d4d96:ac_7] recording an outcome only ever touches the given member's own row", async () => {
    const a = await member("owner-a");
    const b = await member("owner-b");
    await cards.recordEngagementCardAction(a.id, "next-event:x:y", "dismissed");
    assert.equal(await db.engagementCardState.count({ where: { userId: b.id } }), 0);
    assert.equal(await db.engagementCardState.count({ where: { userId: a.id, cardKey: "next-event:x:y" } }), 1);
  });

  // --- Error cases (suggested 2026-12-11, pending acceptance) ------------------

  it("[INV:content-visibility-everywhere] [AC:a10d4d96:ac_10] error case: a card disappears once its thread is removed or its meeting cancelled", async () => {
    const author = await member("gone-author", {}, { careerStage: "student", interestAreas: ["fishing"] });
    const helper = await member("gone-helper", {}, { careerStage: "student", interestAreas: ["fishing"] });
    const thread = await needHelpThread(author.id, `Lost lure ${suffix}`);
    const threadKey = `help-thread:${thread.id}`;
    const meeting = await db.meetingRequest.create({
      data: {
        senderId: author.id,
        recipientId: helper.id,
        topic: "Rods",
        proposedTimes: [new Date(Date.now() + 2 * DAY)],
        messages: { create: { senderId: author.id, action: "created", body: "hi" } },
      },
    });
    let keys = await keysFor(helper);
    assert.ok(keys.includes(threadKey), keys.join(", "));
    assert.ok(keys.some((key) => key.startsWith(`meeting-request:${meeting.id}:`)), keys.join(", "));

    await db.forumThread.update({ where: { id: thread.id }, data: { removed: true } });
    await db.meetingRequest.update({ where: { id: meeting.id }, data: { status: "cancelled" } });
    keys = await keysFor(helper);
    assert.ok(!keys.includes(threadKey), keys.join(", "));
    assert.ok(!keys.some((key) => key.startsWith(`meeting-request:${meeting.id}:`)), keys.join(", "));
  });

  it("[INV:engagement-state-own-row] [AC:a10d4d96:ac_11] error case: an outcome for an item that no longer exists is accepted and brings no card back", async () => {
    const viewer = await member("gone-outcome");
    const key = `help-thread:gone_${suffix}`;
    for (const action of ["dismissed", "acted", "hidden"] as const) {
      await cards.recordEngagementCardAction(viewer.id, key, action);
    }
    assert.ok(!(await keysFor(viewer)).includes(key));
  });

  it("[INV:engagement-state-own-row] [AC:a10d4d96:ac_12] error case: the same outcome posted twice at once (retry, two tabs) keeps one row and doesn't fail", async () => {
    const viewer = await member("twice");
    for (const action of ["dismissed", "acted", "shown"] as const) {
      const key = action === "shown" ? "onboarding:interests" : `next-event:twice-${action}:${suffix}`;
      await Promise.all([
        cards.recordEngagementCardAction(viewer.id, key, action),
        cards.recordEngagementCardAction(viewer.id, key, action),
      ]);
      assert.equal(await db.engagementCardState.count({ where: { userId: viewer.id, cardKey: key } }), 1, `${action}: one row`);
    }
  });

  it("[AC:1c958414:ac_9] error case: a Need help post naming a category that doesn't exist is refused and creates no thread", async () => {
    const author = await member("bad-category");
    const title = `Bad category ${suffix}`;
    await assert.rejects(
      forums.createForumThread(needHelpForumId, author.id, {
        title,
        body: "Help?",
        deidentificationConfirmed: false,
        visibility: "community",
        invitedUserIds: [],
        categoryIds: [`no-such-category-${suffix}`],
      }),
    );
    assert.equal(await db.forumThread.count({ where: { title } }), 0);
  });

  it("[INV:content-visibility-everywhere] [AC:1c958414:ac_10] error case: a removed Need help thread leaves Help wanted, the feed and everyone's help cards", async () => {
    const author = await member("removed-author", {}, { careerStage: "student", interestAreas: ["fishing"] });
    const helper = await member("removed-helper", {}, { careerStage: "student", interestAreas: ["fishing"] });
    const thread = await needHelpThread(author.id, `Removed request ${suffix}`);
    const inFeed = async (helpOnly: boolean) =>
      (await feed.getFeedPage({ cursor: null, ...(helpOnly ? { types: ["forum_thread" as const], helpOnly: true } : {}), viewerId: helper.id, pageSize: 50 })).items.some(
        (item) => item.id === thread.id,
      );
    assert.ok(await inFeed(true));
    assert.ok(await inFeed(false));
    assert.ok((await keysFor(helper)).includes(`help-thread:${thread.id}`));

    await db.forumThread.update({ where: { id: thread.id }, data: { removed: true } });
    assert.ok(!(await inFeed(true)));
    assert.ok(!(await inFeed(false)));
    assert.ok(!(await keysFor(helper)).includes(`help-thread:${thread.id}`));
  });

  it("[INV:directory-opt-out-respected] [AC:8c6ee936:ac_6] error case: with nobody listed to name there's no People to meet card, never an empty one", async () => {
    const viewer = await member("ptm-nobody", {}, { ...completeProfile, careerStage: "student", interestAreas: ["philosophy"] });
    // Same filters as the card: listed, active-tier, not suspended, open to mentoring, sharing the interest.
    const candidates = await db.profile.count({
      where: {
        userId: { not: viewer.id },
        listInDirectory: true,
        user: { tier: { in: ["active", "associate", "student"] }, suspended: false },
        openTo: { has: "mentoring" },
        interestAreas: { has: "philosophy" },
      },
    });
    const people = (await cards.getYourNasiha(viewer, null)).listCards.find((card) => card.key.startsWith("people:"));
    if (candidates === 0) {
      assert.equal(people, undefined);
    } else {
      assert.ok(people && people.lines.join("").trim().length > 0, "a People to meet card must name someone");
    }
    // Someone who isn't open to mentoring doesn't count either.
    await member("ptm-nobody-peer", {}, { interestAreas: ["philosophy"], openTo: [] });
    const again = (await cards.getYourNasiha(viewer, null)).listCards.find((card) => card.key.startsWith("people:"));
    assert.equal(again === undefined, candidates === 0);
  });

  it("[INV:directory-opt-out-respected] [AC:8c6ee936:ac_7] error case: a member who leaves the Directory or is suspended is no longer named on the next load", async () => {
    const viewer = await member("ptm-later", {}, { ...completeProfile, careerStage: "student", interestAreas: ["photography"] });
    const leaver = await member("ptm-leaver", {}, { interestAreas: ["photography"], openTo: ["mentoring"] });
    const suspended = await member("ptm-suspended", {}, { interestAreas: ["photography"], openTo: ["mentoring"] });
    const named = async () => (await cards.getYourNasiha(viewer, null)).listCards.find((card) => card.key.startsWith("people:"))?.lines.join(" ") ?? "";
    let line = await named();
    assert.ok(line.includes(leaver.name!) && line.includes(suspended.name!), line);

    await db.profile.update({ where: { userId: leaver.id }, data: { listInDirectory: false } });
    await db.user.update({ where: { id: suspended.id }, data: { suspended: true } });
    line = await named();
    assert.ok(!line.includes(leaver.name!), line);
    assert.ok(!line.includes(suspended.name!), line);
  });
});
