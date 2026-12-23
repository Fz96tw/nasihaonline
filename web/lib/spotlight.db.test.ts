// DB-backed acceptance tests for the Spotlight deck and help requests
// (PRD §4.13, §4.19): which cards a member gets and what they show, what they
// never show, seen/acted/opt-out state, the deck's pacing, and help requests
// in the feed. Each test title carries the Planwright criterion it
// proves. Runs only against a scratch/test database, like the other
// .db.test.ts files:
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

describe("Spotlight and help request acceptance (DB-backed)", { skip }, () => {
  let db: typeof import("@/lib/db").db;
  let sp: typeof import("@/lib/spotlight-server");
  let forums: typeof import("@/lib/forums-server");
  let feed: typeof import("@/lib/feed-server");
  let members: typeof import("@/lib/members-server");
  let intro: typeof import("@/lib/spotlight-intro-server");
  type Member = Parameters<typeof import("@/lib/spotlight-server").getSpotlightNudge>[0];
  type Card = import("@/lib/spotlight").SpotlightCard;

  const suffix = `${Date.now()}`;
  const threadIds: string[] = [];
  const createdCommunityIds: string[] = [];
  const createdCategoryIds: string[] = [];
  let fishingCategoryId: string;
  let gatedCategoryId: string;
  let otherForumId: string;
  let gatedForumId: string;
  let skillId: string;
  let otherSkillId: string;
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

  async function member(
    key: string,
    data: Record<string, unknown> = {},
    profile: Record<string, unknown> = {},
    opts: { skill?: boolean } = {},
  ): Promise<Member> {
    const user = await db.user.create({
      data: {
        clerkUserId: `test_spot_${key}_${suffix}`,
        email: `spot-${key}-${suffix}@example.test`,
        name: `SPOT ${key} ${suffix}`,
        role: "member",
        tier: "active",
        // Signed in when their account was made, unless a test says otherwise (New members counts from first sign-in).
        welcomeAnnouncementSentAt: (data.createdAt as Date | undefined) ?? new Date(),
        ...data,
        profile: {
          create: {
            listInDirectory: true,
            followsAllCommunities: true,
            ...profile,
            ...(opts.skill ? { skills: { create: { skillId } } } : {}),
          },
        },
      },
    });
    return user as Member;
  }

  const fresh = async (user: Member) => (await db.user.findUniqueOrThrow({ where: { id: user.id } })) as Member;
  const candidates = async (user: Member) => (await sp.getSpotlightCandidates(await fresh(user))).candidates;
  const keysFor = async (user: Member) => (await candidates(user)).map((card) => card.key);
  const cardOf = async (user: Member, kind: Card["kind"]) => (await candidates(user)).find((card) => card.kind === kind);
  const itemIds = (card: Card | undefined) => card?.items.map((item) => item.id) ?? [];
  // The All feed's onboarding/launch card (1.14), as any device would load it.
  const nudgeFor = async (user: Member) => (await sp.getSpotlightNudge(await fresh(user))).card?.key ?? null;

  async function reviewCall(submitterId: string, overrides: Record<string, unknown> = {}) {
    return db.reviewItem.create({
      data: {
        title: `Review call ${suffix} ${Math.random()}`,
        description: "Please review",
        contentType: "article",
        level: "all_levels",
        submitterId,
        seekingReviewers: true,
        categories: { create: { categoryId: fishingCategoryId } },
        ...overrides,
      },
    });
  }

  async function thread(forumId: string, authorId: string, title: string, extra: Record<string, unknown> = {}) {
    const created = await forums.createForumThread(forumId, authorId, {
      title,
      body: "Any advice?",
      deidentificationConfirmed: false,
      visibility: "community",
      invitedUserIds: [],
      categoryIds: [fishingCategoryId],
      ...extra,
    });
    threadIds.push(created.id);
    return created;
  }
  // A help request ("I'm asking for help" ticked) in a forum open to every member, like General.
  const helpThread = (authorId: string, title: string) => thread(otherForumId, authorId, title, { isHelpRequest: true });

  /** Removes every member this file creates (and their rows), including ones an interrupted earlier run left behind. */
  async function sweepTestMembers() {
    const ids = (await db.user.findMany({ where: { clerkUserId: { startsWith: "test_spot_" } }, select: { id: true } })).map((u) => u.id);
    if (ids.length === 0) return;
    await db.reviewItem.deleteMany({ where: { submitterId: { in: ids } } });
    await db.notification.deleteMany({ where: { recipientId: { in: ids } } });
    await db.inboxMessage.deleteMany({ where: { OR: [{ senderId: { in: ids } }, { recipientId: { in: ids } }] } });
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
    sp = await import("@/lib/spotlight-server");
    intro = await import("@/lib/spotlight-intro-server");
    forums = await import("@/lib/forums-server");
    feed = await import("@/lib/feed-server");
    members = await import("@/lib/members-server");
    await sweepTestMembers();

    // Category names match INTEREST_AREA_LABELS ("Fishing" for fishing), which is what matching relies on.
    const community = await db.community.create({ data: { name: `SPOT community ${suffix}`, slug: `spot-community-${suffix}` } });
    createdCommunityIds.push(community.id);
    const existing = await db.knowledgeCategory.findUnique({ where: { name: "Fishing" } });
    if (existing) {
      fishingCategoryId = existing.id;
    } else {
      fishingCategoryId = (await db.knowledgeCategory.create({ data: { name: "Fishing", slug: `spot-fishing-${suffix}`, communityId: community.id } })).id;
      createdCategoryIds.push(fishingCategoryId);
    }
    // A community-gated forum, in a community nobody in this file follows by choice.
    const gatedCommunity = await db.community.create({ data: { name: `SPOT gated ${suffix}`, slug: `spot-gated-${suffix}` } });
    createdCommunityIds.push(gatedCommunity.id);
    gatedCategoryId = (
      await db.knowledgeCategory.create({ data: { name: `SPOT Gated ${suffix}`, slug: `spot-gated-cat-${suffix}`, communityId: gatedCommunity.id } })
    ).id;
    createdCategoryIds.push(gatedCategoryId);
    gatedForumId = (
      await db.forum.create({
        data: { name: `SPOT Gated forum ${suffix}`, slug: `spot-gated-forum-${suffix}`, description: "test", categoryId: gatedCategoryId },
      })
    ).id;

    skillId = (await db.skill.create({ data: { name: `SPOT Skill ${suffix}`, slug: `spot-skill-${suffix}` } })).id;
    otherSkillId = (await db.skill.create({ data: { name: `SPOT Other skill ${suffix}`, slug: `spot-other-skill-${suffix}` } })).id;

    otherForumId = (
      await db.forum.create({ data: { name: `SPOT General ${suffix}`, slug: `spot-general-${suffix}`, description: "test" } })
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
    await db.forumThread.deleteMany({ where: { forumId: { in: [otherForumId, gatedForumId] } } });
    await db.forum.deleteMany({ where: { id: { in: [otherForumId, gatedForumId] } } });
    await sweepTestMembers();
    await db.skill.deleteMany({ where: { id: { in: [skillId, otherSkillId] } } });
    await db.knowledgeCategory.deleteMany({ where: { id: { in: createdCategoryIds } } });
    await db.community.deleteMany({ where: { id: { in: createdCommunityIds } } });
  });

  // --- 1.13 Spotlight tab -----------------------------------------------------

  it("[INV:content-visibility-everywhere] [AC:7689bd37:ac_7] the tab's rails skip removed, invite-only and community-gated threads and the viewer's own, like the deck", async () => {
    const author = await member("rail-author", {}, { careerStage: "student" });
    const viewer = await member("rail-viewer", {}, {
      careerStage: "student",
      interestAreas: ["fishing"],
      followsAllCommunities: false,
      communities: { create: { communityId: createdCommunityIds[0] } },
    });
    const visible = await thread(otherForumId, author.id, `Rail visible ${suffix}`);
    const removed = await thread(otherForumId, author.id, `Rail removed ${suffix}`);
    await db.forumThread.update({ where: { id: removed.id }, data: { removed: true } });
    const invited = await thread(otherForumId, author.id, `Rail invite-only ${suffix}`, { visibility: "invited", invitedUserIds: [viewer.id] });
    const gated = await thread(gatedForumId, author.id, `Rail gated ${suffix}`);
    const own = await thread(otherForumId, viewer.id, `Rail own ${suffix}`);
    const help = await helpThread(author.id, `Rail help ${suffix}`);
    const ownHelp = await helpThread(viewer.id, `Rail own help ${suffix}`);

    const { rails } = await sp.getSpotlightRails(await fresh(viewer));
    const ids = rails.flatMap((rail) => rail.items.map((item) => item.id));
    assert.ok(ids.includes(visible.id), "the open question shows");
    assert.ok(ids.includes(help.id), "the help request shows");
    for (const hidden of [removed, invited, gated, own, ownHelp]) assert.ok(!ids.includes(hidden.id), `thread ${hidden.id} must not show`);
    // Only discovery rails, never onboarding or launch cards.
    assert.ok(rails.every((rail) => ["help", "unanswered", "people", "mentors", "new-members"].includes(rail.kind)));
  });

  it("[AC:7689bd37:ac_2] rails hold more than a card, in rail order, and loading them records nothing", async () => {
    const author = await member("rail-many-author", {}, { careerStage: "student" });
    const viewer = await member("rail-many-viewer", {}, { careerStage: "student", interestAreas: ["fishing"] });
    const asked: { id: string }[] = [];
    for (let i = 0; i < 5; i++) asked.push(await helpThread(author.id, `Rail many ${i} ${suffix}`));
    await thread(otherForumId, author.id, `Rail many question ${suffix}`);

    const before = await fresh(viewer);
    const { rails } = await sp.getSpotlightRails(before);
    const kinds = rails.map((rail) => rail.kind);
    assert.deepEqual(kinds, ["help", "unanswered", "people", "mentors", "new-members"].filter((kind) => kinds.includes(kind as Card["kind"])));
    const helpRail = rails.find((rail) => rail.kind === "help");
    for (const request of asked) assert.ok(itemIds(helpRail).includes(request.id), "all five requests are on the rail, past a card's 3");
    assert.equal(helpRail?.items.find((item) => item.id === asked[0].id)?.actionLabel, "Offer help");
    assert.equal((await cardOf(viewer, "help"))?.items.length, 3, "a card still holds 3");

    assert.equal(await db.engagementCardState.count({ where: { userId: viewer.id } }), 0);
    assert.equal(await db.spotlightSeenItem.count({ where: { userId: viewer.id } }), 0);
  });

  // --- 1.15 New in Spotlight ---------------------------------------------------

  it("[INV:content-visibility-everywhere] [AC:45603826:ac_3] the new counts come from the member's own rails, so hidden threads never count", async () => {
    const { railItemRefs } = await import("@/lib/spotlight");
    const author = await member("new-author", {}, { careerStage: "student" });
    const viewer = await member("new-viewer", {}, {
      careerStage: "student",
      interestAreas: ["fishing"],
      followsAllCommunities: false,
      communities: { create: { communityId: createdCommunityIds[0] } },
    });
    const help = await helpThread(author.id, `New help ${suffix}`);
    const question = await thread(otherForumId, author.id, `New question ${suffix}`);
    const gated = await thread(gatedForumId, author.id, `New gated ${suffix}`);
    const invited = await thread(otherForumId, author.id, `New invite-only ${suffix}`, { visibility: "invited", invitedUserIds: [viewer.id] });

    const current = await fresh(viewer);
    const { rails } = await sp.getSpotlightRails(current);
    const counts = await sp.getSpotlightNewCounts(current);
    const refs = railItemRefs(rails);
    // Nothing seen yet: every rail item is new, and nothing else is.
    assert.equal(counts.total, refs.length);
    for (const kind of ["help", "unanswered", "people", "mentors", "new-members"] as const) {
      assert.equal(counts[kind], refs.filter((ref) => ref.kind === kind).length, `${kind} count`);
    }
    const ids = refs.map((ref) => ref.id);
    assert.ok(ids.includes(help.id) && ids.includes(question.id));
    assert.ok(!ids.includes(gated.id) && !ids.includes(invited.id), "threads the viewer can't open are never counted");
    assert.ok(counts.help >= 1 && counts.unanswered >= 1);
  });

  it("[AC:45603826:ac_2] [AC:45603826:ac_1] a visit clears the count for every device, only for that member, until something new arrives", async () => {
    const { railItemRefs } = await import("@/lib/spotlight");
    const author = await member("visit-author", {}, { careerStage: "student" });
    const viewer = await member("visit-viewer", {}, { careerStage: "student", interestAreas: ["fishing"] });
    const bystander = await member("visit-bystander", {}, { careerStage: "student", interestAreas: ["fishing"] });
    await helpThread(author.id, `Visit help ${suffix}`);

    const before = await fresh(viewer);
    assert.ok((await sp.getSpotlightNewCounts(before)).total > 0, "the dot shows before the first visit");
    const { rails } = await sp.getSpotlightRails(before);
    // An old row nobody has seen in 90+ days is pruned on the next visit.
    await db.spotlightSeenItem.create({ data: { userId: viewer.id, kind: "help", itemId: "stale-item", seenAt: new Date(Date.now() - 100 * DAY) } });
    await sp.recordSpotlightVisit(viewer.id, railItemRefs(rails));
    // Recording again (a second tab) is harmless.
    await sp.recordSpotlightVisit(viewer.id, railItemRefs(rails));

    // A fresh read, as any other device would make, sees nothing new.
    assert.equal((await sp.getSpotlightNewCounts(await fresh(viewer))).total, 0, "the dot is gone everywhere");
    assert.equal(await db.spotlightSeenItem.count({ where: { userId: viewer.id, itemId: "stale-item" } }), 0);
    assert.ok((await sp.getSpotlightNewCounts(await fresh(bystander))).total > 0, "another member's dot is untouched");
    assert.equal(await db.spotlightSeenItem.count({ where: { userId: bystander.id } }), 0);
    // Recording a visit never touches card state (onboarding showings, outcomes).
    assert.equal(await db.engagementCardState.count({ where: { userId: viewer.id } }), 0);

    // Something new lights it again, counted on its own.
    const later = await helpThread(author.id, `Visit help later ${suffix}`);
    const counts = await sp.getSpotlightNewCounts(await fresh(viewer));
    assert.equal(counts.help, 1);
    assert.equal(counts.total, 1);
    assert.deepEqual(
      (await import("@/lib/spotlight")).spotlightNewItems((await sp.getSpotlightRails(await fresh(viewer))).rails, new Set(
        (await db.spotlightSeenItem.findMany({ where: { userId: viewer.id } })).map((row) => `${row.kind}:${row.itemId}`),
      )).map((ref) => ref.id),
      [later.id],
    );
  });

  // --- 1.16 / 1.20 Spotlight summary row ------------------------------------------

  it("[INV:content-visibility-everywhere] [AC:3c6da9e8:ac_12] the summary's help slide is a real help request and who asked, never one the viewer can't open", async () => {
    const author = await member("sum-author", {}, { careerStage: "student" });
    const viewer = await member("sum-viewer", {}, {
      careerStage: "student",
      interestAreas: ["fishing"],
      followsAllCommunities: false,
      communities: { create: { communityId: createdCommunityIds[0] } },
    });
    // A gated question, created last so it would lead if visibility were ignored.
    const asked = await helpThread(author.id, `Summary help ${suffix}`);
    const gated = await thread(gatedForumId, author.id, `Summary gated ${suffix}`);

    const summary = await sp.getSpotlightSummary(await fresh(viewer));
    assert.ok(summary.counts.help >= 1);
    // New categories lead, so the help slide (new) comes before any category with nothing new.
    const help = summary.slides.find((slide) => slide.kind === "help");
    assert.ok(help);
    assert.equal(help.isNew, true);
    // Other help requests in the scratch DB may be newer; the slide is always one of the rail's own items.
    const { rails } = await sp.getSpotlightRails(await fresh(viewer));
    const helpRail = rails.find((rail) => rail.kind === "help");
    const helpHrefs = helpRail?.items.map((item) => item.href) ?? [];
    assert.ok(helpRail?.items.some((item) => item.id === asked.id));
    assert.ok(helpHrefs.includes(help.href));
    assert.equal(help.eyebrow, helpRail?.eyebrow);
    assert.ok(summary.slides.every((slide) => !slide.href.includes(gated.id)));
    const ownRow = helpRail?.items.find((item) => item.id === asked.id);
    assert.equal(ownRow?.author?.name, `SPOT sum-author ${suffix}`);
    // One slide per rail, never more.
    assert.equal(summary.slides.length, rails.length);
    assert.ok(summary.key.startsWith(`spotlight-summary:${summary.counts.help}-${summary.counts.unanswered}-${summary.counts.people}-${summary.counts["new-members"]}-`));
    assert.equal(summary.dismissed, false);
  });

  it("[INV:engagement-state-own-row] [AC:c2a563ab:ac_5] [AC:3c6da9e8:ac_14] a dismissal holds on every device for 3 days or until something new arrives, and only for that member", async () => {
    const author = await member("dismiss-author", {}, { careerStage: "student" });
    const viewer = await member("dismiss-viewer", {}, { careerStage: "student", interestAreas: ["fishing"] });
    const bystander = await member("dismiss-bystander", {}, { careerStage: "student", interestAreas: ["fishing"] });
    await helpThread(author.id, `Dismiss help ${suffix}`);

    const first = await sp.getSpotlightSummary(await fresh(viewer));
    assert.ok(first.counts.total > 0);
    await sp.recordEngagementCardAction(viewer.id, first.key, "opted_out");
    // A fresh read, as another device would make.
    assert.equal((await sp.getSpotlightSummary(await fresh(viewer))).dismissed, true);
    assert.equal((await sp.getSpotlightSummary(await fresh(bystander))).dismissed, false, "another member's row is untouched");

    // Opening the pane afterwards (nothing new any more) doesn't bring it back.
    const { railItemRefs } = await import("@/lib/spotlight");
    await sp.recordSpotlightVisit(viewer.id, railItemRefs((await sp.getSpotlightRails(await fresh(viewer))).rails));
    const quiet = await sp.getSpotlightSummary(await fresh(viewer));
    assert.equal(quiet.counts.total, 0);
    assert.equal(quiet.dismissed, true);

    // Three days on, it's back even with nothing new.
    await db.engagementCardState.updateMany({
      where: { userId: viewer.id, cardKey: first.key },
      data: { updatedAt: new Date(Date.now() - 4 * 24 * 60 * 60 * 1000) },
    });
    assert.equal((await sp.getSpotlightSummary(await fresh(viewer))).dismissed, false);

    // Dismissed again, then something new changes the key (even when a full rail keeps its count): back at once.
    const again = await sp.getSpotlightSummary(await fresh(viewer));
    await sp.recordEngagementCardAction(viewer.id, again.key, "opted_out");
    assert.equal((await sp.getSpotlightSummary(await fresh(viewer))).dismissed, true);
    await helpThread(author.id, `Dismiss help later ${suffix}`);
    const later = await sp.getSpotlightSummary(await fresh(viewer));
    assert.notEqual(later.key, again.key);
    assert.equal(later.dismissed, false);
  });

  it("[AC:3c6da9e8:ac_1] with nothing new, the row still shows Spotlight's existing items", async () => {
    const { railItemRefs, showSpotlightSummary } = await import("@/lib/spotlight");
    const author = await member("quiet-author", {}, { careerStage: "student" });
    const viewer = await member("quiet-viewer", {}, { careerStage: "student", interestAreas: ["fishing"] });
    const asked = await helpThread(author.id, `Quiet help ${suffix}`);
    const { rails } = await sp.getSpotlightRails(await fresh(viewer));
    await sp.recordSpotlightVisit(viewer.id, railItemRefs(rails));
    const summary = await sp.getSpotlightSummary(await fresh(viewer));
    assert.equal(summary.counts.total, 0);
    assert.ok(summary.slides.length > 0);
    assert.ok(summary.slides.every((slide) => !slide.isNew));
    assert.ok(summary.totals.help >= 1);
    assert.ok(rails.find((rail) => rail.kind === "help")?.items.some((item) => item.id === asked.id));
    assert.equal(summary.empty, false);
    assert.equal(showSpotlightSummary(summary), true);
  });

  // --- 1.10 Spotlight ---------------------------------------------------------

  it("[AC:6a458de9:ac_1] nothing the bell already notifies becomes a card: meeting requests, review volunteers, events", async () => {
    const other = await member("bell-other", {}, { careerStage: "student" });
    const viewer = await member("bell-viewer", {}, { ...completeProfile, careerStage: "student", interestAreas: ["fishing"] });
    await db.meetingRequest.create({
      data: {
        senderId: other.id,
        recipientId: viewer.id,
        topic: "Casting",
        proposedTimes: [new Date(Date.now() + 2 * DAY)],
        messages: { create: { senderId: other.id, action: "created", body: "hi" } },
      },
    });
    const own = await reviewCall(viewer.id);
    await db.reviewVolunteerOffer.create({ data: { reviewItemId: own.id, userId: other.id } });

    const kinds = new Set(["onboarding", "launch", "help", "unanswered", "people", "mentors", "new-members"]);
    for (const card of await candidates(viewer)) {
      assert.ok(kinds.has(card.kind), card.key);
      assert.doesNotMatch(card.key, /^(meeting-request|review-offers|pending-confirmations|next-event):/);
    }
  });

  it("[AC:abe24c0c:ac_2] the All feed gets one card at most: the first due onboarding card, never a discovery card", async () => {
    const asker = await member("nudge-asker", {}, { careerStage: "student" });
    // No interest areas (so the add-your-interests card is due); "Fishing" expertise still matches discovery.
    const withNudge = await member("nudge-due", {}, { careerStage: "student", expertiseAreas: ["Fishing"] }, { skill: true });
    const noNudge = await member("nudge-none", {}, { careerStage: "student", interestAreas: ["fishing"] }, { skill: true });
    await helpThread(asker.id, `Nudge help ${suffix}`);

    assert.equal(await nudgeFor(withNudge), "onboarding:interests");
    // Discovery cards exist for this member, but they're never the inline card.
    assert.ok((await candidates(noNudge)).some((card) => card.kind === "help"));
    assert.equal(await nudgeFor(noNudge), null);
    // Loading it records nothing: a showing is only counted when the member dismisses or acts.
    assert.equal(await db.engagementCardState.count({ where: { userId: withNudge.id } }), 0);
  });

  it("[INV:engagement-state-own-row] [AC:abe24c0c:ac_3] × (a showing) puts the card off until its next scheduled showing, on every device and only for that member", async () => {
    const viewer = await member("nudge-later", {}, { careerStage: "student" });
    const other = await member("nudge-later-other", {}, { careerStage: "student" });
    assert.equal(await nudgeFor(viewer), "onboarding:interests");
    await sp.recordEngagementCardAction(viewer.id, "onboarding:interests", "shown");
    // Fresh loads, as any other device would make: gone until 14 days have passed.
    assert.equal(await nudgeFor(viewer), null);
    assert.equal(await nudgeFor(other), "onboarding:interests", "another member's card is untouched");
    await db.engagementCardState.update({
      where: { userId_cardKey: { userId: viewer.id, cardKey: "onboarding:interests" } },
      data: { lastShownAt: new Date(Date.now() - 14 * DAY) },
    });
    assert.equal(await nudgeFor(viewer), "onboarding:interests", "back on its next showing");
    // Tapping its button without finishing counts as a showing too; the second is the last.
    await sp.recordEngagementCardAction(viewer.id, "onboarding:interests", "shown");
    await sp.recordEngagementCardAction(viewer.id, "onboarding:interests", "acted");
    await db.engagementCardState.update({
      where: { userId_cardKey: { userId: viewer.id, cardKey: "onboarding:interests" } },
      data: { lastShownAt: new Date(Date.now() - 90 * DAY) },
    });
    assert.equal(await nudgeFor(viewer), null, "two showings, then never again");
  });

  it("[INV:content-visibility-everywhere] [INV:no-prompts-about-own-content] [AC:6a458de9:ac_8] question cards skip own, removed, invite-only and community-gated threads", async () => {
    const author = await member("vis-author", {}, { careerStage: "student" });
    // Follows one other community only (a profile following none is healed to "all").
    const viewer = await member("vis-viewer", {}, {
      careerStage: "student",
      interestAreas: ["fishing"],
      followsAllCommunities: false,
      communities: { create: { communityId: createdCommunityIds[0] } },
    });
    const open = await thread(otherForumId, author.id, `Visible question ${suffix}`);
    const removed = await thread(otherForumId, author.id, `Removed question ${suffix}`);
    await db.forumThread.update({ where: { id: removed.id }, data: { removed: true } });
    const invited = await thread(otherForumId, author.id, `Invite-only question ${suffix}`, {
      visibility: "invited",
      invitedUserIds: [viewer.id],
    });
    const gated = await thread(gatedForumId, author.id, `Gated question ${suffix}`);
    const own = await thread(otherForumId, viewer.id, `Own question ${suffix}`);
    // A thread someone else already answered isn't "unanswered".
    const answered = await thread(otherForumId, author.id, `Answered question ${suffix}`);
    await forums.createForumPost(answered.id, viewer.id, { body: "Try a fly", parentId: null, deidentificationConfirmed: false });
    const fresher = await thread(otherForumId, author.id, `Newest visible ${suffix}`);

    const card = await cardOf(viewer, "unanswered");
    const ids = itemIds(card);
    assert.ok(ids.includes(fresher.id) || ids.includes(open.id), ids.join(", "));
    for (const hidden of [removed, invited, gated, own, answered]) assert.ok(!ids.includes(hidden.id), `thread ${hidden.id} must not show`);
  });

  it("[INV:directory-opt-out-respected] [AC:6a458de9:ac_8] people cards never name unlisted, suspended, Friend-tier members or the member themself", async () => {
    const viewer = await member("ppl-viewer", {}, { ...completeProfile, careerStage: "student", interestAreas: ["camping_hiking"] }, { skill: true });
    const old = { createdAt: new Date(Date.now() - 60 * DAY) };
    const listed = await member("ppl-listed", old, { interestAreas: ["camping_hiking"], openTo: ["collaboration"] }, { skill: true });
    const unlisted = await member("ppl-unlisted", old, { interestAreas: ["camping_hiking"], listInDirectory: false }, { skill: true });
    const suspended = await member("ppl-suspended", { ...old, suspended: true }, { interestAreas: ["camping_hiking"] }, { skill: true });
    const friend = await member("ppl-friend", { ...old, tier: "friend" }, { interestAreas: ["camping_hiking"] }, { skill: true });

    const people = await cardOf(viewer, "people");
    const ids = itemIds(people);
    assert.ok(ids.includes(listed.id), ids.join(", "));
    for (const hidden of [unlisted, suspended, friend, viewer]) assert.ok(!ids.includes(hidden.id), `${hidden.name} must not be named`);
    const item = people!.items.find((entry) => entry.id === listed.id);
    assert.equal(item?.href, `/members/${listed.id}`);
    assert.match(item?.subtitle ?? "", /Shares /);
    assert.match(people!.key, /^people:\d{4}-W\d{2}$/);
  });

  it("[AC:1c41e509:ac_3] people cards carry each member's avatar, location and the interests and expertise they share", async () => {
    const viewer = await member("p12-viewer", {}, { ...completeProfile, careerStage: "expert", interestAreas: ["camping_hiking", "photography"] }, { skill: true });
    const old = { createdAt: new Date(Date.now() - 60 * DAY) };
    const match = await member("p12-match", old, { interestAreas: ["camping_hiking", "photography"], city: "Halifax", countryRegion: "Canada", openTo: ["just_chatting", "collaboration", "being_mentored"] }, { skill: true });
    const people = await cardOf(viewer, "people");
    const entry = people?.people?.find((p) => p.id === match.id);
    assert.ok(entry, "the member is on the people card");
    // Every "open to" choice, in profile wording; the expert viewer's match (being mentored) first.
    assert.deepEqual(entry.openTo, [
      { label: "Being mentored", match: true },
      { label: "Collaboration", match: false },
      { label: "Just chatting", match: false },
    ]);
    assert.equal(entry!.location, "Halifax, Canada");
    assert.deepEqual(entry!.sharedInterests, ["Camping & Hiking", "Photography"]);
    assert.equal(entry!.sharedExpertise.length, 1, "the shared tagged skill");
    assert.ok("avatarUrl" in entry!, "each member carries an avatar (or null for initials)");
  });

  it("Mentors available lists every listed member open to mentoring, shared or not, and Start a conversation leaves them out", async () => {
    const viewer = await member("m-viewer", {}, { ...completeProfile, careerStage: "student", interestAreas: ["camping_hiking"] }, { skill: true });
    const old = { createdAt: new Date(Date.now() - 60 * DAY) };
    const sharing = await member("m-sharing", old, { interestAreas: ["camping_hiking"], openTo: ["mentoring"] }, { skill: true });
    const elsewhere = await member("m-elsewhere", old, { interestAreas: ["photography"], openTo: ["mentoring", "collaboration"] });
    const notMentor = await member("m-not", old, { interestAreas: ["camping_hiking"], openTo: ["collaboration"] }, { skill: true });
    const unlisted = await member("m-unlisted", old, { interestAreas: ["camping_hiking"], openTo: ["mentoring"], listInDirectory: false });
    const suspended = await member("m-suspended", { ...old, suspended: true }, { openTo: ["mentoring"] });
    const friend = await member("m-friend", { ...old, tier: "friend" }, { openTo: ["mentoring"] });

    const { rails } = await sp.getSpotlightRails(await fresh(viewer));
    const mentors = rails.find((rail) => rail.kind === "mentors");
    const mentorIds = mentors?.people?.map((p) => p.id) ?? [];
    assert.ok(mentorIds.includes(sharing.id) && mentorIds.includes(elsewhere.id), "mentors whether or not they share anything");
    for (const hidden of [notMentor, unlisted, suspended, friend, viewer]) assert.ok(!mentorIds.includes(hidden.id), `${hidden.name} isn't listed`);
    assert.ok(mentorIds.indexOf(sharing.id) < mentorIds.indexOf(elsewhere.id), "most in common first");
    assert.equal(mentors?.eyebrow, "Mentors available");
    assert.match(mentors!.key, /^mentors:\d{4}-W\d{2}$/);
    assert.equal(mentors?.seeAll?.href, "/members?openTo=mentoring");
    const shown = mentors?.people?.find((p) => p.id === elsewhere.id);
    assert.deepEqual(shown?.openTo[0], { label: "Mentoring others", match: true }, "their mentoring pill first and highlighted");
    assert.deepEqual(shown?.otherInterests, ["Photography"], "and their other interests, to pick a mentor by");

    const people = rails.find((rail) => rail.kind === "people");
    const peopleIds = people?.people?.map((p) => p.id) ?? [];
    assert.ok(peopleIds.includes(notMentor.id));
    assert.ok(!peopleIds.includes(sharing.id), "a mentor who shares interests is listed once, under Mentors available");
    assert.deepEqual(rails.map((rail) => rail.kind).filter((kind) => kind === "people" || kind === "mentors"), ["people", "mentors"]);
  });

  it("Ask about mentoring sends the mentoring template, only to a member open to mentoring", async () => {
    const sender = await member("am-sender", {}, { interestAreas: ["camping_hiking"] });
    const mentor = await member("am-mentor", {}, { interestAreas: ["photography"], openTo: ["mentoring"] });
    const notMentor = await member("am-not", {}, { interestAreas: ["camping_hiking"], openTo: ["collaboration"] });
    const { threadId } = await intro.introduceMember(await fresh(sender), mentor.id, "mentoring");
    const sent = await db.inboxMessage.findUniqueOrThrow({ where: { id: threadId } });
    assert.equal(sent.subject, "Mentoring");
    assert.match(sent.body, /I saw you're open to mentoring\. Would you be up for a chat about it\?/);
    await assert.rejects(intro.introduceMember(await fresh(sender), notMentor.id, "mentoring"), (error: { status?: number }) => error.status === 404);
  });

  it("[AC:1c41e509:ac_4] Send a hello sends the template Inbox message from the signed-in member, naming them and what they share", async () => {
    const sender = await member("i12-sender", {}, { interestAreas: ["camping_hiking"] });
    const recipient = await member("i12-recipient", {}, { interestAreas: ["camping_hiking"] });
    await intro.introduceMember(await fresh(sender), recipient.id);
    const message = await db.inboxMessage.findFirstOrThrow({ where: { senderId: sender.id, recipientId: recipient.id } });
    assert.equal(message.parentId, null);
    assert.equal(message.subject, "Hello from a fellow NASIHA member");
    assert.match(message.body, new RegExp(`^Hi SPOT, I'm SPOT i12-sender ${suffix} and we share an interest in `));
    assert.match(message.body, /Nice to see you in the community!$/);
    // The recipient gets the usual inbox notification.
    assert.ok(await db.notification.findFirst({ where: { recipientId: recipient.id, type: "inbox_message" } }));
  });

  it("[AC:1c41e509:ac_3] people and new-member carousels put the members with the most in common first", async () => {
    const viewer = await member("o12-viewer", {}, { ...completeProfile, careerStage: "student", interestAreas: ["arts_crafts", "culinary_arts", "architecture", "history"] });
    const old = { createdAt: new Date(Date.now() - 60 * DAY) };
    const one = await member("o12-one", old, { interestAreas: ["arts_crafts"] });
    const three = await member("o12-three", old, { interestAreas: ["arts_crafts", "culinary_arts", "architecture"] });
    const two = await member("o12-two", old, { interestAreas: ["culinary_arts", "history"] });
    const order = (card: Card | undefined, ids: string[]) => (card?.people ?? []).map((p) => p.id).filter((id) => ids.includes(id));
    assert.deepEqual(order(await cardOf(viewer, "people"), [one.id, two.id, three.id]), [three.id, two.id, one.id]);

    // New members: most in common first too, even when a member with less in common joined later.
    const newOne = await member("o12-new-one", { createdAt: new Date(Date.now() - 1 * DAY) }, { interestAreas: ["history"] });
    const newThree = await member("o12-new-three", { createdAt: new Date(Date.now() - 3 * DAY) }, { interestAreas: ["arts_crafts", "culinary_arts", "history"] });
    assert.deepEqual(order(await cardOf(viewer, "new-members"), [newOne.id, newThree.id]), [newThree.id, newOne.id]);
  });

  it("[AC:1c41e509:ac_5] never introduces the same pair twice; members already in an Inbox conversation stay on people cards, after the others, with a link to that conversation", async () => {
    const old = { createdAt: new Date(Date.now() - 60 * DAY) };
    const viewer = await member("t12-viewer", {}, { ...completeProfile, careerStage: "student", interestAreas: ["nature_wildlife"] }, { skill: true });
    const first = await member("t12-first", old, { interestAreas: ["nature_wildlife"] }, { skill: true });
    const other = await member("t12-other", old, { interestAreas: ["nature_wildlife"] }, { skill: true });
    const before = (await cardOf(viewer, "people"))?.people ?? [];
    assert.ok(before.some((p) => p.id === first.id) && before.some((p) => p.id === other.id), before.map((p) => p.id).join(", "));
    assert.ok(before.every((p) => !p.conversationHref), "nobody is in touch yet");

    await intro.introduceMember(await fresh(viewer), first.id);
    await assert.rejects(intro.introduceMember(await fresh(viewer), first.id), (error: { status?: number }) => error.status === 409);
    assert.equal(await db.inboxMessage.count({ where: { senderId: viewer.id, recipientId: first.id } }), 1);

    // A conversation the other member started counts too.
    const started = await db.inboxMessage.create({ data: { senderId: other.id, recipientId: viewer.id, subject: null, body: "hey", parentId: null } });
    const reply = await db.inboxMessage.create({ data: { senderId: viewer.id, recipientId: other.id, subject: null, body: "hi!", parentId: started.id } });
    const after = (await cardOf(viewer, "people"))?.people ?? [];
    const firstEntry = after.find((p) => p.id === first.id);
    const otherEntry = after.find((p) => p.id === other.id);
    const introThread = await db.inboxMessage.findFirstOrThrow({ where: { senderId: viewer.id, recipientId: first.id } });
    assert.equal(firstEntry?.conversationHref, `/inbox?item=${introThread.id}`);
    // A reply links to its thread's root, not the reply itself.
    assert.equal(otherEntry?.conversationHref, `/inbox?item=${started.id}`);
    assert.notEqual(reply.parentId, null);
    // Members not yet in touch come first; the ones already in touch after them.
    const firstInTouch = after.findIndex((p) => p.conversationHref);
    assert.ok(firstInTouch >= 0 && after.slice(firstInTouch).every((p) => p.conversationHref), after.map((p) => `${p.id}:${!!p.conversationHref}`).join(", "));
    await assert.rejects(intro.introduceMember(await fresh(viewer), other.id), (error: { status?: number }) => error.status === 409);
  });

  it("[INV:directory-opt-out-respected] [INV:web-no-existence-leak] [AC:1c41e509:ac_6] only introduces to a listed, Directory-tier, unsuspended member who shares something, never to yourself", async () => {
    const sender = await member("e12-sender", {}, { interestAreas: ["diy"] });
    const unlisted = await member("e12-unlisted", {}, { interestAreas: ["diy"], listInDirectory: false });
    const suspended = await member("e12-suspended", { suspended: true }, { interestAreas: ["diy"] });
    const friend = await member("e12-friend", { tier: "friend" }, { interestAreas: ["diy"] });
    // Nothing shared and not a new member (first signed in 60 days ago).
    const nothingShared = await member("e12-stranger", { welcomeAnnouncementSentAt: new Date(Date.now() - 60 * DAY) }, { interestAreas: ["philosophy"] });
    for (const target of [unlisted, suspended, friend, nothingShared, sender]) {
      await assert.rejects(
        intro.introduceMember(await fresh(sender), target.id),
        (error: { status?: number }) => error.status === 404,
        `${target.name} must be refused as not found`,
      );
    }
    await assert.rejects(intro.introduceMember(await fresh(sender), "no-such-member"), (error: { status?: number }) => error.status === 404);
    // A Friend-tier sender (no Directory) can't introduce anyone either.
    const friendSender = await member("e12-friend-sender", { tier: "friend" }, { interestAreas: ["diy"] });
    const listed = await member("e12-listed", {}, { interestAreas: ["diy"] });
    await assert.rejects(intro.introduceMember(await fresh(friendSender), listed.id), (error: { status?: number }) => error.status === 404);
    assert.equal(await db.inboxMessage.count({ where: { senderId: { in: [sender.id, friendSender.id] } } }), 0);
  });

  it("[INV:directory-opt-out-respected] welcomes a new member (Greet new members) who shares nothing, with a plain welcome", async () => {
    const sender = await member("e12-greeter", {}, { interestAreas: ["diy"] });
    const newcomer = await member("e12-newcomer", { welcomeAnnouncementSentAt: new Date(Date.now() - 2 * DAY) }, { interestAreas: ["philosophy"] });
    await intro.introduceMember(await fresh(sender), newcomer.id);
    const sent = await db.inboxMessage.findFirst({ where: { senderId: sender.id }, select: { body: true } });
    assert.match(sent?.body ?? "", /Welcome to NASIHA!/);
    assert.doesNotMatch(sent?.body ?? "", /similar interest areas/);
    // Still never to someone unlisted, even when new.
    const hidden = await member("e12-new-unlisted", {}, { interestAreas: ["philosophy"], listInDirectory: false });
    await assert.rejects(intro.introduceMember(await fresh(sender), hidden.id), (error: { status?: number }) => error.status === 404);
  });

  it("new members include those with nothing in common, showing their own interests after anything shared", async () => {
    const viewer = await member("nm-any-viewer", {}, { ...completeProfile, careerStage: "expert", interestAreas: ["law"] });
    const stranger = await member("nm-any-stranger", {}, { interestAreas: ["music", "philosophy"] });
    const card = await cardOf(viewer, "new-members");
    const shown = card?.people?.find((p) => p.id === stranger.id);
    assert.ok(shown, "a new member who shares nothing is still listed");
    assert.deepEqual(shown.sharedInterests, []);
    assert.deepEqual([...(shown.otherInterests ?? [])].sort(), ["Music", "Philosophy"]);
    // Start a conversation stays matches only.
    assert.ok(!itemIds(await cardOf(viewer, "people")).includes(stranger.id));
  });

  it("new members count from first sign-in, not account creation", async () => {
    const viewer = await member("fs-viewer", {}, { ...completeProfile, careerStage: "expert", interestAreas: ["nature_wildlife"] });
    // Account made two months ago, but only signed in for the first time yesterday: new.
    const lateStarter = await member(
      "fs-late",
      { createdAt: new Date(Date.now() - 60 * DAY), welcomeAnnouncementSentAt: new Date(Date.now() - 1 * DAY) },
      { interestAreas: ["nature_wildlife"] },
    );
    // Account made yesterday but never signed in: not yet new (they haven't arrived).
    const neverIn = await member("fs-never", { welcomeAnnouncementSentAt: null }, { interestAreas: ["nature_wildlife"] });
    // First signed in 20 days ago: still new (the window is 30 days, the Directory's New members window).
    const recent = await member("fs-recent", { createdAt: new Date(Date.now() - 20 * DAY) }, { interestAreas: ["nature_wildlife"] });
    // First signed in 45 days ago: not new any more.
    const settled = await member(
      "fs-settled",
      { createdAt: new Date(Date.now() - 45 * DAY) },
      { interestAreas: ["nature_wildlife"] },
    );
    const ids = itemIds(await cardOf(viewer, "new-members"));
    assert.ok(ids.includes(lateStarter.id));
    assert.ok(!ids.includes(neverIn.id));
    assert.ok(ids.includes(recent.id));
    assert.ok(!ids.includes(settled.id));
  });

  it("[INV:directory-opt-out-respected] [AC:6a458de9:ac_8] new-member cards name recent, listed members who share an interest, never unlisted ones", async () => {
    const viewer = await member("nm-viewer", {}, { ...completeProfile, careerStage: "expert", interestAreas: ["photography"] }, { skill: true });
    const hidden = await member("nm-hidden", {}, { interestAreas: ["photography"], listInDirectory: false }, { skill: true });
    const newbie = await member("nm-newbie", {}, { interestAreas: ["photography"] }, { skill: true });
    const card = await cardOf(viewer, "new-members");
    assert.equal(card?.key, `new-members:${newbie.id}`);
    assert.ok(itemIds(card).includes(newbie.id));
    assert.ok(!itemIds(card).includes(hidden.id));
    // The same person isn't on the people card too.
    assert.ok(!itemIds(await cardOf(viewer, "people")).includes(newbie.id));
  });

  it("[INV:directory-opt-out-respected] [AC:6a458de9:ac_8] no people cards while the profile banner shows, or for Friend-tier members", async () => {
    await member("ppl-banner-peer", { createdAt: new Date(Date.now() - 60 * DAY) }, { interestAreas: ["camping_hiking"] }, { skill: true });
    const banner = await member("ppl-banner", { requiresProfileOnboarding: true }, { careerStage: "student", interestAreas: ["camping_hiking"] }, { skill: true });
    const friend = await member("ppl-friendviewer", { tier: "friend" }, { ...completeProfile, interestAreas: ["camping_hiking"] }, { skill: true });
    for (const viewer of [banner, friend]) {
      const kinds = (await candidates(viewer)).map((card) => card.kind);
      assert.ok(!kinds.includes("people") && !kinds.includes("new-members"), kinds.join(", "));
    }
  });

  // --- Help requests (ported from Phase 1) --------------------------------------

  it("[INV:content-visibility-everywhere] [INV:no-prompts-about-own-content] [AC:a10d4d96:ac_5] help cards skip closed and invite-only review calls, the member's own, and ones they've volunteered for", async () => {
    const submitter = await member("rc5-submitter", {}, { careerStage: "student" });
    const viewer = await member("rc5-viewer", {}, { careerStage: "expert", interestAreas: ["fishing"] });
    const closed = await reviewCall(submitter.id, { status: "closed" });
    const inviteOnly = await reviewCall(submitter.id, { seekingReviewers: false });
    const own = await reviewCall(viewer.id);
    const volunteered = await reviewCall(submitter.id);
    await db.reviewVolunteerOffer.create({ data: { reviewItemId: volunteered.id, userId: viewer.id } });
    const open = await reviewCall(submitter.id);

    const ids = itemIds(await cardOf(viewer, "help"));
    assert.ok(ids.includes(open.id), ids.join(", "));
    for (const excluded of [closed, inviteOnly, own, volunteered]) assert.ok(!ids.includes(excluded.id), `${excluded.id} should be excluded`);
  });

  // --- 1.17 open review calls of any age --------------------------------------

  const railItems = async (user: Member, kind: Card["kind"]) =>
    (await sp.getSpotlightRails(await fresh(user))).rails.find((rail) => rail.kind === kind)?.items ?? [];
  const railIds = async (user: Member, kind: Card["kind"]) => (await railItems(user, kind)).map((item) => item.id);
  // The in-field group only (1.18): other tests' items fill the rest of the rail.
  const fieldIds = async (user: Member, kind: Card["kind"]) =>
    (await railItems(user, kind)).filter((item) => item.inField).map((item) => item.id);

  // Each window test gets a field of its own, so other tests' items never fill its rail.
  async function windowField(key: string) {
    const name = `SPOT Window ${key} ${suffix}`;
    const category = await db.knowledgeCategory.create({
      data: { name, slug: `spot-window-${key}-${suffix}`.toLowerCase(), communityId: createdCommunityIds[0] },
    });
    createdCategoryIds.push(category.id);
    return { name, categoryId: category.id };
  }
  const daysAgo = (days: number) => new Date(Date.now() - days * DAY);

  it("[AC:97d75ab4:ac_1] [AC:3757c5db:ac_1] a quiet help rail fills up to 10 with older open review calls and help requests; a busy one keeps to 60 days", async () => {
    const field = await windowField("help");
    const submitter = await member("win-help-submitter", {}, { careerStage: "student" });
    const viewer = await member("win-help-viewer", {}, { careerStage: "expert", expertiseAreas: [field.name] });
    const call = (days: number) =>
      reviewCall(submitter.id, { categories: { create: { categoryId: field.categoryId } }, lastActivityAt: daysAgo(days) });

    // Quiet: one recent help request; a 4-month-old review call and a 70-day-old help request still fill the rail.
    const recentHelp = await thread(otherForumId, submitter.id, `Win recent help ${suffix}`, { isHelpRequest: true, categoryIds: [field.categoryId] });
    const oldHelp = await thread(otherForumId, submitter.id, `Win old help ${suffix}`, { isHelpRequest: true, categoryIds: [field.categoryId] });
    await db.forumThread.update({ where: { id: oldHelp.id }, data: { createdAt: daysAgo(70), lastActivityAt: daysAgo(70) } });
    const oldCall = await call(120);
    assert.deepEqual(await fieldIds(viewer, "help"), [recentHelp.id, oldHelp.id, oldCall.id], "newest first, older ones fill in");

    // Busy: ten items inside 60 days (some older than 1.17's 14), so nothing older shows (the rail would hold 12).
    const recentCalls = [];
    for (let i = 0; i < 9; i++) recentCalls.push(await call(i * 6 + 1));
    const ids = await fieldIds(viewer, "help");
    assert.equal(ids.length, 10, ids.join(", "));
    assert.ok(ids.includes(recentHelp.id) && recentCalls.every((c) => ids.includes(c.id)));
    assert.ok(!ids.includes(oldHelp.id) && !ids.includes(oldCall.id), "older ones drop off once 60 days hold 10");
  });

  it("[AC:97d75ab4:ac_1] [AC:3757c5db:ac_1] a quiet unanswered rail fills up to 10 with older unanswered questions; a busy one keeps to 60 days", async () => {
    const field = await windowField("unanswered");
    const author = await member("win-q-author", {}, { careerStage: "student" });
    const viewer = await member("win-q-viewer", {}, { careerStage: "student", expertiseAreas: [field.name] });
    const question = async (title: string, days: number) => {
      const created = await thread(otherForumId, author.id, `${title} ${suffix}`, { categoryIds: [field.categoryId] });
      await db.forumThread.update({ where: { id: created.id }, data: { createdAt: daysAgo(days), lastActivityAt: daysAgo(days) } });
      return created;
    };

    const old = await question("Win old question", 70);
    const recent = await question("Win recent question", 1);
    assert.deepEqual(await fieldIds(viewer, "unanswered"), [recent.id, old.id]);

    for (let i = 0; i < 9; i++) await question(`Win busy question ${i}`, i * 6 + 2);
    const ids = await fieldIds(viewer, "unanswered");
    assert.equal(ids.length, 10, ids.join(", "));
    assert.ok(!ids.includes(old.id), "the 70-day-old question drops off once 60 days hold 10");
  });

  // --- 1.21 every unanswered question found ------------------------------------

  it("[AC:3757c5db:ac_2] an older unanswered question is found behind 160 newer, answered threads", async () => {
    const field = await windowField("deep");
    const author = await member("deep-author", {}, { careerStage: "student" });
    const replier = await member("deep-replier", {}, { careerStage: "student" });
    const viewer = await member("deep-viewer", {}, { careerStage: "student", expertiseAreas: [field.name] });
    const old = await thread(otherForumId, author.id, `Deep old question ${suffix}`, { categoryIds: [field.categoryId] });
    await db.forumThread.update({ where: { id: old.id }, data: { createdAt: daysAgo(50), lastActivityAt: daysAgo(50) } });

    // 160 newer threads, each already answered by someone else: more than the 150 the rail used to scan.
    const newer = Array.from({ length: 160 }, (_, i) => ({
      id: `spotdeep${suffix}${i}`,
      forumId: otherForumId,
      authorId: author.id,
      title: `Deep answered ${i} ${suffix}`,
      createdAt: daysAgo(i / 10),
      lastActivityAt: daysAgo(i / 10),
    }));
    await db.forumThread.createMany({ data: newer });
    threadIds.push(...newer.map((t) => t.id));
    await db.forumPost.createMany({
      data: newer.flatMap((t) => [
        { threadId: t.id, authorId: author.id, body: "Question" },
        { threadId: t.id, authorId: replier.id, body: "Answer" },
      ]),
    });

    assert.deepEqual(await fieldIds(viewer, "unanswered"), [old.id]);
  });

  // --- 1.22 up to 2 other people ------------------------------------------------

  it("[AC:cc00e2e2:ac_1] [AC:cc00e2e2:ac_2] [AC:cc00e2e2:ac_7] a thread stays while at most 2 other people have posted, however often; a third drops it; removed posts don't count", async () => {
    const field = await windowField("people2");
    const author = await member("p2-author", {}, { careerStage: "student" });
    const first = await member("p2-first", {}, { careerStage: "student" });
    const second = await member("p2-second", {}, { careerStage: "student" });
    const third = await member("p2-third", {}, { careerStage: "student" });
    const viewer = await member("p2-viewer", {}, { careerStage: "student", expertiseAreas: [field.name] });
    const question = await thread(otherForumId, author.id, `People question ${suffix}`, { categoryIds: [field.categoryId] });
    const post = (authorId: string, body: string) => db.forumPost.create({ data: { threadId: question.id, authorId, body } });

    await post(author.id, "Bump: anyone?");
    await post(first.id, "Try this");
    await post(first.id, "Or this");
    await post(second.id, "Same here");
    await post(author.id, "Thanks, still stuck");
    assert.deepEqual(await fieldIds(viewer, "unanswered"), [question.id], "2 other people, 5 posts: still waiting");

    const thirdPost = await post(third.id, "Here's how");
    assert.deepEqual(await fieldIds(viewer, "unanswered"), [], "a third person takes it out");

    await db.forumPost.update({ where: { id: thirdPost.id }, data: { removed: true } });
    assert.deepEqual(await fieldIds(viewer, "unanswered"), [question.id], "a removed post doesn't count");
  });

  it("a From the Web article's discussion waits only once someone has posted after its automatic opening post", async () => {
    const field = await windowField("article");
    const starter = await member("art-starter", {}, { careerStage: "student" });
    const viewer = await member("art-viewer", {}, { careerStage: "student", expertiseAreas: [field.name] });
    const article = await db.externalArticle.create({
      data: { url: `https://example.test/article-${suffix}`, title: `Article ${suffix}`, excerpt: "A story", sourceName: "Example", status: "approved" },
    });
    try {
      // Clicking Discuss: the thread plus its automatic opening post, nothing else.
      const discussion = await thread(otherForumId, starter.id, `Article ${suffix}`, { categoryIds: [field.categoryId] });
      await db.forumThread.update({ where: { id: discussion.id }, data: { externalArticleId: article.id } });
      assert.deepEqual(await fieldIds(viewer, "unanswered"), [], "Discuss alone isn't a conversation");

      // The starter's own real reply makes it a conversation waiting for others.
      const reply = await db.forumPost.create({ data: { threadId: discussion.id, authorId: starter.id, body: "What do you all think?" } });
      assert.deepEqual(await fieldIds(viewer, "unanswered"), [discussion.id]);

      // A removed reply doesn't count.
      await db.forumPost.update({ where: { id: reply.id }, data: { removed: true } });
      assert.deepEqual(await fieldIds(viewer, "unanswered"), []);
    } finally {
      await db.forumThread.updateMany({ where: { externalArticleId: article.id }, data: { externalArticleId: null } });
      await db.externalArticle.delete({ where: { id: article.id } });
    }
  });

  it("[AC:cc00e2e2:ac_3] [AC:cc00e2e2:ac_7] a thread the viewer has posted in never shows for them, unless their post was removed; their own never shows", async () => {
    const field = await windowField("mine");
    const author = await member("mine-author", {}, { careerStage: "student" });
    const viewer = await member("mine-viewer", {}, { careerStage: "student", expertiseAreas: [field.name] });
    const other = await member("mine-other", {}, { careerStage: "student", expertiseAreas: [field.name] });
    const question = await thread(otherForumId, author.id, `Mine question ${suffix}`, { categoryIds: [field.categoryId] });
    const own = await thread(otherForumId, viewer.id, `Viewer's own question ${suffix}`, { categoryIds: [field.categoryId] });
    assert.deepEqual(await fieldIds(viewer, "unanswered"), [question.id]);

    const reply = await db.forumPost.create({ data: { threadId: question.id, authorId: viewer.id, body: "My answer" } });
    assert.deepEqual(await fieldIds(viewer, "unanswered"), [], "the viewer is already in the conversation");
    // Someone else still sees it, along with the viewer's own thread (which only the viewer never sees).
    const othersView = await fieldIds(other, "unanswered");
    assert.ok(othersView.includes(question.id) && othersView.includes(own.id), othersView.join(", "));

    await db.forumPost.update({ where: { id: reply.id }, data: { removed: true } });
    assert.deepEqual(await fieldIds(viewer, "unanswered"), [question.id], "a removed post of theirs doesn't count");
  });

  it("a help request that would also qualify for Waiting to hear from you shows only under Can you help?", async () => {
    const field = await windowField("both");
    const author = await member("both-author", {}, { careerStage: "student" });
    const replier = await member("both-replier", {}, { careerStage: "student" });
    const viewer = await member("both-viewer", {}, { careerStage: "student", expertiseAreas: [field.name] });
    // Unanswered, and later with one other person: both fit Waiting to hear from you's rule, but it's a help request.
    const help = await thread(otherForumId, author.id, `Both help ${suffix}`, { isHelpRequest: true, categoryIds: [field.categoryId] });
    const question = await thread(otherForumId, author.id, `Both question ${suffix}`, { categoryIds: [field.categoryId] });
    for (const step of ["unanswered", "one other person"]) {
      assert.ok((await fieldIds(viewer, "help")).includes(help.id), `${step}: under Can you help?`);
      assert.ok(!(await fieldIds(viewer, "unanswered")).includes(help.id), `${step}: never under Waiting to hear from you`);
      assert.ok((await fieldIds(viewer, "unanswered")).includes(question.id), `${step}: a plain question still is`);
      await db.forumPost.create({ data: { threadId: help.id, authorId: replier.id, body: "Try this" } });
      await db.forumPost.create({ data: { threadId: question.id, authorId: replier.id, body: "Try this" } });
    }
  });

  it("[AC:cc00e2e2:ac_4] a thread nobody else has posted in comes before a newer one with replies", async () => {
    const field = await windowField("order");
    const author = await member("order-author", {}, { careerStage: "student" });
    const replier = await member("order-replier", {}, { careerStage: "student" });
    const viewer = await member("order-viewer", {}, { careerStage: "student", expertiseAreas: [field.name] });
    const quiet = await thread(otherForumId, author.id, `Order quiet ${suffix}`, { categoryIds: [field.categoryId] });
    await db.forumThread.update({ where: { id: quiet.id }, data: { createdAt: daysAgo(5), lastActivityAt: daysAgo(5) } });
    const replied = await thread(otherForumId, author.id, `Order replied ${suffix}`, { categoryIds: [field.categoryId] });
    await db.forumPost.create({ data: { threadId: replied.id, authorId: replier.id, body: "One idea" } });
    assert.deepEqual(await fieldIds(viewer, "unanswered"), [quiet.id, replied.id]);
  });

  it("[AC:3757c5db:ac_4] [AC:3757c5db:ac_5] the unanswered rail sends up to 50 questions and no Browse forums link", async () => {
    const field = await windowField("many");
    const author = await member("many-author", {}, { careerStage: "student" });
    const viewer = await member("many-viewer", {}, { careerStage: "student", expertiseAreas: [field.name] });
    for (let i = 0; i < 14; i++) await thread(otherForumId, author.id, `Many question ${i} ${suffix}`, { categoryIds: [field.categoryId] });
    const rail = (await sp.getSpotlightRails(await fresh(viewer))).rails.find((card) => card.kind === "unanswered");
    assert.ok(rail);
    assert.ok(rail.items.length > 12 && rail.items.length <= 50, `${rail.items.length} sent`);
    assert.equal(rail.items.filter((item) => item.inField).length, 14, "all 14 in-field questions are sent, past the 12 on screen");
    assert.equal(rail.seeAll, undefined);
  });

  it("[INV:content-visibility-everywhere] [INV:no-prompts-about-own-content] [AC:97d75ab4:ac_3] error case: closed, not-seeking, own, volunteered and invited review calls stay off the rail, however old or recent", async () => {
    const field = await windowField("excluded");
    const submitter = await member("rc17-submitter", {}, { careerStage: "student" });
    const viewer = await member("rc17-viewer", {}, { careerStage: "expert", expertiseAreas: [field.name] });
    const call = (submitterId: string, extra: Record<string, unknown> = {}, days = 0) =>
      reviewCall(submitterId, { categories: { create: { categoryId: field.categoryId } }, lastActivityAt: daysAgo(days), ...extra });
    // A quiet rail, so old ones would be backfilled if they qualified.
    const closed = await call(submitter.id, { status: "closed" }, 60);
    const notSeeking = await call(submitter.id, { seekingReviewers: false });
    const own = await call(viewer.id, {}, 60);
    const volunteered = await call(submitter.id, {}, 60);
    await db.reviewVolunteerOffer.create({ data: { reviewItemId: volunteered.id, userId: viewer.id } });
    const invited = await call(submitter.id, { invitees: { create: { userId: viewer.id } } });
    const open = await call(submitter.id, {}, 60);

    const ids = await railIds(viewer, "help");
    assert.ok(ids.includes(open.id), ids.join(", "));
    for (const excluded of [closed, notSeeking, own, volunteered, invited]) assert.ok(!ids.includes(excluded.id), `${excluded.id} should be excluded`);
  });

  // --- 1.18 your field first, then everything else ---------------------------

  it("[AC:c582f42e:ac_1] help and unanswered rails: the member's field first, naming it, then everything else without a field", async () => {
    const mine = await windowField("first-mine");
    const other = await windowField("first-other");
    const author = await member("first-author", {}, { careerStage: "student" });
    const viewer = await member("first-viewer", {}, { careerStage: "expert", expertiseAreas: [mine.name] });
    const tagged = (categoryId: string, days: number) =>
      reviewCall(author.id, { categories: { create: { categoryId } }, lastActivityAt: daysAgo(days) });
    const question = async (title: string, categoryId: string) => thread(otherForumId, author.id, `${title} ${suffix}`, { categoryIds: [categoryId] });

    // Created last in the run, so other tests' items never push these two off the 12-card rail.
    const otherOlder = await tagged(other.categoryId, 0);
    const otherNew = await tagged(other.categoryId, 0);
    const mineOld = await tagged(mine.categoryId, 30);
    const mineHelp = await thread(otherForumId, author.id, `First help ${suffix}`, { isHelpRequest: true, categoryIds: [mine.categoryId] });
    const otherQuestion = await question("First other question", other.categoryId);
    const mineQuestion = await question("First my question", mine.categoryId);

    const help = await railItems(viewer, "help");
    const at = (id: string) => help.findIndex((item) => item.id === id);
    assert.deepEqual(help.filter((item) => item.inField).map((item) => item.id), [mineHelp.id, mineOld.id], "in-field group, newest first");
    assert.ok(help.slice(0, 2).every((item) => item.inField), "the field's items lead the rail");
    assert.ok(at(otherNew.id) > at(mineOld.id) && at(otherOlder.id) > at(otherNew.id), "then the others, newest first");
    assert.match(help[at(mineOld.id)].subtitle ?? "", new RegExp(`wants reviewers · ${mine.name}$`));
    assert.equal(help[at(otherNew.id)].subtitle, `${author.name} wants reviewers`);

    const unanswered = await railItems(viewer, "unanswered");
    const q = (id: string) => unanswered.findIndex((item) => item.id === id);
    assert.equal(q(mineQuestion.id), 0);
    assert.ok(q(otherQuestion.id) > 0 && unanswered[q(otherQuestion.id)].inField === false);
    assert.ok(unanswered[0].subtitle?.endsWith(` · ${mine.name}`));
    assert.ok(!unanswered[q(otherQuestion.id)].subtitle?.includes(" · "));
  });

  it("[AC:c582f42e:ac_2] a member with no interests, expertise or skills still sees others' open review calls, help requests and questions", async () => {
    const field = await windowField("blank");
    const author = await member("blank-author", {}, { careerStage: "student" });
    const viewer = await member("blank-viewer", {}, { careerStage: "student" });
    const call = await reviewCall(author.id, { categories: { create: { categoryId: field.categoryId } } });
    const help = await thread(otherForumId, author.id, `Blank help ${suffix}`, { isHelpRequest: true, categoryIds: [field.categoryId] });
    const question = await thread(otherForumId, author.id, `Blank question ${suffix}`, { categoryIds: [field.categoryId] });

    const helpRail = await railItems(viewer, "help");
    const ids = helpRail.map((item) => item.id);
    assert.ok(ids.includes(help.id), ids.join(", "));
    assert.ok(ids.includes(call.id), ids.join(", "));
    assert.ok(helpRail.every((item) => !item.inField), "nothing is in a field they don't have");
    assert.ok((await railIds(viewer, "unanswered")).includes(question.id));
    const card = await cardOf(viewer, "help");
    assert.ok(card?.title && !card.title.includes("in your field"), card?.title);
  });

  it("[INV:content-visibility-everywhere] [INV:no-prompts-about-own-content] [AC:c582f42e:ac_4] error case: own, closed, not-seeking, volunteered, invited, replied, removed, invite-only and gated items stay out of both groups", async () => {
    const field = await windowField("hidden");
    const author = await member("hidden-author", {}, { careerStage: "student" });
    // One viewer in the field (in-field group), one with no field (others group); neither follows the gated community.
    const notFollowing = { followsAllCommunities: false, communities: { create: { communityId: createdCommunityIds[0] } } };
    const inField = await member("hidden-in", {}, { careerStage: "expert", expertiseAreas: [field.name], ...notFollowing });
    const blank = await member("hidden-blank", {}, { careerStage: "student", ...notFollowing });
    const call = (submitterId: string, extra: Record<string, unknown> = {}) =>
      reviewCall(submitterId, { categories: { create: { categoryId: field.categoryId } }, ...extra });
    const tagged = { categoryIds: [field.categoryId] };

    for (const viewer of [inField, blank]) {
      const hidden = [
        await call(viewer.id),
        await call(author.id, { status: "closed" }),
        await call(author.id, { seekingReviewers: false }),
        await call(author.id, { invitees: { create: { userId: viewer.id } } }),
      ];
      const volunteered = await call(author.id);
      await db.reviewVolunteerOffer.create({ data: { reviewItemId: volunteered.id, userId: viewer.id } });
      hidden.push(volunteered);
      const ownHelp = await thread(otherForumId, viewer.id, `Hidden own help ${viewer.id}`, { isHelpRequest: true, ...tagged });
      const replied = await thread(otherForumId, author.id, `Hidden replied ${viewer.id}`, { isHelpRequest: true, ...tagged });
      await db.forumPost.create({ data: { threadId: replied.id, authorId: viewer.id, body: "Try this" } });
      const removed = await thread(otherForumId, author.id, `Hidden removed ${viewer.id}`, tagged);
      await db.forumThread.update({ where: { id: removed.id }, data: { removed: true } });
      const inviteOnly = await thread(otherForumId, author.id, `Hidden invite-only ${viewer.id}`, { visibility: "invited", invitedUserIds: [viewer.id], ...tagged });
      const gated = await thread(gatedForumId, author.id, `Hidden gated ${viewer.id}`, tagged);
      const ownQuestion = await thread(otherForumId, viewer.id, `Hidden own question ${viewer.id}`, tagged);
      const visible = await call(author.id);

      const ids = [...(await railIds(viewer, "help")), ...(await railIds(viewer, "unanswered"))];
      assert.ok(ids.includes(visible.id), "an open call from someone else does show");
      for (const item of [...hidden, ownHelp, replied, removed, inviteOnly, gated, ownQuestion]) {
        assert.ok(!ids.includes(item.id), `${item.id} must stay off the rails`);
      }
    }
  });

  it("[INV:no-prompts-about-own-content] [AC:1c958414:ac_7] a matching member gets a new Need help thread in their field; its author never does; others see it outside their field (1.18)", async () => {
    const author = await member("help-author", {}, { careerStage: "student", interestAreas: ["fishing"] });
    const helper = await member("help-helper", {}, { careerStage: "student", interestAreas: ["fishing"] });
    const unrelated = await member("help-unrelated", {}, { careerStage: "student", interestAreas: ["law"] });
    const help = await helpThread(author.id, `Best bait? ${suffix}`);
    const card = await cardOf(helper, "help");
    assert.ok(itemIds(card).includes(help.id));
    const shown = card?.items.find((item) => item.id === help.id);
    assert.equal(shown?.href, `/forums/spot-general-${suffix}/${help.id}`);
    assert.equal(shown?.inField, true);
    assert.ok(!(await railIds(author, "help")).includes(help.id));
    const forUnrelated = (await railItems(unrelated, "help")).find((item) => item.id === help.id);
    assert.equal(forUnrelated?.inField, false, "an unrelated member sees it among the others, not as their field");
  });

  it("[INV:content-visibility-everywhere] [AC:1c958414:ac_10] error case: a removed Need help thread leaves Help wanted, the feed and everyone's help cards", async () => {
    const author = await member("removed-author", {}, { careerStage: "student", interestAreas: ["fishing"] });
    const helper = await member("removed-helper", {}, { careerStage: "student", interestAreas: ["fishing"] });
    const help = await helpThread(author.id, `Removed request ${suffix}`);
    const inFeed = async (helpOnly: boolean) =>
      (await feed.getFeedPage({ cursor: null, ...(helpOnly ? { types: ["forum_thread" as const], helpOnly: true } : {}), viewerId: helper.id, pageSize: 50 })).items.some(
        (item) => item.id === help.id,
      );
    assert.ok(await inFeed(true));
    assert.ok(await inFeed(false));
    assert.ok(itemIds(await cardOf(helper, "help")).includes(help.id));

    await db.forumThread.update({ where: { id: help.id }, data: { removed: true } });
    assert.ok(!(await inFeed(true)));
    assert.ok(!(await inFeed(false)));
    assert.ok(!itemIds(await cardOf(helper, "help")).includes(help.id));
  });

  // --- Help requests (1.4; the Need help forum was retired 2026-12-13) ----------

  it("[AC:a9a9ec42:ac_4] [AC:a9a9ec42:ac_5] old /forums/need-help links find a public help request's new address, and nothing else", async () => {
    const author = await member("retired-author");
    const invitee = await member("retired-invitee");
    const help = await helpThread(author.id, `Moved request ${suffix}`);
    const plain = await thread(otherForumId, author.id, `Not a request ${suffix}`);
    const restricted = await thread(otherForumId, author.id, `Private ${suffix}`, {
      categoryIds: [],
      visibility: "invited",
      invitedUserIds: [invitee.id],
    });
    // A help request in a community-gated forum (created directly: the author isn't in that community).
    const gated = await db.forumThread.create({
      data: { forumId: gatedForumId, authorId: author.id, title: `Gated request ${suffix}`, isHelpRequest: true },
    });
    threadIds.push(gated.id);

    assert.deepEqual(await forums.getRetiredHelpThread("need-help", help.id), { id: help.id, forumSlug: `spot-general-${suffix}` });
    assert.equal(await forums.getRetiredHelpThread("general", help.id), null);
    for (const hidden of [plain, restricted, gated]) assert.equal(await forums.getRetiredHelpThread("need-help", hidden.id), null);
    assert.equal(await forums.getRetiredHelpThread("need-help", `no-such-thread-${suffix}`), null);
  });

  it("[AC:1c958414:ac_3] a help request requires a category and can't be invite-only", async () => {
    const asker = await member("nh-asker");
    const helper = await member("nh-helper");
    const base = { title: "Help", body: "Please", deidentificationConfirmed: false, visibility: "community" as const, invitedUserIds: [] };
    await assert.rejects(forums.createForumThread(otherForumId, asker.id, { ...base, categoryIds: [], isHelpRequest: true }), /at least one field/i);
    await assert.rejects(
      forums.createForumThread(otherForumId, asker.id, {
        ...base,
        isHelpRequest: true,
        visibility: "invited",
        invitedUserIds: [helper.id],
        categoryIds: [fishingCategoryId],
      }),
      /visible to every member/i,
    );
  });

  it("[AC:1c958414:ac_4] [AC:1c958414:ac_5] a help request is one in the feed; Help wanted lists only those, Forum and the full feed still include it", async () => {
    const author = await member("feed-author");
    const viewer = await member("feed-viewer");
    const help = await helpThread(author.id, `Which reel? ${suffix}`);
    const other = await thread(otherForumId, author.id, `Ordinary thread ${suffix}`, { categoryIds: [] });

    const ids = (items: { id: string }[]) => items.map((item) => item.id);
    const helpOnly = await feed.getFeedPage({ cursor: null, types: ["forum_thread"], helpOnly: true, viewerId: viewer.id, pageSize: 50 });
    assert.ok(ids(helpOnly.items).includes(help.id));
    assert.ok(!ids(helpOnly.items).includes(other.id));
    for (const item of helpOnly.items) assert.equal(item.helpRequest, true, `${item.id} in Help wanted isn't a help request`);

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
    const help = await helpThread(author.id, `Knots? ${suffix}`);
    const community = await db.community.create({ data: { name: `SPOT other ${suffix}`, slug: `spot-other-${suffix}` } });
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

  it("[AC:1c958414:ac_9] error case: a help request naming a category that doesn't exist is refused and creates no thread", async () => {
    const author = await member("bad-category");
    const title = `Bad category ${suffix}`;
    await assert.rejects(
      forums.createForumThread(otherForumId, author.id, {
        title,
        isHelpRequest: true,
        body: "Help?",
        deidentificationConfirmed: false,
        visibility: "community",
        invitedUserIds: [],
        categoryIds: [`no-such-category-${suffix}`],
      }),
    );
    assert.equal(await db.forumThread.count({ where: { title } }), 0);
  });

  // --- "I'm asking for help" flag on any forum post (b48ba892) -----------------

  it("[AC:b48ba892:ac_2] a post flagged as asking for help in an ordinary forum is a help request in the feed and on the help card, linking to its own forum", async () => {
    const author = await member("flag-author", {}, { careerStage: "student", interestAreas: ["fishing"] });
    const helper = await member("flag-helper", {}, { careerStage: "student", interestAreas: ["fishing"] });
    const flagged = await thread(otherForumId, author.id, `Flagged ask ${suffix}`, { isHelpRequest: true });
    const plain = await thread(otherForumId, author.id, `Plain post ${suffix}`);
    const row = await db.forumThread.findUniqueOrThrow({ where: { id: flagged.id }, select: { isHelpRequest: true, forum: { select: { slug: true } } } });
    assert.equal(row.isHelpRequest, true);

    const helpOnly = await feed.getFeedPage({ cursor: null, types: ["forum_thread"], helpOnly: true, viewerId: helper.id, pageSize: 50 });
    const flaggedRow = helpOnly.items.find((item) => item.id === flagged.id);
    assert.equal(flaggedRow?.helpRequest, true);
    assert.ok(!helpOnly.items.some((item) => item.id === plain.id));

    const card = await cardOf(helper, "help");
    assert.equal(card?.items.find((item) => item.id === flagged.id)?.href, `/forums/${row.forum.slug}/${flagged.id}`);
    // The help card has it, so the unanswered card doesn't repeat it.
    assert.ok(!itemIds(await cardOf(helper, "unanswered")).includes(flagged.id));
  });

  it("[AC:b48ba892:ac_5] the author can turn the flag on and off when editing a thread; omitting it keeps it", async () => {
    const author = await member("flag-edit");
    const created = await thread(otherForumId, author.id, `Edit flag ${suffix}`);
    const edit = { title: `Edit flag ${suffix}`, visibility: "community" as const, invitedUserIds: [], forumId: otherForumId, categoryIds: [fishingCategoryId], deidentificationConfirmed: false };
    const flagOf = async () => (await db.forumThread.findUniqueOrThrow({ where: { id: created.id } })).isHelpRequest;

    await forums.updateForumThread(created.id, author.id, false, { ...edit, isHelpRequest: true });
    assert.equal(await flagOf(), true);
    await forums.updateForumThread(created.id, author.id, false, edit);
    assert.equal(await flagOf(), true);
    await forums.updateForumThread(created.id, author.id, false, { ...edit, isHelpRequest: false });
    assert.equal(await flagOf(), false);
  });

  it("[AC:b48ba892:ac_7] [AC:b48ba892:ac_8] error cases: a help request with no field, or invite-only, is refused on create and on edit", async () => {
    const author = await member("flag-rules");
    const invitee = await member("flag-invitee");
    const base = { title: `Rules ${suffix}`, body: "Help?", deidentificationConfirmed: false, invitedUserIds: [] as string[] };
    await assert.rejects(
      forums.createForumThread(otherForumId, author.id, { ...base, visibility: "community", categoryIds: [], isHelpRequest: true }),
      /at least one field/i,
    );
    await assert.rejects(
      forums.createForumThread(otherForumId, author.id, {
        ...base,
        visibility: "invited",
        invitedUserIds: [invitee.id],
        categoryIds: [fishingCategoryId],
        isHelpRequest: true,
      }),
      /visible to every member/i,
    );

    const created = await thread(otherForumId, author.id, `Rules edit ${suffix}`, { categoryIds: [] });
    const edit = { title: `Rules edit ${suffix}`, visibility: "community" as const, invitedUserIds: [] as string[], forumId: otherForumId, categoryIds: [] as string[], deidentificationConfirmed: false };
    await assert.rejects(forums.updateForumThread(created.id, author.id, false, { ...edit, isHelpRequest: true }), /at least one field/i);
    await assert.rejects(
      forums.updateForumThread(created.id, author.id, false, { ...edit, categoryIds: [fishingCategoryId], visibility: "invited", invitedUserIds: [invitee.id], isHelpRequest: true }),
      /visible to every member/i,
    );
    const row = await db.forumThread.findUniqueOrThrow({ where: { id: created.id } });
    assert.equal(row.isHelpRequest, false);
    assert.equal(row.forumId, otherForumId);
    assert.equal(row.visibility, "community");
  });

  // --- Skills on help requests (bd979f9b) -------------------------------------

  const skillsOf = async (threadId: string) =>
    (await db.forumThreadSkill.findMany({ where: { forumThreadId: threadId }, select: { skillId: true } })).map((row) => row.skillId).sort();

  it("[AC:bd979f9b:ac_2] a help request saves the skills it asks for, at most 10, and its page shows them", async () => {
    const author = await member("skills-save");
    const created = await thread(otherForumId, author.id, `Skills save ${suffix}`, { isHelpRequest: true, skillIds: [skillId, otherSkillId] });
    assert.deepEqual(await skillsOf(created.id), [skillId, otherSkillId].sort());

    const forum = await db.forum.findUniqueOrThrow({ where: { id: otherForumId }, select: { slug: true } });
    const detail = await forums.getForumThreadDetail(forum.slug, created.id, author.id, false);
    assert.equal(detail?.isHelpRequest, true);
    assert.deepEqual(detail?.skills.map((skill) => skill.id).sort(), [skillId, otherSkillId].sort());

    const { createForumThreadSchema, updateForumThreadSchema } = await import("@/lib/validation/forum");
    const eleven = Array.from({ length: 11 }, (_, i) => `skill-${i}`);
    const body = { title: "T", body: "B", deidentificationConfirmed: false, visibility: "community", invitedUserIds: [], categoryIds: [], isHelpRequest: true };
    assert.equal(createForumThreadSchema.safeParse({ ...body, skillIds: eleven }).success, false);
    assert.equal(createForumThreadSchema.safeParse({ ...body, skillIds: eleven.slice(0, 10) }).success, true);
    const edit = { title: "T", visibility: "community", invitedUserIds: [], forumId: otherForumId, categoryIds: [], deidentificationConfirmed: false, isHelpRequest: true };
    assert.equal(updateForumThreadSchema.safeParse({ ...edit, skillIds: eleven }).success, false);
  });

  it("[AC:bd979f9b:ac_5] error case: unknown or repeated skill ids are dropped and the rest are saved", async () => {
    const author = await member("skills-drop");
    const created = await thread(otherForumId, author.id, `Skills drop ${suffix}`, {
      isHelpRequest: true,
      skillIds: [skillId, skillId, "no-such-skill"],
    });
    assert.deepEqual(await skillsOf(created.id), [skillId]);

    const edit = { title: `Skills drop ${suffix}`, visibility: "community" as const, invitedUserIds: [], forumId: otherForumId, categoryIds: [fishingCategoryId], deidentificationConfirmed: false };
    await forums.updateForumThread(created.id, author.id, false, { ...edit, skillIds: ["missing", otherSkillId, otherSkillId] });
    assert.deepEqual(await skillsOf(created.id), [otherSkillId]);
  });

  it("[AC:bd979f9b:ac_6] error case: a thread that isn't a help request keeps no skills, and removing the flag clears them", async () => {
    const author = await member("skills-clear");
    const plain = await thread(otherForumId, author.id, `Skills plain ${suffix}`, { skillIds: [skillId] });
    assert.deepEqual(await skillsOf(plain.id), []);

    const asked = await thread(otherForumId, author.id, `Skills clear ${suffix}`, { isHelpRequest: true, skillIds: [skillId] });
    const edit = { title: `Skills clear ${suffix}`, visibility: "community" as const, invitedUserIds: [], forumId: otherForumId, categoryIds: [fishingCategoryId], deidentificationConfirmed: false };
    // Omitting skillIds leaves them as they are.
    await forums.updateForumThread(asked.id, author.id, false, edit);
    assert.deepEqual(await skillsOf(asked.id), [skillId]);
    // Turning the flag off clears them, even if the edit still sends some.
    await forums.updateForumThread(asked.id, author.id, false, { ...edit, isHelpRequest: false, skillIds: [skillId] });
    assert.deepEqual(await skillsOf(asked.id), []);
  });

  it("[AC:bd979f9b:ac_3] the help card matches a help request's skills before its tags and names the skill", async () => {
    const author = await member("skills-author");
    // Shares both the tag (Fishing) and the asked-for skill: the skill is named.
    const both = await member("skills-both", {}, { careerStage: "student", interestAreas: ["fishing"] }, { skill: true });
    // Has only the skill, not the tag: still reached through the skill.
    const skillOnly = await member("skills-only", {}, { careerStage: "student" }, { skill: true });
    const created = await thread(otherForumId, author.id, `Skills match ${suffix}`, { isHelpRequest: true, skillIds: [skillId] });

    const skillName = `SPOT Skill ${suffix}`;
    for (const viewer of [both, skillOnly]) {
      const item = (await cardOf(viewer, "help"))?.items.find((entry) => entry.id === created.id);
      assert.ok(item, "the help request is on the card");
      assert.match(item.subtitle ?? "", new RegExp(`is asking for help · ${skillName}$`));
    }
  });

  it("[INV:directory-opt-out-respected] [AC:abba4bb3:ac_6] the Directory list never includes members who opted out of it", async () => {
    const listed = await member("dir-listed", {}, { openTo: ["mentoring"], interestAreas: ["fishing"] });
    const unlisted = await member("dir-unlisted", {}, { openTo: ["mentoring"], interestAreas: ["fishing"], listInDirectory: false });
    const ids = (await members.getDirectoryMembers()).map((m) => m.id);
    assert.ok(ids.includes(listed.id));
    assert.ok(!ids.includes(unlisted.id));
  });

  // --- Onboarding and launch cards (1.6, now in the deck) ----------------------

  it("[AC:deced157:ac_1] the welcome card is for new members with an incomplete profile, and stops once it's complete", async () => {
    const incomplete = await member("ob-incomplete", { requiresProfileOnboarding: true }, { careerStage: "student" });
    assert.ok((await keysFor(incomplete)).includes("onboarding:profile"));
    await db.profile.update({ where: { userId: incomplete.id }, data: completeProfile });
    assert.ok(!(await keysFor(incomplete)).includes("onboarding:profile"));
  });

  it("[AC:deced157:ac_2] the intro card starts once the profile is complete, and stops after posting or at 30 days", async () => {
    const newcomer = await member("ob-intro", { requiresProfileOnboarding: true }, { careerStage: "student", interestAreas: ["fishing"] });
    assert.ok(!(await keysFor(newcomer)).includes("onboarding:intro"), "not before the profile is complete");
    await db.profile.update({ where: { userId: newcomer.id }, data: completeProfile });
    assert.ok((await keysFor(newcomer)).includes("onboarding:intro"));
    await thread(otherForumId, newcomer.id, `Hello ${suffix}`, { categoryIds: [] });
    assert.ok(!(await keysFor(newcomer)).includes("onboarding:intro"), "stops after posting");

    const old = await member("ob-intro-old", { requiresProfileOnboarding: true, createdAt: new Date(Date.now() - 31 * DAY) }, {
      ...completeProfile,
      careerStage: "student",
    });
    assert.ok(!(await keysFor(old)).includes("onboarding:intro"), "stops at 30 days");
  });

  it("[AC:deced157:ac_3] grandfathered members with interests never get the add-your-interests card", async () => {
    const withInterests = await member("ob-has-interests", {}, { careerStage: "student", interestAreas: ["fishing"] });
    const without = await member("ob-no-interests", {}, { careerStage: "student" });
    assert.ok(!(await keysFor(withInterests)).includes("onboarding:interests"));
    assert.ok((await keysFor(without)).includes("onboarding:interests"));
  });

  it("[AC:deced157:ac_7] [AC:deced157:ac_4] the launch card needs helpButtonsLaunchedAt and only runs for 60 days after it", async () => {
    const viewer = await member("launch", {}, { ...completeProfile, careerStage: "student", interestAreas: ["fishing"] });
    await setLaunchedAt(null);
    assert.ok(!(await keysFor(viewer)).includes("launch:help-buttons"), "never without a launch date");
    await setLaunchedAt(new Date(Date.now() - DAY));
    assert.ok((await keysFor(viewer)).includes("launch:help-buttons"), "shows inside the window");
    await setLaunchedAt(new Date(Date.now() - 61 * DAY));
    assert.ok(!(await keysFor(viewer)).includes("launch:help-buttons"), "gone after 60 days");
    await setLaunchedAt(null);
  });

  it("[AC:abe24c0c:ac_4] the inline launch card needs helpButtonsLaunchedAt, runs only in its 60-day window, and ends once Need help? / Can help? is clicked", async () => {
    const viewer = await member("nudge-launch", { createdAt: new Date(Date.now() - 60 * DAY) }, { ...completeProfile, careerStage: "student", interestAreas: ["fishing"] });
    await setLaunchedAt(null);
    try {
      assert.equal(await nudgeFor(viewer), null, "never without a launch date");
      await setLaunchedAt(new Date(Date.now() - 61 * DAY));
      assert.equal(await nudgeFor(viewer), null, "gone after 60 days");
      await setLaunchedAt(new Date(Date.now() - DAY));
      assert.equal(await nudgeFor(viewer), "launch:help-buttons");
      await sp.recordEngagementCardAction(viewer.id, "launch:help-buttons", "acted");
      assert.equal(await nudgeFor(viewer), null, "ended by Need help? / Can help?");
    } finally {
      await setLaunchedAt(null);
    }
  });

  it("[AC:deced157:ac_4] clicking Need help? or Can help? (acted) ends the launch card, but only once the launch is running", async () => {
    const early = await member("launch-early", {}, { ...completeProfile, careerStage: "student", interestAreas: ["fishing"] });
    // Past the 30-day intro window, so no welcome/intro card holds the launch card back.
    const viewer = await member("launch-acted", { createdAt: new Date(Date.now() - 60 * DAY) }, { ...completeProfile, careerStage: "student", interestAreas: ["fishing"] });
    // A click before launch records nothing, so the card still shows once it starts.
    await sp.recordEngagementCardAction(early.id, "launch:help-buttons", "acted");
    assert.equal(await db.engagementCardState.count({ where: { userId: early.id } }), 0);
    await setLaunchedAt(new Date(Date.now() - DAY));
    try {
      assert.equal(await nudgeFor(viewer), "launch:help-buttons");
      await sp.recordEngagementCardAction(viewer.id, "launch:help-buttons", "acted");
      assert.equal(await nudgeFor(viewer), null);
    } finally {
      await setLaunchedAt(null);
    }
  });

  it("[AC:deced157:ac_5] Don't remind me is stored per member, so no device shows the card again", async () => {
    const viewer = await member("optout", { requiresProfileOnboarding: true }, { careerStage: "student" });
    assert.equal(await nudgeFor(viewer), "onboarding:profile");
    await sp.recordEngagementCardAction(viewer.id, "onboarding:profile", "opted_out");
    // A fresh load is what any other device gets: the state comes from the DB, not the browser.
    assert.notEqual(await nudgeFor(viewer), "onboarding:profile");
  });

  it("[AC:deced157:ac_3] [AC:deced157:ac_5] counts onboarding showings, then waits for the next one on the schedule", async () => {
    const viewer = await member("ob-count", {}, { careerStage: "student" });
    await sp.recordEngagementCardAction(viewer.id, "onboarding:interests", "shown");
    const row = await db.engagementCardState.findUniqueOrThrow({ where: { userId_cardKey: { userId: viewer.id, cardKey: "onboarding:interests" } } });
    assert.equal(row.showCount, 1);
    assert.ok(row.lastShownAt);
    // Shown just now: the 14-day spacing keeps it off the All feed.
    assert.notEqual(await nudgeFor(viewer), "onboarding:interests");
  });

  // --- Card state ---------------------------------------------------------------

  it("[INV:engagement-state-own-row] [AC:a10d4d96:ac_7] recording an outcome only ever touches the given member's own row", async () => {
    const a = await member("owner-a");
    const b = await member("owner-b");
    await sp.recordEngagementCardAction(a.id, "help:x", "seen");
    assert.equal(await db.engagementCardState.count({ where: { userId: b.id } }), 0);
    assert.equal(await db.engagementCardState.count({ where: { userId: a.id, cardKey: "help:x" } }), 1);
  });

  it("[INV:engagement-state-own-row] [AC:a10d4d96:ac_11] error case: an outcome for an item that no longer exists is accepted and brings no card back", async () => {
    const viewer = await member("gone-outcome");
    const key = `help:gone_${suffix}`;
    for (const action of ["seen", "acted"] as const) await sp.recordEngagementCardAction(viewer.id, key, action);
    assert.ok(!(await keysFor(viewer)).includes(key));
  });

  it("[INV:engagement-state-own-row] [AC:a10d4d96:ac_12] error case: the same outcome posted twice at once (retry, two tabs) keeps one row and doesn't fail", async () => {
    const viewer = await member("twice");
    for (const action of ["seen", "acted", "shown"] as const) {
      const key = action === "shown" ? "onboarding:interests" : `help:twice-${action}-${suffix}`;
      await Promise.all([sp.recordEngagementCardAction(viewer.id, key, action), sp.recordEngagementCardAction(viewer.id, key, action)]);
      assert.equal(await db.engagementCardState.count({ where: { userId: viewer.id, cardKey: key } }), 1, `${action}: one row`);
    }
  });

  it("[INV:engagement-state-own-row] a later seen never downgrades acted", async () => {
    const viewer = await member("nodowngrade");
    await sp.recordEngagementCardAction(viewer.id, "help:nd", "acted");
    await sp.recordEngagementCardAction(viewer.id, "help:nd", "seen");
    const row = await db.engagementCardState.findUniqueOrThrow({ where: { userId_cardKey: { userId: viewer.id, cardKey: "help:nd" } } });
    assert.equal(row.outcome, "acted");
  });
});
