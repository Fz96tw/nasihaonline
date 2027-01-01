// DB-backed integration test for external guests on members-only events
// (PRD §4.6): emailed guests join without approval, shareable-link guests
// wait for the host, and the event itself stays members-only. Run with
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
const PREFIX = "Members-only guests test";

describe("External guests on members-only events (DB-backed)", { skip }, () => {
  let db: typeof import("@/lib/db").db;
  let events: typeof import("@/lib/events-server");
  let guests: typeof import("@/lib/event-guest-invites-server");
  type User = Awaited<ReturnType<typeof db.user.create>>;
  let host: User;
  let coHost: User;
  let admin: User;
  let outsider: User;

  const rejectsWith = (promise: Promise<unknown>, status: number) =>
    assert.rejects(promise, (error: { status?: number }) => {
      assert.equal(error.status, status);
      return true;
    });

  const member = (key: string, name: string, extra: Record<string, unknown> = {}) =>
    db.user.create({
      data: {
        clerkUserId: `test_moguest_${key}`,
        email: `${key}@moguest.test`,
        name,
        role: "member",
        tier: "active",
        profile: { create: { listInDirectory: true } },
        ...extra,
      },
    });

  /** A published members-only (community, not open) event, optionally already started. */
  const membersOnlyEvent = async (title: string, extra: Record<string, unknown> = {}) =>
    db.event.create({
      data: {
        title: `${PREFIX} ${title}`,
        type: "roundtable",
        hostId: host.id,
        startsAt: new Date(Date.now() + HOUR),
        endsAt: new Date(Date.now() + 2 * HOUR),
        visibility: "community",
        open: false,
        meetingUrl: "https://meet.example.test/members-only",
        publishedAt: new Date(),
        ...extra,
      },
    });

  /** Turns the link on and joins through it as a new visitor; returns the registration id. */
  const joinByLink = async (eventId: string, email: string, name = "Link Guest") => {
    const { token } = await guests.enableGuestLink(eventId, host, { regenerate: false });
    const joined = await guests.joinViaGuestLink(eventId, token, { name, email });
    assert.equal(joined.created, true);
    return joined.registrationId as string;
  };

  const createInput = (title: string, extra: Record<string, unknown> = {}) => ({
    title: `${PREFIX} ${title}`,
    description: null,
    type: "roundtable" as const,
    startsAt: new Date(Date.now() + 24 * HOUR).toISOString(),
    endsAt: new Date(Date.now() + 25 * HOUR).toISOString(),
    open: false,
    guestLinkEnabled: false,
    meetingUrl: "https://meet.example.test/mo-create",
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
    await db.notification.deleteMany({ where: { recipient: { clerkUserId: { startsWith: "test_moguest_" } } } });
    await db.user.deleteMany({ where: { clerkUserId: { startsWith: "test_moguest_" } } });

    host = await member("host", "Hana Host");
    coHost = await member("cohost", "Cody Cohost");
    admin = await member("admin", "Ada Admin", { role: "admin" });
    outsider = await member("outsider", "Olly Outsider");
  });

  it("[AC:d43ff4d3:ac_1] emails members-only guests a personal link that admits them without approval", async () => {
    const event = await membersOnlyEvent("emailed", { meetingStartedAt: new Date() });
    const outcomes = await guests.inviteGuestsByEmail(event.id, host, { emails: ["Emma Guest <emma@moguest-ext.test>"] });
    assert.equal(outcomes[0].status, "failed", "email isn't sent in tests, but the registration is made");

    const emma = await db.eventRegistration.findFirstOrThrow({ where: { eventId: event.id, email: "emma@moguest-ext.test" } });
    assert.equal(emma.source, "invited");

    const status = await events.getEventMeetingStatus(event.id, null, emma.id);
    assert.equal(status.awaitingHostApproval, false);
    assert.equal(status.meetingUrl, "https://meet.example.test/members-only");
    assert.equal(status.requiresCodeOfConductAgreement, true);

    // From the create form: published members-only event with guests → emailed on publish.
    const created = await events.createEvent(host.id, createInput("emailed on publish"), "publish");
    const problems = await guests.inviteExternalGuestsOnPublish(created.id, host, "pat@moguest-ext.test");
    assert.equal(problems.length, 1, "only the (skipped) email send is reported");
    assert.equal(await db.eventRegistration.count({ where: { eventId: created.id, source: "invited" } }), 1);
  });

  it("[AC:d43ff4d3:ac_2] makes shareable-link guests wait, with no meeting link, until the host, a co-host or an admin admits them", async () => {
    const event = await membersOnlyEvent("link waits", { meetingStartedAt: new Date(), livekitRoomName: `mo-guest-${Date.now()}` });
    await db.eventCoHost.create({ data: { eventId: event.id, userId: coHost.id } });

    const rid = await joinByLink(event.id, "lee@moguest-ext.test", "Lee Link");
    const waiting = await events.getEventMeetingStatus(event.id, null, rid);
    assert.equal(waiting.awaitingHostApproval, true);
    assert.equal(waiting.meetingUrl, null, "no meeting link while waiting");

    const pending = await guests.listPendingGuests(event.id, coHost);
    assert.deepEqual(pending.map((guest) => guest.id), [rid]);
    const state = await guests.getGuestLinkState(event.id, host);
    assert.equal(state.guests.find((guest) => guest.id === rid)?.pending, true);

    await guests.approveGuest(event.id, coHost, rid);
    const admitted = await events.getEventMeetingStatus(event.id, null, rid);
    assert.equal(admitted.awaitingHostApproval, false);
    assert.equal(admitted.meetingUrl, "https://meet.example.test/members-only");

    // An admin can admit too.
    const rid2 = await joinByLink(event.id, "liz@moguest-ext.test", "Liz Link");
    await guests.approveGuest(event.id, admin, rid2);
    assert.equal((await events.getEventMeetingStatus(event.id, null, rid2)).awaitingHostApproval, false);
  });

  it("[AC:d43ff4d3:ac_3] denying a waiting link guest revokes their link", async () => {
    const event = await membersOnlyEvent("deny");
    const rid = await joinByLink(event.id, "dan@moguest-ext.test", "Dan Denied");
    await guests.denyGuest(event.id, host, rid);
    const row = await db.eventRegistration.findUniqueOrThrow({ where: { id: rid } });
    assert.ok(row.revokedAt, "revoked");
    await rejectsWith(events.getEventMeetingStatus(event.id, null, rid), 403);
    assert.deepEqual(await guests.listPendingGuests(event.id, host), []);
  });

  it("[AC:d43ff4d3:ac_4] keeps a members-only draft's guest list without emailing, then invites on publish", async () => {
    const draft = await events.createEvent(host.id, createInput("draft", { externalGuests: "drew@moguest-ext.test" }), "draft");
    assert.equal((await events.getEventForEdit(draft.id))?.externalGuests, "drew@moguest-ext.test");
    assert.equal(await db.eventRegistration.count({ where: { eventId: draft.id } }), 0, "a draft invites no one");

    await events.saveEventDraft(draft.id, host, createInput("draft", { externalGuests: "drew@moguest-ext.test\nkay@moguest-ext.test" }));
    assert.equal((await events.getEventForEdit(draft.id))?.externalGuests, "drew@moguest-ext.test\nkay@moguest-ext.test");

    await events.publishEventDraft(draft.id, host, createInput("draft", { externalGuests: "drew@moguest-ext.test\nkay@moguest-ext.test" }));
    await guests.inviteExternalGuestsOnPublish(draft.id, host, "drew@moguest-ext.test\nkay@moguest-ext.test");
    assert.equal(await db.eventRegistration.count({ where: { eventId: draft.id, source: "invited" } }), 2);
    assert.equal((await events.getEventForEdit(draft.id))?.externalGuests, "", "the stored list is cleared once published");
  });

  it("[AC:d43ff4d3:ac_5] treats members-only guests like a restricted event's: reminders skip waiting link guests, attendee messages, expiry and guest naming", async () => {
    const event = await membersOnlyEvent("lifecycle", { meetingStartedAt: new Date() });
    await guests.inviteGuestsByEmail(event.id, host, { emails: ["Gia Guest <gia@moguest-ext.test>"] });
    const admittedRid = await joinByLink(event.id, "amy@moguest-ext.test", "Amy Admitted");
    await guests.approveGuest(event.id, host, admittedRid);
    await joinByLink(event.id, "wes@moguest-ext.test", "Wes Waiting");

    // Resend: emailed + admitted link guests count, the waiting one doesn't.
    const before = await db.eventNotificationBroadcast.count({ where: { eventId: event.id } });
    await events.resendEventNotifications(event.id, host);
    const broadcast = await db.eventNotificationBroadcast.findFirstOrThrow({
      where: { eventId: event.id },
      orderBy: { sentAt: "desc" },
    });
    assert.equal(await db.eventNotificationBroadcast.count({ where: { eventId: event.id } }), before + 1);
    const memberRecipients = await db.notification.count({
      where: { link: `/calendar/${event.id}`, type: "event_published" },
    });
    assert.equal(broadcast.recipientCount - memberRecipients, 2, "two guests reminded: emailed + admitted, not waiting");

    // Attendee messages: same two guests.
    const counts = await events.getEventAttendeeMessageRecipientCounts(event.id, host.id);
    assert.equal(counts.guests, 2);

    // Guest naming and Code of Conduct.
    const gia = await db.eventRegistration.findFirstOrThrow({ where: { eventId: event.id, email: "gia@moguest-ext.test" } });
    const status = await events.getEventMeetingStatus(event.id, null, gia.id);
    assert.equal(status.guestName, "Gia Guest (guest)");
    assert.equal(status.requiresCodeOfConductAgreement, true);

    // Post-event expiry.
    const ended = await membersOnlyEvent("ended", {
      startsAt: new Date(Date.now() - 6 * HOUR),
      endsAt: new Date(Date.now() - 5 * HOUR),
    });
    const stale = await db.eventRegistration.create({
      data: { eventId: ended.id, email: "old@moguest-ext.test", name: "Old Guest", source: "invited" },
    });
    await rejectsWith(events.getEventMeetingStatus(ended.id, null, stale.id), 410);

    // Cancellation reaches the guests without throwing (emails are skipped in tests).
    await events.cancelEvent(event.id, host);
    assert.ok((await db.event.findUniqueOrThrow({ where: { id: event.id } })).cancelledAt);
  });

  it("[AC:d43ff4d3:ac_6] a members-only event with guests stays members-only: listed without registration, public register refused", async () => {
    const event = await membersOnlyEvent("listing");
    await guests.inviteGuestsByEmail(event.id, host, { emails: ["lu@moguest-ext.test"] });

    const listed = (await events.getEventsForViewer(null, {})).find((row) => row.seriesId === event.id);
    assert.ok(listed, "listed for signed-out visitors");
    assert.equal(listed.open, false);
    const { getEventAudienceBadge } = await import("@/lib/events");
    assert.equal(getEventAudienceBadge(listed).label, "Members Only");

    await rejectsWith(events.registerForEvent(event.id, { email: "walkin@moguest-ext.test", name: "Walk In" }), 400);
    // A signed-out visitor without a guest registration is sent to sign in.
    await rejectsWith(events.getEventMeetingStatus(event.id, null, null), 403);
  });

  it("[AC:d43ff4d3:ac_7] public events still admit link guests directly, and restricted events still make them wait", async () => {
    const publicEvent = await membersOnlyEvent("public", { open: true, meetingStartedAt: new Date() });
    const publicRid = await joinByLink(publicEvent.id, "pam@moguest-ext.test", "Pam Public");
    assert.equal((await events.getEventMeetingStatus(publicEvent.id, null, publicRid)).awaitingHostApproval, false);
    assert.deepEqual(await guests.listPendingGuests(publicEvent.id, host), []);

    const restricted = await membersOnlyEvent("restricted", { visibility: "invited", meetingStartedAt: new Date() });
    const restrictedRid = await joinByLink(restricted.id, "rae@moguest-ext.test", "Rae Restricted");
    assert.equal((await events.getEventMeetingStatus(restricted.id, null, restrictedRid)).awaitingHostApproval, true);
  });

  it("[AC:d43ff4d3:ac_8] refuses guest invitations and link changes from anyone but the host or an admin", async () => {
    const event = await membersOnlyEvent("forbidden invite");
    await rejectsWith(guests.inviteGuestsByEmail(event.id, outsider, { emails: ["x@moguest-ext.test"] }), 403);
    await rejectsWith(guests.enableGuestLink(event.id, outsider, { regenerate: false }), 403);
    await rejectsWith(guests.disableGuestLink(event.id, coHost), 403);
    assert.equal(await db.eventRegistration.count({ where: { eventId: event.id } }), 0);
    assert.equal((await db.event.findUniqueOrThrow({ where: { id: event.id } })).guestLinkToken, null);

    // An admin may.
    await guests.enableGuestLink(event.id, admin, { regenerate: false });
    assert.ok((await db.event.findUniqueOrThrow({ where: { id: event.id } })).guestLinkToken);
  });

  it("[AC:d43ff4d3:ac_9] refuses admitting or denying a waiting guest by anyone but the host, a co-host or an admin", async () => {
    const event = await membersOnlyEvent("forbidden approve");
    const rid = await joinByLink(event.id, "val@moguest-ext.test", "Val Waiting");
    await rejectsWith(guests.approveGuest(event.id, outsider, rid), 403);
    await rejectsWith(guests.denyGuest(event.id, outsider, rid), 403);
    await rejectsWith(guests.listPendingGuests(event.id, outsider), 403);
    const row = await db.eventRegistration.findUniqueOrThrow({ where: { id: rid } });
    assert.equal(row.approvedAt, null);
    assert.equal(row.revokedAt, null);
  });

  it("[AC:d43ff4d3:ac_10] refuses a turned-off or regenerated link, and links on cancelled or ended members-only events", async () => {
    const event = await membersOnlyEvent("link lifecycle");
    const { token } = await guests.enableGuestLink(event.id, host, { regenerate: false });
    const { token: rotated } = await guests.enableGuestLink(event.id, host, { regenerate: true });
    await rejectsWith(guests.joinViaGuestLink(event.id, token, { name: "Old", email: "old-link@moguest-ext.test" }), 404);

    await guests.disableGuestLink(event.id, host);
    await rejectsWith(guests.joinViaGuestLink(event.id, rotated, { name: "Off", email: "off@moguest-ext.test" }), 404);

    const cancelled = await membersOnlyEvent("cancelled link");
    const { token: cancelledToken } = await guests.enableGuestLink(cancelled.id, host, { regenerate: false });
    await db.event.update({ where: { id: cancelled.id }, data: { cancelledAt: new Date() } });
    await rejectsWith(guests.joinViaGuestLink(cancelled.id, cancelledToken, { name: "C", email: "c@moguest-ext.test" }), 404);

    const ended = await membersOnlyEvent("ended link");
    const { token: endedToken } = await guests.enableGuestLink(ended.id, host, { regenerate: false });
    await db.event.update({
      where: { id: ended.id },
      data: { startsAt: new Date(Date.now() - 6 * HOUR), endsAt: new Date(Date.now() - 5 * HOUR) },
    });
    await rejectsWith(guests.joinViaGuestLink(ended.id, endedToken, { name: "E", email: "e@moguest-ext.test" }), 404);
  });
});
