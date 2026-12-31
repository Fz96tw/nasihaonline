// DB-backed test: Friend → full-tier upgrade requests (PRD §3.5) — a Friend
// submits one (prefilled from their profile), it sits in the applications
// queue marked as an upgrade, and an admin's approve/reject changes the
// existing account in place and tells the member by bell and email.
// Same safety rules as the other .db.test.ts files: runs only against a
// scratch/test database, e.g.
//   REFLECTION_TEST_DATABASE_URL=postgresql://…/some_scratch_db npm run test:db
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
  // With no Resend key, sendTierUpgradeDecisionEmail logs each skipped
  // recipient — that log line is how this test observes who was emailed.
  delete process.env.RESEND_API_KEY;
}

describe("Friend tier-upgrade requests (DB-backed)", { skip }, () => {
  let db: typeof import("@/lib/db").db;
  let mod: typeof import("@/lib/tier-upgrade-server");
  let INBOX_TIERS: typeof import("@/lib/members").INBOX_TIERS;

  const suffix = Date.now();
  const emailedTo: string[] = [];
  const clerkCalls: Array<{ clerkUserId: string; tier: string | null }> = [];
  const originalWarn = console.warn;
  let admin: Awaited<ReturnType<typeof makeUser>>;

  const makeUser = (key: string, role: "admin" | "member", tier: "friend" | "active" | null) =>
    db.user.create({
      data: {
        clerkUserId: `test_upgrade_${key}_${suffix}`,
        email: `upgrade-${key}-${suffix}@example.test`,
        name: `Test ${key} Person`,
        role,
        tier,
      },
    });

  const input = (overrides: Partial<import("@/lib/validation/tier-upgrade").TierUpgradeRequestValues> = {}) => ({
    requestedTier: "associate" as const,
    firstName: "Test",
    lastName: "Person",
    professionalTitle: "Engineer",
    linkedinUrl: "",
    countryRegion: "Canada",
    expertiseToShare: "",
    whyJoin: "I'd like to message members.",
    ...overrides,
  });

  const fakeClerk = async (clerkUserId: string, _role: unknown, tier: string | null) => {
    clerkCalls.push({ clerkUserId, tier });
  };

  before(async () => {
    ({ db } = await import("@/lib/db"));
    mod = await import("@/lib/tier-upgrade-server");
    ({ INBOX_TIERS } = await import("@/lib/members"));
    admin = await makeUser("admin", "admin", null);
    console.warn = (...args: unknown[]) => {
      const match = String(args[0]).match(/skipping tier upgrade decision email to (\S+)/);
      if (match) emailedTo.push(match[1]);
      else originalWarn(...args);
    };
  });

  after(async () => {
    console.warn = originalWarn;
    await db?.$disconnect();
  });

  it("[AC:3eadd16d:ac_1] a Friend's form is prefilled from their profile and submitting creates an upgrade request", async () => {
    const friend = await makeUser("prefill", "member", "friend");
    await db.profile.create({
      data: {
        userId: friend.id,
        titleSpecialty: "Nurse Practitioner",
        linkedinUrl: "https://example.test/in/friend",
        countryRegion: "Kenya",
        expertiseAreas: ["Triage", "Wound care"],
      },
    });

    const defaults = await mod.getTierUpgradeFormDefaults(friend);
    assert.equal(defaults.firstName, "Test");
    assert.equal(defaults.lastName, "prefill Person");
    assert.equal(defaults.professionalTitle, "Nurse Practitioner");
    assert.equal(defaults.linkedinUrl, "https://example.test/in/friend");
    assert.equal(defaults.countryRegion, "Kenya");
    assert.equal(defaults.expertiseToShare, "Triage, Wound care");

    for (const requestedTier of ["associate", "student", "active"] as const) {
      const other = await makeUser(`tier_${requestedTier}`, "member", "friend");
      const application = await mod.submitTierUpgradeRequest(other, input({ requestedTier }));
      assert.equal(application.requestedTier, requestedTier);
      assert.equal(application.upgradeFromUserId, other.id);
      assert.equal(application.email, other.email, "email comes from the account");
      assert.equal(application.status, "submitted");
    }
  });

  it("[AC:3eadd16d:ac_2] the request is a pending application in the admin queue, linked to the existing Friend account", async () => {
    const friend = await makeUser("queue", "member", "friend");
    const application = await mod.submitTierUpgradeRequest(friend, input());
    const queued = await db.membershipApplication.findFirstOrThrow({
      where: { id: application.id, status: { in: ["submitted", "under_review"] } },
      include: { upgradeFrom: { select: { id: true, tier: true } } },
    });
    assert.equal(queued.upgradeFrom?.id, friend.id);
    assert.equal(queued.upgradeFrom?.tier, "friend");
  });

  it("[AC:3eadd16d:ac_3] approving changes the existing account's tier (no new account) and gives Inbox access", async () => {
    const friend = await makeUser("approve", "member", "friend");
    const application = await mod.submitTierUpgradeRequest(friend, input({ requestedTier: "student" }));
    const usersBefore = await db.user.count();

    const approved = await mod.approveTierUpgrade(admin, application, "student", fakeClerk);

    assert.equal(approved.status, "approved");
    assert.equal(approved.assignedTier, "student");
    assert.equal(await db.user.count(), usersBefore, "no new account");
    const member = await db.user.findUniqueOrThrow({ where: { id: friend.id } });
    assert.equal(member.tier, "student");
    assert.ok(member.tier && INBOX_TIERS.includes(member.tier), "now has Inbox access");
    assert.deepEqual(clerkCalls.at(-1), { clerkUserId: friend.clerkUserId, tier: "student" });
    const history = await db.tierHistory.findFirstOrThrow({ where: { userId: friend.id } });
    assert.equal(history.fromTier, "friend");
    assert.equal(history.toTier, "student");
    assert.equal(approved.lastInvitedAt, null, "no invite was sent");
  });

  it("[AC:3eadd16d:ac_4] rejecting leaves the member a Friend, and both outcomes notify by bell and email", async () => {
    const rejectedFriend = await makeUser("reject", "member", "friend");
    const rejectedApp = await mod.submitTierUpgradeRequest(rejectedFriend, input());
    const rejected = await mod.rejectTierUpgrade(admin, rejectedApp, "Not yet", true);
    assert.equal(rejected.status, "rejected");
    const stillFriend = await db.user.findUniqueOrThrow({ where: { id: rejectedFriend.id } });
    assert.equal(stillFriend.tier, "friend");

    const approvedFriend = await makeUser("notify", "member", "friend");
    const approvedApp = await mod.submitTierUpgradeRequest(approvedFriend, input());
    await mod.approveTierUpgrade(admin, approvedApp, "associate", fakeClerk);

    for (const member of [rejectedFriend, approvedFriend]) {
      const bell = await db.notification.findMany({ where: { recipientId: member.id, type: "tier_upgrade_decision" } });
      assert.equal(bell.length, 1, `one bell notification for ${member.email}`);
      assert.ok(emailedTo.includes(member.email), `emailed ${member.email}`);
    }
  });

  it("[AC:3eadd16d:ac_6] a second request while one is pending is refused as under review", async () => {
    const friend = await makeUser("twice", "member", "friend");
    await mod.submitTierUpgradeRequest(friend, input());
    await assert.rejects(
      () => mod.submitTierUpgradeRequest(friend, input({ requestedTier: "active" })),
      (error: unknown) => error instanceof mod.TierUpgradeError && error.status === 409 && /under review/.test(error.message),
    );
    assert.equal(await db.membershipApplication.count({ where: { upgradeFromUserId: friend.id } }), 1);
    assert.ok(await mod.getPendingTierUpgrade(friend.id), "the page can show the pending request");
  });

  it("[AC:3eadd16d:ac_7] a non-Friend member is refused with 403 and no application is created", async () => {
    const active = await makeUser("active", "member", "active");
    await assert.rejects(
      () => mod.submitTierUpgradeRequest(active, input()),
      (error: unknown) => error instanceof mod.TierUpgradeError && error.status === 403,
    );
    assert.equal(await db.membershipApplication.count({ where: { email: active.email } }), 0);
  });
});
