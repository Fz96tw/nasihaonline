// DB-backed guard tests for project-wide Planwright invariants about events:
// meeting-links-private and drafts-no-side-effects. The source-level guards
// are in lib/project-rules.test.ts. Run with
//   REFLECTION_TEST_DATABASE_URL=postgresql://…/some_scratch_db npm run test:db
// against a migrated, otherwise-disposable database (same variable and
// "scratch"/"test" name guard as the other *.db.test.ts suites). Emails are
// not sent (RESEND_API_KEY unset).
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

const MINUTE = 60 * 1000;

describe("Project rules: events (DB-backed)", { skip }, () => {
  let db: typeof import("@/lib/db").db;
  let events: typeof import("@/lib/events-server");
  type User = Awaited<ReturnType<typeof db.user.create>>;
  const suffix = `${Date.now()}`;
  const prefix = `test_project_rules_${suffix}`;
  const title = `Project rules test ${suffix}`;
  const users: Record<"host" | "outsider" | "goer" | "invitee", User> = {} as never;

  // Secrets that must never show up where the viewer can't join.
  const PUBLIC_URL = `https://meet.example.test/public-${suffix}`;
  const PUBLIC_ROOM = `room-public-${suffix}`;
  const INVITED_URL = `https://meet.example.test/invited-${suffix}`;
  const INVITED_ROOM = `room-invited-${suffix}`;
  const SECRETS = [PUBLIC_URL, PUBLIC_ROOM, INVITED_URL, INVITED_ROOM];
  let publicId: string;
  let invitedId: string;

  const leaks = (label: string, value: unknown) => {
    const json = JSON.stringify(value) ?? "";
    for (const secret of SECRETS) assert.ok(!json.includes(secret), `${label} exposes ${secret}`);
  };

  before(async () => {
    ({ db } = await import("@/lib/db"));
    events = await import("@/lib/events-server");
    for (const key of ["host", "outsider", "goer", "invitee"] as const) {
      users[key] = await db.user.create({
        data: {
          clerkUserId: `${prefix}_${key}`,
          email: `${prefix}_${key}@rules.test`,
          name: `Rules ${key}`,
          role: "member",
          tier: "active",
          profile: { create: { followsAllCommunities: true, listInDirectory: true } },
        },
      });
    }
    const startsAt = new Date(Date.now() + 5 * MINUTE);
    const endsAt = new Date(Date.now() + 65 * MINUTE);
    const common = { type: "roundtable" as const, hostId: users.host.id, startsAt, endsAt, publishedAt: new Date() };
    publicId = (
      await db.event.create({
        data: { ...common, title: `${title} public`, visibility: "community", open: true, meetingUrl: PUBLIC_URL, livekitRoomName: PUBLIC_ROOM },
      })
    ).id;
    invitedId = (
      await db.event.create({
        data: {
          ...common,
          title: `${title} invited`,
          visibility: "invited",
          meetingUrl: INVITED_URL,
          livekitRoomName: INVITED_ROOM,
          invitees: { create: { userId: users.invitee.id } },
        },
      })
    ).id;
    await db.rSVP.create({ data: { eventId: publicId, userId: users.goer.id, status: "going" } });
  });

  after(async () => {
    const ids = Object.values(users).map((user) => user.id);
    await db.notification.deleteMany({ where: { recipientId: { in: ids } } });
    await db.event.deleteMany({ where: { title: { startsWith: title } } });
    await db.user.deleteMany({ where: { id: { in: ids } } });
    const { redis } = await import("@/lib/redis");
    await redis.quit().catch(() => {});
    await db.$disconnect();
  });

  it("[INV:meeting-links-private] signed-out visitors never get a meeting link or room name", async () => {
    leaks("getPublicUpcomingEvents", await events.getPublicUpcomingEvents());
    leaks("getPublicEventById", await events.getPublicEventById(publicId));
    assert.equal(await events.getPublicEventById(invitedId), null);
    leaks("getPublicReminderEvents", await events.getPublicReminderEvents());
    leaks("getEventsForViewer(null)", await events.getEventsForViewer(null));
  });

  it("[INV:meeting-links-private] members who haven't RSVP'd (or weren't invited) never get a meeting link or room name", async () => {
    for (const key of ["outsider", "invitee"] as const) {
      const user = users[key];
      leaks(`${key}: getEventsForViewer`, await events.getEventsForViewer(user.id));
      leaks(`${key}: getMemberEvents`, await events.getMemberEvents(user.id));
      leaks(`${key}: getMemberEventById(public)`, await events.getMemberEventById(user.id, publicId));
      leaks(`${key}: getMemberEventById(invited)`, await events.getMemberEventById(user.id, invitedId));
      leaks(`${key}: getWeekStripEvents`, await events.getWeekStripEvents(user.id));
      leaks(`${key}: getDashboardUpcomingEvents`, await events.getDashboardUpcomingEvents(user.id, 50));
      leaks(`${key}: getReminderEventsForUser`, await events.getReminderEventsForUser(user.id));
      leaks(`${key}: getLiveEventsForMember`, await events.getLiveEventsForMember(user));
      leaks(`${key}: getUpcomingEventsForMember`, await events.getUpcomingEventsForMember(user));
    }
    assert.equal(await events.getMemberEventById(users.outsider.id, invitedId), null, "an uninvited member can't open an invite-only event");

    // The same calls do hand the link to people who can join, so the checks above can see a leak.
    assert.equal((await events.getMemberEventById(users.goer.id, publicId))?.meetingUrl, PUBLIC_URL);
    assert.equal((await events.getMemberEventById(users.host.id, invitedId))?.meetingUrl, INVITED_URL);
  });

  it("[INV:drafts-no-side-effects] an event draft notifies no invitee, invites no guest, and is seen only by its host", async () => {
    const notificationsBefore = await db.notification.count({ where: { recipientId: users.invitee.id } });
    const input = {
      title: `${title} draft`,
      description: null,
      type: "roundtable" as const,
      startsAt: new Date(Date.now() + 24 * 60 * MINUTE).toISOString(),
      endsAt: null,
      open: false,
      guestLinkEnabled: false,
      meetingUrl: `https://meet.example.test/draft-${suffix}`,
      deidentificationConfirmed: false,
      timezone: "UTC",
      heroImage: null,
      visibility: "invited" as const,
      invitedUserIds: [users.invitee.id],
      externalGuests: "Sam Guest <sam@rules.test>",
      coHostUserIds: [],
      communityIds: [],
      categoryIds: [],
      meetLinkSource: "manual" as const,
      meetingOrganizerMessage: null,
      meetingOrganizerMessageImage: null,
      recurrence: null,
    };
    const draft = await events.createEvent(users.host.id, input, "draft");

    const stored = await db.event.findUniqueOrThrow({ where: { id: draft.id } });
    assert.equal(stored.publishedAt, null);
    assert.equal(stored.livekitRoomName, null, "a draft gets no meeting room");
    assert.equal(await db.notification.count({ where: { recipientId: users.invitee.id } }), notificationsBefore);
    assert.equal(await db.eventRegistration.count({ where: { eventId: draft.id } }), 0);
    assert.equal(await events.getMemberEventById(users.invitee.id, draft.id), null);
    assert.equal((await events.getEventsForViewer(users.invitee.id)).some((event) => event.id === draft.id), false);
    assert.equal((await events.getPublicUpcomingEvents()).some((event) => event.id === draft.id), false);

    // Publishing it is what notifies, so the check above would have seen a draft that did.
    await events.publishEventDraft(draft.id, users.host, { ...input, externalGuests: "" });
    assert.ok((await db.notification.count({ where: { recipientId: users.invitee.id } })) > notificationsBefore);
  });
});
