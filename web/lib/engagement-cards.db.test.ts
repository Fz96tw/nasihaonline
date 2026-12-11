// DB-backed test for Your Nasiha (PRD §4.19): the cards getYourNasiha builds
// from real rows (a meeting request waiting on the member, a matching Need
// help thread), dismiss/acted/opt-out persistence via
// recordEngagementCardAction, the visit stamp, and the Need help forum's
// required category. Same safety rules as the other .db.test.ts files: runs
// only against a scratch/test database,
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

describe("Your Nasiha cards (DB-backed)", { skip }, () => {
  let db: typeof import("@/lib/db").db;
  let cards: typeof import("@/lib/engagement-cards-server");
  let forums: typeof import("@/lib/forums-server");
  type Member = Parameters<typeof import("@/lib/engagement-cards-server").getYourNasiha>[0];

  let asker: Member;
  let helper: Member;
  let needHelpForumId: string;
  let musicCategoryId: string;
  let meetingId: string;
  const suffix = Date.now();

  before(async () => {
    ({ db } = await import("@/lib/db"));
    cards = await import("@/lib/engagement-cards-server");
    forums = await import("@/lib/forums-server");

    const member = (key: string, profile: Record<string, unknown>) =>
      db.user.create({
        data: {
          clerkUserId: `test_yn_${key}_${suffix}`,
          email: `yn-${key}-${suffix}@example.test`,
          name: `YN ${key}`,
          role: "member",
          tier: "active",
          profile: { create: { listInDirectory: true, followsAllCommunities: true, ...profile } },
        },
      });
    asker = (await member("asker", { careerStage: "student" })) as Member;
    helper = (await member("helper", { careerStage: "expert", interestAreas: ["music"] })) as Member;

    needHelpForumId = (
      await db.forum.upsert({
        where: { slug: "need-help" },
        update: { active: true },
        create: { name: "Need help", slug: "need-help", description: "test" },
      })
    ).id;
    // Category names match INTEREST_AREA_LABELS ("Music" for music), which is what matching relies on.
    const existing = await db.knowledgeCategory.findUnique({ where: { name: "Music" } });
    if (existing) {
      musicCategoryId = existing.id;
    } else {
      const community = await db.community.create({ data: { name: `YN community ${suffix}`, slug: `yn-community-${suffix}` } });
      musicCategoryId = (
        await db.knowledgeCategory.create({ data: { name: "Music", slug: `yn-music-${suffix}`, communityId: community.id } })
      ).id;
    }

    meetingId = (
      await db.meetingRequest.create({
        data: {
          senderId: asker.id,
          recipientId: helper.id,
          topic: "Practising scales",
          proposedTimes: [new Date(Date.now() + 2 * 24 * 60 * 60 * 1000)],
          messages: { create: { senderId: asker.id, action: "created", body: "hi" } },
        },
      })
    ).id;
  });

  it("[AC:1c958414:ac_3] a Need help post requires a category and can't be invite-only", async () => {
    const base = { title: "Help", body: "Please", deidentificationConfirmed: false, visibility: "community" as const, invitedUserIds: [] };
    await assert.rejects(forums.createForumThread(needHelpForumId, asker.id, { ...base, categoryIds: [] }), /at least one field/i);
    await assert.rejects(
      forums.createForumThread(needHelpForumId, asker.id, {
        ...base,
        visibility: "invited",
        invitedUserIds: [helper.id],
        categoryIds: [musicCategoryId],
      }),
      /visible to every member/i,
    );
  });

  it("[AC:a10d4d96:ac_2] [AC:1c958414:ac_7] builds a waiting meeting-request card and a matching help card, and pops up the meeting request", async () => {
    await forums.createForumThread(needHelpForumId, asker.id, {
      title: "Which metronome app?",
      body: "Looking for advice",
      deidentificationConfirmed: false,
      visibility: "community",
      invitedUserIds: [],
      categoryIds: [musicCategoryId],
    });
    const data = await cards.getYourNasiha(helper, new Date(Date.now() - 60 * 60 * 1000));
    const keys = data.listCards.map((card) => card.key);
    assert.ok(keys.some((key) => key.startsWith(`meeting-request:${meetingId}:`)), keys.join(", "));
    const help = data.listCards.find((card) => card.key.startsWith("help-thread:"));
    assert.ok(help, keys.join(", "));
    // Expert: the help card moves up to priority 2, still behind "waiting on you".
    assert.equal(help.priority, 2);
    assert.equal(help.popup, true);
    assert.ok(data.popupCard?.key.startsWith("meeting-request:"));

    // The asker sees neither: their own thread, and the meeting is the helper's turn.
    const askerData = await cards.getYourNasiha(asker, null);
    assert.ok(!askerData.listCards.some((card) => card.key.startsWith("help-thread:") || card.key.startsWith("meeting-request:")));
  });

  it("a help thread older than the last visit is listed but doesn't pop up", async () => {
    const data = await cards.getYourNasiha(helper, new Date(Date.now() + 60 * 1000));
    const help = data.listCards.find((card) => card.key.startsWith("help-thread:"));
    assert.equal(help?.popup, false);
  });

  it("[AC:a10d4d96:ac_3] [AC:130282a9:ac_7] [AC:abba4bb3:ac_4] dismissing keeps the card listed but stops the pop-up; acted is not downgraded", async () => {
    const before = await cards.getYourNasiha(helper, new Date(Date.now() - 60 * 60 * 1000));
    const meetingKey = before.popupCard!.key;
    await cards.recordEngagementCardAction(helper.id, meetingKey, "dismissed");
    const after = await cards.getYourNasiha(helper, new Date(Date.now() - 60 * 60 * 1000));
    assert.ok(after.listCards.some((card) => card.key === meetingKey));
    assert.notEqual(after.popupCard?.key, meetingKey);

    await cards.recordEngagementCardAction(helper.id, meetingKey, "acted");
    await cards.recordEngagementCardAction(helper.id, meetingKey, "dismissed");
    const row = await db.engagementCardState.findUnique({ where: { userId_cardKey: { userId: helper.id, cardKey: meetingKey } } });
    assert.equal(row?.outcome, "acted");

    await cards.recordEngagementCardAction(helper.id, meetingKey, "hidden");
    const hidden = await cards.getYourNasiha(helper, null);
    assert.ok(!hidden.listCards.some((card) => card.key === meetingKey));
  });

  it("[AC:deced157:ac_3] [AC:deced157:ac_5] counts onboarding showings and honours Don't remind me", async () => {
    await cards.recordEngagementCardAction(asker.id, "onboarding:interests", "shown");
    await cards.recordEngagementCardAction(asker.id, "onboarding:interests", "shown");
    let row = await db.engagementCardState.findUnique({ where: { userId_cardKey: { userId: asker.id, cardKey: "onboarding:interests" } } });
    assert.equal(row?.showCount, 2);
    // "shown" is ignored for event cards.
    await cards.recordEngagementCardAction(asker.id, "next-event:x:y", "shown");
    assert.equal(await db.engagementCardState.count({ where: { userId: asker.id, cardKey: "next-event:x:y" } }), 0);

    // The asker is grandfathered (no requiresProfileOnboarding) with no interests: the interests tile applies.
    await db.engagementCardState.delete({ where: { userId_cardKey: { userId: asker.id, cardKey: "onboarding:interests" } } });
    const fresh = await cards.getYourNasiha(asker, null);
    assert.ok(fresh.listCards.some((card) => card.key === "onboarding:interests"));
    await cards.recordEngagementCardAction(asker.id, "onboarding:interests", "opted_out");
    const optedOut = await cards.getYourNasiha(asker, null);
    assert.ok(!optedOut.listCards.some((card) => card.key === "onboarding:interests"));
    row = await db.engagementCardState.findUnique({ where: { userId_cardKey: { userId: asker.id, cardKey: "onboarding:interests" } } });
    assert.equal(row?.outcome, "opted_out");
  });

  it("[AC:a10d4d96:ac_6] stamps the What's New visit at most every 30 minutes", async () => {
    const fresh = (await db.user.findUniqueOrThrow({ where: { id: helper.id } })) as Member;
    assert.equal(await cards.recordWhatsNewVisit(fresh), null);
    const stamped = (await db.user.findUniqueOrThrow({ where: { id: helper.id } })) as Member;
    assert.ok(stamped.lastWhatsNewVisitAt);
    const previous = await cards.recordWhatsNewVisit(stamped);
    assert.equal(previous?.getTime(), stamped.lastWhatsNewVisitAt!.getTime());
    const again = await db.user.findUniqueOrThrow({ where: { id: helper.id } });
    assert.equal(again.lastWhatsNewVisitAt?.getTime(), stamped.lastWhatsNewVisitAt!.getTime());
  });
});
