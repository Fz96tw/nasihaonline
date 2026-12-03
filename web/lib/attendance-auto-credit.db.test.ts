// DB-backed integration test for automatic Nasiha Conference attendance
// credit (autoCreditMeetingAttendance / autoCreditFinishedRoom) and the
// host's remove/restore on top of it. Run with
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

const MIN = 60 * 1000;

describe("Automatic meeting attendance credit (DB-backed)", { skip }, () => {
  let db: typeof import("@/lib/db").db;
  let attendance: typeof import("@/lib/attendance-server");
  type User = Awaited<ReturnType<typeof db.user.create>>;
  let host: User;
  let stayer: User;
  let dropIn: User;
  let rejoiner: User;
  let coHost: User;
  let eventId: string;
  let futureEventId: string;
  let oneOnOneId: string;
  const roomName = "test-autocredit-room";
  const startsAt = new Date(Date.now() - 90 * MIN);

  const member = (key: string, name: string) =>
    db.user.create({
      data: {
        clerkUserId: `test_autocredit_${key}`,
        email: `${key}@autocredit.test`,
        name,
        role: "member",
        tier: "active",
        profile: { create: { listInDirectory: true } },
      },
    });

  const presence = (userId: string, sid: string, from: number, to: number, event = eventId, occurrence = startsAt) =>
    db.meetingPresence.create({
      data: {
        eventId: event,
        userId,
        occurrenceDate: occurrence,
        participantSid: `test_autocredit_${sid}`,
        joinedAt: new Date(startsAt.getTime() + from * MIN),
        leftAt: new Date(startsAt.getTime() + to * MIN),
      },
    });

  const confirmedHours = async (userId: string) => {
    const rows = await db.contributionLedger.findMany({ where: { userId, status: "confirmed" }, select: { hours: true } });
    return rows.reduce((sum, row) => sum + row.hours.toNumber(), 0);
  };

  before(async () => {
    ({ db } = await import("@/lib/db"));
    attendance = await import("@/lib/attendance-server");

    const testUsers = { clerkUserId: { startsWith: "test_autocredit_" } };
    await db.event.deleteMany({ where: { title: { startsWith: "Auto-credit test" } } });
    await db.rSVP.deleteMany({ where: { user: testUsers } });
    await db.notification.deleteMany({ where: { recipient: testUsers } });
    await db.contributionLedger.deleteMany({ where: { user: testUsers } });
    await db.contributionEvent.deleteMany({ where: { actor: testUsers } });
    await db.user.deleteMany({ where: testUsers });

    await db.contributionRule.upsert({
      where: { activityKey: "knowledge_discussion" },
      create: { activityKey: "knowledge_discussion", label: "Knowledge discussion", type: "earned", hours: 0.5, active: true },
      update: { active: true, type: "earned" },
    });

    host = await member("host", "Hana Host");
    stayer = await member("stayer", "Sam Stayer");
    dropIn = await member("dropin", "Dee DropIn");
    rejoiner = await member("rejoiner", "Rae Rejoiner");
    coHost = await member("cohost", "Cody CoHost");

    const event = await db.event.create({
      data: {
        title: "Auto-credit test knowledge hour",
        type: "webinar",
        hostId: host.id,
        startsAt,
        endsAt: new Date(startsAt.getTime() + 60 * MIN),
        livekitRoomName: roomName,
      },
    });
    eventId = event.id;
    await db.eventCoHost.create({ data: { eventId, userId: coHost.id } });

    await presence(host.id, "host", -20, 60);
    await presence(stayer.id, "stayer", 0, 60);
    await presence(dropIn.id, "dropin", 10, 13); // 3 min — under the minimum
    await presence(rejoiner.id, "rejoin1", 0, 3); // 3 + 3 = 6 min across two connections
    await presence(rejoiner.id, "rejoin2", 30, 33);
    await presence(coHost.id, "cohost", 0, 50);

    const futureStart = new Date(Date.now() + 24 * 60 * MIN);
    const future = await db.event.create({
      data: {
        title: "Auto-credit test future session",
        type: "webinar",
        hostId: host.id,
        startsAt: futureStart,
        livekitRoomName: `${roomName}-future`,
      },
    });
    futureEventId = future.id;
    await presence(stayer.id, "early-test", -30, -10, futureEventId, futureStart);

    const oneOnOne = await db.event.create({
      data: {
        title: "Auto-credit test interview prep",
        type: "group_meeting",
        visibility: "invited",
        hostId: host.id,
        startsAt,
        livekitRoomName: `${roomName}-1on1`,
        invitees: { create: { userId: stayer.id } },
      },
    });
    oneOnOneId = oneOnOne.id;
    await presence(stayer.id, "1on1", 0, 40, oneOnOneId);
  });

  it("credits everyone with 5+ minutes when the room finishes — not the host, not a 3-minute drop-in", async () => {
    const credited = await attendance.autoCreditFinishedRoom(roomName);
    assert.equal(credited, 3);

    const rows = await db.attendance.findMany({ where: { eventId }, select: { userId: true, role: true } });
    assert.deepEqual(
      rows.map((row) => row.userId).sort(),
      [stayer.id, rejoiner.id, coHost.id].sort(),
    );
    assert.ok(rows.every((row) => row.role === "attendee"));
    assert.equal(await confirmedHours(stayer.id), 0.5);
    assert.equal(await confirmedHours(dropIn.id), 0);
    assert.equal(await confirmedHours(host.id), 0);

    const note = await db.notification.findFirst({ where: { recipientId: stayer.id } });
    assert.match(note?.message ?? "", /for attending "Auto-credit test knowledge hour"/);
  });

  it("is idempotent — a redelivered room_finished credits nobody twice", async () => {
    assert.equal(await attendance.autoCreditFinishedRoom(roomName), 0);
    assert.equal(await confirmedHours(stayer.id), 0.5);
  });

  it("never credits a session that hasn't started yet (an early test join)", async () => {
    assert.equal(await attendance.autoCreditFinishedRoom(`${roomName}-future`), 0);
    assert.equal(await db.attendance.count({ where: { eventId: futureEventId } }), 0);
  });

  it("never auto-credits a one-invitee restricted event (a 1:1 in practice)", async () => {
    assert.equal(await attendance.autoCreditFinishedRoom(`${roomName}-1on1`), 0);
    assert.equal(await db.attendance.count({ where: { eventId: oneOnOneId } }), 0);
  });

  it("lets the host remove a credit, keeps it removed across later room closes, and restore it", async () => {
    await attendance.removeAttendeeCredit(eventId, stayer.id, startsAt, host);
    assert.equal(await confirmedHours(stayer.id), 0);

    let checklist = await attendance.getEventAttendanceChecklist(eventId, startsAt, host);
    assert.equal(checklist.find((row) => row.userId === stayer.id)?.status, "removed");
    assert.equal(checklist.find((row) => row.userId === rejoiner.id)?.status, "credited");
    assert.equal(checklist.find((row) => row.userId === dropIn.id)?.status, "none");
    assert.equal(checklist.find((row) => row.userId === dropIn.id)?.eligible, false);

    assert.equal(await attendance.autoCreditFinishedRoom(roomName), 0);
    assert.equal(await confirmedHours(stayer.id), 0);

    await attendance.recordAttendeeAttendance(eventId, stayer.id, startsAt, host);
    assert.equal(await confirmedHours(stayer.id), 0.5);
    checklist = await attendance.getEventAttendanceChecklist(eventId, startsAt, host);
    assert.equal(checklist.find((row) => row.userId === stayer.id)?.status, "credited");
  });

  it("'People you met here' lists who was actually in the meeting, not who RSVP'd", async () => {
    const events = await import("@/lib/events-server");
    const noShow = await member("noshow", "Nora NoShow");
    await db.rSVP.create({ data: { eventId, userId: noShow.id, status: "going" } });
    const session = { seriesId: eventId, hostId: host.id, startsAt, livekitRoomName: roomName };

    const met = await events.getPeopleYouMetAtEvent(session, stayer);
    assert.deepEqual(
      met?.members.map((m) => m.name).sort(),
      ["Cody CoHost", "Dee DropIn", "Hana Host", "Rae Rejoiner"],
    );
    // An RSVP without joining doesn't make you a participant.
    assert.equal(await events.getPeopleYouMetAtEvent(session, noShow), null);
  });

  it("'People you met here' lists only guests who were in the meeting, with their email", async () => {
    const events = await import("@/lib/events-server");
    const presence = await import("@/lib/meeting-presence-server");
    const { guestIdentity } = await import("@/lib/meeting-presence");
    const joined = new Date(startsAt.getTime() + 5 * 60_000);
    // Every guest here "opened the event page" (joinedAt) — only presence
    // in the room should count.
    const [gina, pageOnly, revoked] = await Promise.all(
      [
        { email: "gina@example.com", name: "Gina Guest" },
        { email: "pageonly@example.com", name: "Page Only" },
        { email: "gone@example.com", name: "Revoked Guest", revokedAt: joined },
      ].map((data) => db.eventRegistration.create({ data: { eventId, source: "invited", joinedAt: joined, ...data } })),
    );
    void pageOnly;
    for (const [registration, sid] of [[gina, "PA_guest_gina"], [revoked, "PA_guest_gone"]] as const) {
      await presence.recordParticipantJoined({
        roomName,
        identity: guestIdentity(registration.id),
        participantSid: sid,
        joinedAt: joined,
      });
    }
    // A bare anonymous identity, or one naming another event's registration, records nothing.
    await presence.recordParticipantJoined({ roomName, identity: "guest-0b5a7c1e-1111-2222-3333-444455556666", participantSid: "PA_anon", joinedAt: joined });
    assert.equal(await db.guestMeetingPresence.count({ where: { eventId } }), 2);

    const session = { seriesId: eventId, hostId: host.id, startsAt, livekitRoomName: roomName };
    const met = await events.getPeopleYouMetAtEvent(session, stayer);
    assert.deepEqual(
      met?.guests.map(({ name, email }) => ({ name, email })),
      [{ name: "Gina Guest", email: "gina@example.com" }],
    );
  });

  it("only the host, a co-host or an admin can remove — and a co-host never their own", async () => {
    await assert.rejects(attendance.removeAttendeeCredit(eventId, rejoiner.id, startsAt, dropIn), { status: 403 });
    await assert.rejects(attendance.removeAttendeeCredit(eventId, coHost.id, startsAt, coHost), { status: 403 });
    await attendance.removeAttendeeCredit(eventId, rejoiner.id, startsAt, coHost);
    assert.equal(await confirmedHours(rejoiner.id), 0);
    await assert.rejects(attendance.removeAttendeeCredit(eventId, rejoiner.id, startsAt, host), { status: 409 });
  });
});
