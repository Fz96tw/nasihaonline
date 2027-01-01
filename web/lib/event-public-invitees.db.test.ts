// DB-backed integration test for invited members on public and members-only
// events (PRD §4.6): an invite list on a `visibility: community` event,
// seeded at creation (or in a draft), edited afterwards, and kept apart from
// the community "new event" broadcast. Run with
//   REFLECTION_TEST_DATABASE_URL=postgresql://…/some_scratch_db npm run test:db
// against a migrated, otherwise-disposable database (same variable and
// "scratch"/"test" name guard as the other *.db.test.ts suites).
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

const HOUR = 60 * 60 * 1000;
const PREFIX = "Public invitees test";

describe("Invited members on public events (DB-backed)", { skip }, () => {
  let db: typeof import("@/lib/db").db;
  let events: typeof import("@/lib/events-server");
  let guests: typeof import("@/lib/event-guest-invites-server");
  type User = Awaited<ReturnType<typeof db.user.create>>;
  let host: User;
  let alice: User;
  let bob: User;
  let carol: User;
  let outsider: User;
  let coHost: User;
  let unlisted: User;
  let friend: User;
  let admin: User;

  const rejectsWith = (promise: Promise<unknown>, status: number) =>
    assert.rejects(promise, (error: { status?: number }) => {
      assert.equal(error.status, status);
      return true;
    });

  const member = (key: string, name: string, extra: Record<string, unknown> = {}) =>
    db.user.create({
      data: {
        clerkUserId: `test_pubinv_${key}`,
        email: `${key}@pubinv.test`,
        name,
        role: "member",
        tier: "active",
        profile: { create: { listInDirectory: true } },
        ...extra,
      },
    });

  const notificationsFor = (userId: string, eventId: string) =>
    db.notification.findMany({
      where: { recipientId: userId, link: `/calendar/${eventId}` },
      select: { type: true, message: true },
    });

  /** createEvent input for a public (`open`) or members-only event with the given invite list. */
  const input = (title: string, extra: Record<string, unknown> = {}) => ({
    title: `${PREFIX} ${title}`,
    description: null,
    type: "roundtable" as const,
    startsAt: new Date(Date.now() + 24 * HOUR).toISOString(),
    endsAt: new Date(Date.now() + 25 * HOUR).toISOString(),
    open: true,
    guestLinkEnabled: false,
    meetingUrl: "https://meet.example.test/pubinv",
    deidentificationConfirmed: false,
    timezone: "UTC",
    heroImage: null,
    visibility: "community" as const,
    invitedUserIds: [] as string[],
    externalGuests: "",
    coHostUserIds: [] as string[],
    communityIds: [] as string[],
    categoryIds: [] as string[],
    meetLinkSource: "manual" as const,
    meetingOrganizerMessage: null,
    meetingOrganizerMessageImage: null,
    recurrence: null,
    ...extra,
  });

  before(async () => {
    ({ db } = await import("@/lib/db"));
    events = await import("@/lib/events-server");
    guests = await import("@/lib/event-guest-invites-server");

    await db.event.deleteMany({ where: { title: { startsWith: PREFIX } } });
    await db.notification.deleteMany({ where: { recipient: { clerkUserId: { startsWith: "test_pubinv_" } } } });
    await db.user.deleteMany({ where: { clerkUserId: { startsWith: "test_pubinv_" } } });

    host = await member("host", "Hana Host");
    alice = await member("alice", "Alice Invitee");
    bob = await member("bob", "Bob Invitee");
    carol = await member("carol", "Carol Invitee");
    outsider = await member("outsider", "Olly Outsider");
    coHost = await member("cohost", "Cody Cohost");
    admin = await member("admin", "Ada Admin", { role: "admin" });
    unlisted = await member("unlisted", "Una Unlisted", { profile: { create: { listInDirectory: false } } });
    friend = await member("friend", "Fred Friend", { tier: "friend" });
  });

  it("[AC:3bc51d94:ac_1] saves a public or members-only event's invited members and lists the event for everyone", async () => {
    const open = await events.createEvent(host.id, input("open", { invitedUserIds: [alice.id, bob.id] }), "publish");
    const membersOnly = await events.createEvent(
      host.id,
      input("members only", { open: false, invitedUserIds: [carol.id] }),
      "publish",
    );

    const invitees = await db.eventInvitee.findMany({ where: { eventId: open.id }, select: { userId: true } });
    assert.deepEqual(invitees.map((row) => row.userId).sort(), [alice.id, bob.id].sort());
    assert.equal(await db.eventInvitee.count({ where: { eventId: membersOnly.id, userId: carol.id } }), 1);

    const stored = await db.event.findUniqueOrThrow({ where: { id: open.id }, select: { visibility: true, open: true } });
    assert.deepEqual(stored, { visibility: "community", open: true });

    // Signed-out visitors and members who aren't invited both see it, like any public event.
    const anonymous = await events.getEventsForViewer(null, {});
    assert.ok(anonymous.some((event) => event.seriesId === open.id));
    assert.ok(anonymous.some((event) => event.seriesId === membersOnly.id));
    const forOutsider = await events.getEventsForViewer(outsider.id, {});
    assert.ok(forOutsider.some((event) => event.seriesId === open.id));
    assert.equal(await events.isEventPubliclyVisible(open.id), true);
  });

  it("[AC:3bc51d94:ac_2] sends invitees the RSVP invitation instead of the new-event broadcast", async () => {
    const event = await events.createEvent(host.id, input("publish notices", { invitedUserIds: [alice.id] }), "publish");

    const aliceNotes = await notificationsFor(alice.id, event.id);
    assert.deepEqual(
      aliceNotes.map((note) => note.type),
      ["event_invited"],
      "the invitee gets exactly one notification: the invitation",
    );
    assert.match(aliceNotes[0].message, /requested your attendance.*Please RSVP/);

    const outsiderNotes = await notificationsFor(outsider.id, event.id);
    assert.deepEqual(outsiderNotes.map((note) => note.type), ["event_published"]);

    const broadcast = await db.eventNotificationBroadcast.findFirstOrThrow({ where: { eventId: event.id } });
    const recipients = await db.notification.count({
      where: { link: `/calendar/${event.id}`, type: "event_published" },
    });
    assert.equal(broadcast.recipientCount, recipients, "the logged broadcast count excludes the invitee");
  });

  it("[AC:3bc51d94:ac_3] lets anyone RSVP or register, and gives invitees no join-without-RSVP access", async () => {
    const event = await events.createEvent(host.id, input("rsvp", { invitedUserIds: [alice.id] }), "publish");

    // An invitee who hasn't RSVP'd is asked to RSVP for the joining details, like anyone else.
    await rejectsWith(events.getEventMeetingStatus(event.id, alice.id), 403);

    const outsiderRsvp = await events.rsvpToEvent(outsider, event.id);
    assert.equal(outsiderRsvp.rsvped, true);
    const aliceRsvp = await events.rsvpToEvent(alice, event.id);
    assert.equal(aliceRsvp.rsvped, true);

    const registration = await events.registerForEvent(event.id, { email: "visitor@pubinv.test", name: "Vi Visitor" });
    assert.equal(registration.created, true);
  });

  it("[AC:3bc51d94:ac_4] shows RSVP status, lets the host, a co-host and an admin edit the list, and resend nudges only non-RSVP'd invitees", async () => {
    const event = await events.createEvent(host.id, input("manage", { invitedUserIds: [alice.id, bob.id] }), "publish");
    await db.eventCoHost.create({ data: { eventId: event.id, userId: coHost.id } });
    await events.rsvpToEvent(alice, event.id);

    const roster = await events.getEventRoster(event.id);
    const status = Object.fromEntries(roster.map((row) => [row.userId, row.status]));
    assert.deepEqual(status, { [alice.id]: "going", [bob.id]: "pending" });

    assert.deepEqual(await events.updateEventInvitees(event.id, coHost, { addUserIds: [carol.id], removeUserIds: [] }), {
      added: 1,
      removed: 0,
    });
    assert.deepEqual(await events.updateEventInvitees(event.id, admin, { addUserIds: [], removeUserIds: [carol.id] }), {
      added: 0,
      removed: 1,
    });

    // Removing an RSVP'd invitee from a public event keeps their RSVP — the event is still open to them.
    await events.updateEventInvitees(event.id, host, { addUserIds: [], removeUserIds: [alice.id] });
    assert.equal(await db.rSVP.count({ where: { eventId: event.id, userId: alice.id, status: "going" } }), 1);
    const withdrawn = await db.notification.findFirstOrThrow({
      where: { recipientId: alice.id, type: "event_removed", link: `/calendar/${event.id}` },
    });
    assert.match(withdrawn.message, /invitation .* was withdrawn/);

    // Re-invite Alice (already going) so resend has one RSVP'd and one pending invitee.
    await events.updateEventInvitees(event.id, host, { addUserIds: [alice.id], removeUserIds: [] });
    await db.notification.deleteMany({ where: { link: `/calendar/${event.id}` } });

    await events.resendEventNotifications(event.id, host);
    const bobNotes = await notificationsFor(bob.id, event.id);
    assert.deepEqual(bobNotes.map((note) => note.type), ["event_invited"]);
    assert.match(bobNotes[0].message, /please RSVP/);
    assert.deepEqual(await notificationsFor(alice.id, event.id), [], "an invitee who already RSVP'd isn't nudged");
    assert.deepEqual((await notificationsFor(outsider.id, event.id)).map((note) => note.type), ["event_published"]);
  });

  it("[AC:3bc51d94:ac_5] keeps a public draft's invited members and invites them on publish", async () => {
    const draft = await events.createEvent(host.id, input("draft", { invitedUserIds: [bob.id] }), "draft");
    assert.equal(await db.eventInvitee.count({ where: { eventId: draft.id, userId: bob.id } }), 1);
    assert.deepEqual((await events.getEventForEdit(draft.id))?.invitedUserIds, [bob.id]);
    assert.deepEqual(await notificationsFor(bob.id, draft.id), [], "a draft notifies no one");

    await events.saveEventDraft(draft.id, host, input("draft", { invitedUserIds: [bob.id, carol.id] }));
    assert.equal(await db.eventInvitee.count({ where: { eventId: draft.id } }), 2);

    await events.publishEventDraft(draft.id, host, input("draft", { invitedUserIds: [bob.id, carol.id] }));
    assert.deepEqual((await notificationsFor(bob.id, draft.id)).map((note) => note.type), ["event_invited"]);
    assert.deepEqual((await notificationsFor(carol.id, draft.id)).map((note) => note.type), ["event_invited"]);
    assert.deepEqual((await notificationsFor(outsider.id, draft.id)).map((note) => note.type), ["event_published"]);
  });

  it("[AC:3bc51d94:ac_6] adds a member's email address to a public event's invited members instead of as a guest", async () => {
    const event = await events.createEvent(host.id, input("guest box"), "publish");
    const outcomes = await guests.inviteGuestsByEmail(event.id, host, {
      emails: [bob.email, "stranger@guest-pubinv.test"],
    });
    const byEmail = Object.fromEntries(outcomes.map((outcome) => [outcome.email, outcome.status]));
    assert.equal(byEmail[bob.email], "member_invited");
    assert.equal(await db.eventInvitee.count({ where: { eventId: event.id, userId: bob.id } }), 1);
    assert.equal(await db.eventRegistration.count({ where: { eventId: event.id, email: bob.email } }), 0);
    assert.equal(
      await db.eventRegistration.count({ where: { eventId: event.id, email: "stranger@guest-pubinv.test" } }),
      1,
      "a non-member address is still a guest",
    );
  });

  it("[AC:3bc51d94:ac_7] refuses invite-list edits from anyone but the host, a co-host or an admin", async () => {
    const event = await events.createEvent(host.id, input("forbidden", { invitedUserIds: [alice.id] }), "publish");

    await rejectsWith(events.updateEventInvitees(event.id, outsider, { addUserIds: [bob.id], removeUserIds: [] }), 403);
    await rejectsWith(events.updateEventInvitees(event.id, bob, { addUserIds: [], removeUserIds: [alice.id] }), 403);

    const invitees = await db.eventInvitee.findMany({ where: { eventId: event.id }, select: { userId: true } });
    assert.deepEqual(invitees.map((row) => row.userId), [alice.id], "nothing changed");
  });

  it("[AC:3bc51d94:ac_14] silently drops ineligible invitees and the host", async () => {
    const event = await events.createEvent(
      host.id,
      input("eligibility", { invitedUserIds: [alice.id, unlisted.id, friend.id, host.id] }),
      "publish",
    );
    const invitees = await db.eventInvitee.findMany({ where: { eventId: event.id }, select: { userId: true } });
    assert.deepEqual(invitees.map((row) => row.userId), [alice.id]);

    const result = await events.updateEventInvitees(event.id, host, {
      addUserIds: [unlisted.id, friend.id, host.id],
      removeUserIds: [],
    });
    assert.deepEqual(result, { added: 0, removed: 0 });

    // Co-hosts aren't folded into a public event's invite list (they are on a restricted one).
    const withCoHost = await events.createEvent(
      host.id,
      input("co-host not invited", { coHostUserIds: [coHost.id], meetLinkSource: "manual" }),
      "publish",
    );
    assert.equal(await db.eventInvitee.count({ where: { eventId: withCoHost.id } }), 0);
  });

  it("[AC:3bc51d94:ac_9] rejects adding invitees to a cancelled public event and shares an ended one without an RSVP ask", async () => {
    const cancelled = await events.createEvent(host.id, input("cancelled"), "publish");
    await db.event.update({ where: { id: cancelled.id }, data: { cancelledAt: new Date() } });
    await rejectsWith(events.updateEventInvitees(cancelled.id, host, { addUserIds: [alice.id], removeUserIds: [] }), 409);
    assert.equal(await db.eventInvitee.count({ where: { eventId: cancelled.id } }), 0);

    const ended = await db.event.create({
      data: {
        title: `${PREFIX} ended`,
        type: "roundtable",
        hostId: host.id,
        startsAt: new Date(Date.now() - 3 * HOUR),
        endsAt: new Date(Date.now() - 2 * HOUR),
        visibility: "community",
        open: true,
        publishedAt: new Date(Date.now() - 4 * HOUR),
      },
    });
    assert.deepEqual(await events.updateEventInvitees(ended.id, host, { addUserIds: [carol.id], removeUserIds: [] }), {
      added: 1,
      removed: 0,
    });
    const shared = await notificationsFor(carol.id, ended.id);
    assert.equal(shared.length, 1);
    assert.match(shared[0].message, /shared the past event/);
  });
});
