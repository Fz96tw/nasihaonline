// DB-backed integration test for "Open to all members" (PRD §4.6): the
// one-way switch of a published restricted event to members-only, keeping
// its invitees, RSVPs, co-hosts and guests. Run with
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
const PREFIX = "Open to members test";

describe("Open a restricted event to all members (DB-backed)", { skip }, () => {
  let db: typeof import("@/lib/db").db;
  let events: typeof import("@/lib/events-server");
  let guests: typeof import("@/lib/event-guest-invites-server");
  type User = Awaited<ReturnType<typeof db.user.create>>;
  let host: User;
  let invitee: User;
  let coHost: User;
  let outsider: User;
  let admin: User;

  const rejectsWith = (promise: Promise<unknown>, status: number) =>
    assert.rejects(promise, (error: { status?: number }) => {
      assert.equal(error.status, status);
      return true;
    });

  const member = (key: string, name: string, extra: Record<string, unknown> = {}) =>
    db.user.create({
      data: {
        clerkUserId: `test_opentomembers_${key}`,
        email: `${key}@opentomembers.test`,
        name,
        role: "member",
        tier: "active",
        profile: { create: { listInDirectory: true } },
        ...extra,
      },
    });

  /** A published, upcoming restricted event with one invitee (who has RSVP'd) and a co-host. */
  const restrictedEvent = async (title: string, extra: Record<string, unknown> = {}) => {
    const event = await db.event.create({
      data: {
        title: `${PREFIX} ${title}`,
        type: "roundtable",
        hostId: host.id,
        startsAt: new Date(Date.now() + 2 * HOUR),
        endsAt: new Date(Date.now() + 3 * HOUR),
        visibility: "invited",
        open: false,
        meetingUrl: "https://meet.example.test/open-to-members",
        publishedAt: new Date(Date.now() - 48 * HOUR),
        invitees: { create: [{ userId: invitee.id }, { userId: coHost.id }] },
        coHosts: { create: [{ userId: coHost.id }] },
        rsvps: { create: [{ userId: invitee.id, status: "going" }] },
        ...extra,
      },
    });
    return event;
  };

  const unchanged = async (eventId: string) => {
    const row = await db.event.findUniqueOrThrow({ where: { id: eventId }, select: { visibility: true, open: true } });
    assert.deepEqual(row, { visibility: "invited", open: false });
  };

  before(async () => {
    ({ db } = await import("@/lib/db"));
    events = await import("@/lib/events-server");
    guests = await import("@/lib/event-guest-invites-server");

    await db.event.deleteMany({ where: { title: { startsWith: PREFIX } } });
    await db.notification.deleteMany({ where: { recipient: { clerkUserId: { startsWith: "test_opentomembers_" } } } });
    await db.user.deleteMany({ where: { clerkUserId: { startsWith: "test_opentomembers_" } } });

    host = await member("host", "Hana Host");
    invitee = await member("invitee", "Ivy Invitee");
    coHost = await member("cohost", "Cody Cohost");
    outsider = await member("outsider", "Olly Outsider");
    admin = await member("admin", "Ada Admin", { role: "admin" });
  });

  it("[AC:b83277a4:ac_1] switches to members-only, keeps invitees, RSVPs and co-hosts, re-invites no one, and lists the event everywhere", async () => {
    const event = await restrictedEvent("switch");
    assert.equal(await events.isEventPubliclyVisible(event.id), false);

    await events.openEventToMembers(event.id, host);

    const row = await db.event.findUniqueOrThrow({
      where: { id: event.id },
      select: { visibility: true, open: true, invitees: { select: { userId: true } }, coHosts: { select: { userId: true } } },
    });
    assert.equal(row.visibility, "community");
    assert.equal(row.open, false);
    assert.deepEqual(row.invitees.map((i) => i.userId).sort(), [invitee.id, coHost.id].sort());
    assert.deepEqual(row.coHosts.map((c) => c.userId), [coHost.id]);
    assert.equal(await db.rSVP.count({ where: { eventId: event.id, userId: invitee.id, status: "going" } }), 1);
    assert.equal(
      await db.notification.count({ where: { recipientId: invitee.id, link: `/calendar/${event.id}`, type: "event_invited" } }),
      0,
      "no second invitation",
    );

    // Listed like any members-only event: signed-out visitors (Members Only, no Register), sitemap, calendar.
    const listed = (await events.getEventsForViewer(null, {})).find((e) => e.seriesId === event.id);
    assert.ok(listed);
    const { getEventAudienceBadge } = await import("@/lib/events");
    assert.equal(getEventAudienceBadge(listed).label, "Members Only");
    assert.equal(await events.isEventPubliclyVisible(event.id), true);
    const sitemap = await events.getPublicEventSitemapEntries();
    assert.ok(sitemap.some((entry) => entry.id === event.id));
  });

  it("[AC:b83277a4:ac_2] lets any member RSVP and join after the switch", async () => {
    const event = await restrictedEvent("rsvp", { meetingStartedAt: new Date() });
    assert.equal(await events.getMemberEventById(outsider.id, event.id), null, "hidden from non-invitees before");

    await events.openEventToMembers(event.id, host);

    assert.ok(await events.getMemberEventById(outsider.id, event.id), "visible to every member after");
    const rsvp = await events.rsvpToEvent(outsider, event.id);
    assert.equal(rsvp.rsvped, true);
    const status = await events.getEventMeetingStatus(event.id, outsider.id);
    assert.equal(status.meetingUrl, "https://meet.example.test/open-to-members");
  });

  it("[AC:b83277a4:ac_3] announces it to the community like a new event, minus the host and invitees, and logs the broadcast", async () => {
    const event = await restrictedEvent("announce");
    await events.openEventToMembers(event.id, admin);

    const outsiderNotes = await db.notification.findMany({
      where: { recipientId: outsider.id, link: `/calendar/${event.id}` },
      select: { type: true, message: true },
    });
    assert.deepEqual(outsiderNotes.map((n) => n.type), ["event_published"]);
    assert.match(outsiderNotes[0].message, /Hana Host scheduled a new event/);
    for (const skipped of [host, invitee, coHost]) {
      assert.equal(
        await db.notification.count({ where: { recipientId: skipped.id, link: `/calendar/${event.id}`, type: "event_published" } }),
        0,
      );
    }
    const broadcasts = await db.eventNotificationBroadcast.findMany({ where: { eventId: event.id } });
    assert.equal(broadcasts.length, 1);
    assert.equal(
      broadcasts[0].recipientCount,
      await db.notification.count({ where: { link: `/calendar/${event.id}`, type: "event_published" } }),
    );
  });

  it("[AC:b83277a4:ac_4] moves the publish date to the switch so it tops What's New", async () => {
    const event = await restrictedEvent("publish date");
    const before = Date.now();
    await events.openEventToMembers(event.id, host);
    const row = await db.event.findUniqueOrThrow({ where: { id: event.id }, select: { publishedAt: true } });
    assert.ok(row.publishedAt && row.publishedAt.getTime() >= before - 1000, "publishedAt is the switch time");
  });

  it("[AC:b83277a4:ac_5] keeps external guests: emailed links work, the link still needs approval, admitted stay in, waiting stay waiting", async () => {
    const event = await restrictedEvent("guests", { meetingStartedAt: new Date() });
    await guests.inviteGuestsByEmail(event.id, host, { emails: ["Eve Emailed <eve@opentomembers-ext.test>"] });
    const { token } = await guests.enableGuestLink(event.id, host, { regenerate: false });
    const admitted = await guests.joinViaGuestLink(event.id, token, { name: "Al Admitted", email: "al@opentomembers-ext.test" });
    await guests.approveGuest(event.id, host, admitted.registrationId!);
    const waiting = await guests.joinViaGuestLink(event.id, token, { name: "Wil Waiting", email: "wil@opentomembers-ext.test" });

    await events.openEventToMembers(event.id, host);

    const row = await db.event.findUniqueOrThrow({ where: { id: event.id }, select: { guestLinkToken: true } });
    assert.equal(row.guestLinkToken, token, "the shareable link is kept");
    assert.equal(await db.eventRegistration.count({ where: { eventId: event.id, revokedAt: { not: null } } }), 0, "nobody revoked");

    const eve = await db.eventRegistration.findFirstOrThrow({ where: { eventId: event.id, email: "eve@opentomembers-ext.test" } });
    assert.equal((await events.getEventMeetingStatus(event.id, null, eve.id)).awaitingHostApproval, false);
    assert.equal((await events.getEventMeetingStatus(event.id, null, admitted.registrationId)).awaitingHostApproval, false);
    const stillWaiting = await events.getEventMeetingStatus(event.id, null, waiting.registrationId);
    assert.equal(stillWaiting.awaitingHostApproval, true);
    assert.equal(stillWaiting.meetingUrl, null);

    // A new link guest after the switch waits too.
    const late = await guests.joinViaGuestLink(event.id, token, { name: "Lu Late", email: "lu@opentomembers-ext.test" });
    assert.equal((await events.getEventMeetingStatus(event.id, null, late.registrationId)).awaitingHostApproval, true);
  });

  it("[AC:b83277a4:ac_7] refuses Public, and refuses anything that isn't a restricted event, leaving it unchanged", async () => {
    const event = await restrictedEvent("no public");
    await rejectsWith(events.openEventToMembers(event.id, host, { open: true }), 400);
    await unchanged(event.id);

    const membersOnly = await restrictedEvent("already members-only", { visibility: "community" });
    await rejectsWith(events.openEventToMembers(membersOnly.id, host), 400);
    const publicEvent = await restrictedEvent("public", { visibility: "community", open: true });
    await rejectsWith(events.openEventToMembers(publicEvent.id, host), 400);
    assert.equal((await db.event.findUniqueOrThrow({ where: { id: publicEvent.id } })).open, true);

    // A second switch of the same event is refused too (no double announcement).
    await events.openEventToMembers(event.id, host);
    await rejectsWith(events.openEventToMembers(event.id, host), 400);
    assert.equal(await db.eventNotificationBroadcast.count({ where: { eventId: event.id } }), 1);
  });

  it("[AC:b83277a4:ac_8] refuses anyone but the host or an admin, changing nothing", async () => {
    const event = await restrictedEvent("forbidden");
    await rejectsWith(events.openEventToMembers(event.id, outsider), 403);
    await rejectsWith(events.openEventToMembers(event.id, invitee), 403);
    await rejectsWith(events.openEventToMembers(event.id, coHost), 403);
    await unchanged(event.id);
    assert.equal(await db.eventNotificationBroadcast.count({ where: { eventId: event.id } }), 0);
  });

  it("[AC:b83277a4:ac_9] refuses cancelled, ended and draft events, changing nothing", async () => {
    const cancelled = await restrictedEvent("cancelled", { cancelledAt: new Date() });
    await rejectsWith(events.openEventToMembers(cancelled.id, host), 400);
    await unchanged(cancelled.id);

    const ended = await restrictedEvent("ended", {
      startsAt: new Date(Date.now() - 6 * HOUR),
      endsAt: new Date(Date.now() - 5 * HOUR),
    });
    await rejectsWith(events.openEventToMembers(ended.id, host), 400);
    await unchanged(ended.id);

    const draft = await restrictedEvent("draft", { publishedAt: null });
    await rejectsWith(events.openEventToMembers(draft.id, host), 400);
    await unchanged(draft.id);
  });
});
