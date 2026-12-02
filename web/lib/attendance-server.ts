import "server-only";
import { db } from "@/lib/db";
import {
  AttendanceRole,
  ContributionSource,
  EventVisibility,
  LedgerStatus,
  LedgerTransactionType,
  NotificationType,
  Role,
} from "@/lib/generated/prisma/enums";
import type { UserModel } from "@/lib/generated/prisma/models/User";
import { createNotification } from "@/lib/notifications-server";
import { formatHours } from "@/lib/contributions";
import { getProfileAvatarUrl } from "@/lib/storage";
import {
  MIN_ATTENDANCE_MINUTES,
  type AttendanceChecklistMember,
  type AttendanceCreditStatus,
  type PastEventForAttendance,
} from "@/lib/events";
import { recordAdminAction } from "@/lib/audit-server";
import type { Prisma } from "@/lib/generated/prisma/client";
import { expandOccurrences, type RecurrenceInput } from "@/lib/recurrence";
import { getPresenceMinutes } from "@/lib/meeting-presence-server";

/** The rate-card key that prices hosting an event (§4.4, seeded in prisma/seed.ts). */
const HOST_EVENT_ACTIVITY_KEY = "lecture_webinar";
// Audience-Restricted Group Events, Objective 04: rate for an invited
// member's own attendance earn — reuses the same "knowledge_discussion"
// rate (0.5h) the 1:1 MeetingRequest flow's recipient already earns
// (web/lib/meeting-requests-server.ts), the recommended default from the
// objective rather than a new dedicated activity key, since it's already
// seeded/active and reads naturally as "a discussion you took part in."
const ATTENDEE_EVENT_ACTIVITY_KEY = "knowledge_discussion";

export class AttendanceError extends Error {
  constructor(
    public readonly status: 400 | 403 | 404 | 409,
    message: string,
  ) {
    super(message);
  }
}

/**
 * Past events (already started), newest-session-first, for the admin
 * attendance-recording queue (§4.4/§4.6). A recurring event expands into
 * one queue row per past occurrence (bounded [event.startsAt, now], capped
 * per series) — each independently flagged by matching a host-role
 * Attendance row's occurrenceDate, since a recurring host earns Knowledge
 * Hours once per session, not once for the whole series.
 */
export async function getPastEventsForAttendance(): Promise<PastEventForAttendance[]> {
  const now = new Date();
  const events = await db.event.findMany({
    where: { OR: [{ startsAt: { lt: now } }, { recurrence: { isNot: null } }] },
    select: {
      id: true,
      title: true,
      type: true,
      startsAt: true,
      endsAt: true,
      hostId: true,
      host: { select: { name: true } },
      recurrence: { select: { frequency: true, interval: true, byWeekday: true, until: true } },
      attendances: { where: { role: AttendanceRole.host }, select: { occurrenceDate: true } },
    },
    orderBy: { startsAt: "desc" },
    take: 100,
  });

  const rows: PastEventForAttendance[] = [];
  for (const event of events) {
    const recordedDates = new Set(event.attendances.map((row) => row.occurrenceDate.getTime()));
    if (!event.recurrence) {
      if (event.startsAt >= now) continue;
      rows.push({
        id: event.id,
        seriesId: event.id,
        occurrenceDate: event.startsAt.toISOString(),
        title: event.title,
        type: event.type,
        startsAt: event.startsAt.toISOString(),
        hostId: event.hostId,
        hostName: event.host.name,
        attendanceRecorded: recordedDates.has(event.startsAt.getTime()),
        isRecurring: false,
      });
      continue;
    }

    const recurrenceInput: RecurrenceInput = {
      frequency: event.recurrence.frequency,
      interval: event.recurrence.interval,
      byWeekday: event.recurrence.byWeekday,
      until: event.recurrence.until,
    };
    const occurrences = expandOccurrences(event, recurrenceInput, event.startsAt, now, { limit: 100 });
    for (const occurrence of occurrences) {
      if (occurrence.occurrenceStart >= now) continue;
      rows.push({
        id: occurrence.occurrenceId,
        seriesId: event.id,
        occurrenceDate: occurrence.occurrenceStart.toISOString(),
        title: event.title,
        type: event.type,
        startsAt: occurrence.occurrenceStart.toISOString(),
        hostId: event.hostId,
        hostName: event.host.name,
        attendanceRecorded: recordedDates.has(occurrence.occurrenceStart.getTime()),
        isRecurring: true,
      });
    }
  }

  return rows.sort((a, b) => new Date(b.startsAt).getTime() - new Date(a.startsAt).getTime());
}

/**
 * Records the host's Attendance for an event and auto-posts the confirmed
 * Knowledge Hours earn transaction it triggers (§4.4/§4.6) — no separate
 * confirmation step, since a host or admin recording this is itself the
 * system's ground truth. Either the event's own host or an admin may record
 * it. Uses the "Lecture / webinar delivered" rate card for every event type,
 * since that's the only host-earn activity §4.4's table defines.
 *
 * All three writes (Attendance, ContributionEvent, ContributionLedger) plus
 * the notification happen in one transaction, and ContributionEvent.attendanceId
 * links back to the Attendance row for the audit trail — the same
 * one-transaction, linked-record shape resolveMeetingRequest() uses for its
 * auto-spend.
 */
export async function recordHostAttendance(
  eventId: string,
  occurrenceDate: Date,
  actingUser: UserModel,
): Promise<{ attendanceId: string; ledgerEntryId: string; hoursEarned: number }> {
  const event = await db.event.findUnique({
    where: { id: eventId },
    select: { id: true, title: true, hostId: true },
  });
  if (!event) throw new AttendanceError(404, "Event not found.");

  const isAdmin = actingUser.role === Role.admin;
  const isHost = event.hostId === actingUser.id;
  if (!isAdmin && !isHost) {
    throw new AttendanceError(403, "Only the event's host or an admin can record attendance.");
  }

  const existing = await db.attendance.findUnique({
    where: { eventId_userId_occurrenceDate: { eventId, userId: event.hostId, occurrenceDate } },
  });
  if (existing) {
    throw new AttendanceError(409, "Attendance has already been recorded for this event's host.");
  }

  const rule = await db.contributionRule.findUnique({ where: { activityKey: HOST_EVENT_ACTIVITY_KEY } });
  if (!rule || !rule.active || rule.type !== LedgerTransactionType.earned) {
    throw new AttendanceError(409, "The hosting rate isn't configured.");
  }

  return db.$transaction(async (tx) => {
    const attendance = await tx.attendance.create({
      data: { eventId, userId: event.hostId, role: AttendanceRole.host, occurrenceDate },
    });

    const contributionEvent = await tx.contributionEvent.create({
      data: {
        ruleId: rule.id,
        actorId: event.hostId,
        note: `Hosted: ${event.title}`,
        source: ContributionSource.event_attendance,
        attendanceId: attendance.id,
      },
    });

    const ledgerEntry = await tx.contributionLedger.create({
      data: {
        userId: event.hostId,
        eventId: contributionEvent.id,
        type: LedgerTransactionType.earned,
        status: LedgerStatus.confirmed,
        hours: rule.hours,
      },
    });

    await createNotification(
      {
        recipientId: event.hostId,
        type: NotificationType.contribution_awarded,
        message: `You earned ${formatHours(rule.hours.toNumber())} Knowledge Hours for hosting "${event.title}"`,
        link: "/contributions",
      },
      tx,
    );

    return { attendanceId: attendance.id, ledgerEntryId: ledgerEntry.id, hoursEarned: rule.hours.toNumber() };
  });
}

/**
 * The host-facing post-event attendance checklist (Audience-Restricted Group
 * Events, Objective 04, extended to every Nasiha Conference event):
 * - a Nasiha Conference (LiveKit) event lists every member who joined the
 *   meeting, with the minutes they were in it (lib/meeting-presence-server.ts).
 *   Everyone with at least MIN_ATTENDANCE_MINUTES is credited automatically
 *   when the room closes (autoCreditMeetingAttendance); the checklist lets the
 *   host remove a credit, restore it, or credit someone the auto-pass missed;
 * - a restricted event also lists every invitee, joined or not. Where there's
 *   no meeting data for the session (a Meet/in-person event, or a LiveKit
 *   session from before tracking existed) the host's word is all there is,
 *   so an invitee stays confirmable by hand.
 * The host is never listed — their own hours go through the admin queue.
 * The host, a co-host or an admin may act on a row; a co-host's own row is
 * flagged isSelf, since only an admin acts on their own credit.
 * Caller enforces the access gate (same "caller enforces" convention as
 * getEventAttendees/getEventRoster) — the page only renders this for a past
 * event the viewer can edit.
 */
export async function getEventAttendanceChecklist(
  eventId: string,
  occurrenceDate: Date,
  viewer: { id: string; role: Role },
): Promise<AttendanceChecklistMember[]> {
  const event = await db.event.findUnique({
    where: { id: eventId },
    select: { hostId: true, visibility: true, livekitRoomName: true },
  });
  if (!event) return [];
  const isRestricted = event.visibility === EventVisibility.invited;
  const isLiveKit = Boolean(event.livekitRoomName);

  const [invitees, recorded, presence] = await Promise.all([
    isRestricted
      ? db.eventInvitee.findMany({ where: { eventId }, select: { userId: true }, orderBy: { createdAt: "asc" } })
      : Promise.resolve([]),
    db.attendance.findMany({
      where: { eventId, role: AttendanceRole.attendee, occurrenceDate },
      select: { userId: true, contributionEvent: { select: { ledgerEntries: { select: { status: true } } } } },
    }),
    isLiveKit ? getPresenceMinutes(eventId, occurrenceDate) : Promise.resolve(null),
  ]);

  const tracked = presence?.tracked ?? false;
  const minutesByUser = presence?.minutesByUser ?? new Map<string, number>();
  const invitedIds = new Set(invitees.map((invitee) => invitee.userId));
  const statusByUser = new Map<string, AttendanceCreditStatus>(
    recorded.map((row) => [row.userId, creditStatusOf(row.contributionEvent?.ledgerEntries ?? [])]),
  );

  // Joined members first (longest stay first), then invitees who never joined.
  const joinedIds = Array.from(minutesByUser.keys()).sort((a, b) => minutesByUser.get(b)! - minutesByUser.get(a)!);
  const candidateIds = Array.from(new Set([...joinedIds, ...invitees.map((invitee) => invitee.userId)])).filter(
    (userId) => userId !== event.hostId,
  );
  if (candidateIds.length === 0) return [];

  const users = await db.user.findMany({
    where: { id: { in: candidateIds } },
    select: { id: true, name: true, profile: { select: { avatarUrl: true } } },
  });
  const usersById = new Map(users.map((user) => [user.id, user]));

  return candidateIds.flatMap((userId) => {
    const user = usersById.get(userId);
    if (!user) return [];
    const minutesAttended = tracked ? (minutesByUser.get(userId) ?? 0) : null;
    return [
      {
        userId,
        name: user.name,
        avatarUrl: getProfileAvatarUrl(user.profile?.avatarUrl ?? null),
        status: statusByUser.get(userId) ?? "none",
        minutesAttended,
        eligible: minutesAttended !== null ? minutesAttended >= MIN_ATTENDANCE_MINUTES : invitedIds.has(userId),
        isSelf: userId === viewer.id && viewer.role !== Role.admin,
      },
    ];
  });
}

/** An attendee Attendance row is "removed" once its earn was taken back (ledger rejected), else "credited". */
function creditStatusOf(ledgerEntries: Array<{ status: LedgerStatus }>): AttendanceCreditStatus {
  return ledgerEntries.some((entry) => entry.status === LedgerStatus.rejected) ? "removed" : "credited";
}

const REMOVED_REASON = "Attendance credit removed by the event's host.";

type AttendeeCreditEvent = { id: string; title: string };
type AttendeeCreditRule = { id: string; hours: Prisma.Decimal };

/**
 * The attendee Attendance + ContributionEvent + confirmed earn + "You
 * earned…" notification, in the caller's transaction — shared by the host's
 * manual confirmation and the automatic credit when a meeting room closes.
 */
async function postAttendeeCredit(
  tx: Prisma.TransactionClient,
  event: AttendeeCreditEvent,
  rule: AttendeeCreditRule,
  userId: string,
  occurrenceDate: Date,
): Promise<{ attendanceId: string; ledgerEntryId: string; hoursEarned: number }> {
  const attendance = await tx.attendance.create({
    data: { eventId: event.id, userId, role: AttendanceRole.attendee, occurrenceDate },
  });

  const contributionEvent = await tx.contributionEvent.create({
    data: {
      ruleId: rule.id,
      actorId: userId,
      note: `Attended: ${event.title}`,
      source: ContributionSource.event_attendance,
      attendanceId: attendance.id,
    },
  });

  const ledgerEntry = await tx.contributionLedger.create({
    data: {
      userId,
      eventId: contributionEvent.id,
      type: LedgerTransactionType.earned,
      status: LedgerStatus.confirmed,
      hours: rule.hours,
    },
  });

  await createNotification(
    {
      recipientId: userId,
      type: NotificationType.contribution_awarded,
      message: `You earned ${formatHours(rule.hours.toNumber())} Knowledge Hours for attending "${event.title}"`,
      link: "/contributions",
    },
    tx,
  );

  return { attendanceId: attendance.id, ledgerEntryId: ledgerEntry.id, hoursEarned: rule.hours.toNumber() };
}

async function getAttendeeCreditRule(): Promise<AttendeeCreditRule | null> {
  const rule = await db.contributionRule.findUnique({ where: { activityKey: ATTENDEE_EVENT_ACTIVITY_KEY } });
  if (!rule || !rule.active || rule.type !== LedgerTransactionType.earned) return null;
  return rule;
}

/**
 * Host, co-host or admin, and never on your own row unless you're an admin —
 * the gate for every host-side action on an attendee's credit.
 */
async function assertCanManageAttendeeCredit(
  event: { id: string; hostId: string; livekitRoomName: string | null },
  targetUserId: string,
  actingUser: UserModel,
): Promise<void> {
  const isAdmin = actingUser.role === Role.admin;
  const isHost = event.hostId === actingUser.id;
  // Co-hosts exist only on Nasiha Conference events (EventCoHost).
  const isCoHost =
    !isAdmin &&
    !isHost &&
    Boolean(event.livekitRoomName) &&
    (await db.eventCoHost.findUnique({
      where: { eventId_userId: { eventId: event.id, userId: actingUser.id } },
      select: { id: true },
    })) !== null;
  if (!isAdmin && !isHost && !isCoHost) {
    throw new AttendanceError(403, "Only the event's host, a co-host or an admin can record attendance.");
  }
  if (!isAdmin && targetUserId === actingUser.id) {
    throw new AttendanceError(403, "You can't change your own attendance credit — ask the host or an admin.");
  }
}

/**
 * Records one member's attendee Attendance and posts their confirmed
 * Knowledge Hours earn (Audience-Restricted Group Events, Objective 04,
 * extended to every Nasiha Conference event) — parallel to but distinct
 * from recordHostAttendance() above, which stays exactly as-is for the
 * host's own row. On a Nasiha Conference session this is normally done
 * automatically when the room closes (autoCreditMeetingAttendance); the host
 * calls this to credit someone the auto-pass missed, or to restore a credit
 * they removed. Who qualifies mirrors getEventAttendanceChecklist: on a
 * Nasiha Conference session with meeting data, at least
 * MIN_ATTENDANCE_MINUTES in the room; otherwise (no data) only a restricted
 * event's invitee.
 */
export async function recordAttendeeAttendance(
  eventId: string,
  targetUserId: string,
  occurrenceDate: Date,
  actingUser: UserModel,
): Promise<{ attendanceId: string; ledgerEntryId: string; hoursEarned: number }> {
  const event = await db.event.findUnique({
    where: { id: eventId },
    select: { id: true, title: true, hostId: true, visibility: true, startsAt: true, livekitRoomName: true },
  });
  if (!event) throw new AttendanceError(404, "Event not found.");

  const isRestricted = event.visibility === EventVisibility.invited;
  const isLiveKit = Boolean(event.livekitRoomName);
  if (!isRestricted && !isLiveKit) {
    throw new AttendanceError(400, "Attendance credit is only tracked for Nasiha Conference and restricted events.");
  }

  await assertCanManageAttendeeCredit(event, targetUserId, actingUser);

  if (occurrenceDate >= new Date()) {
    throw new AttendanceError(409, "Attendance can only be recorded after the event has happened.");
  }

  if (targetUserId === event.hostId) {
    throw new AttendanceError(400, "The host's own hours are recorded separately.");
  }

  const presence = isLiveKit ? await getPresenceMinutes(eventId, occurrenceDate) : null;
  if (presence?.tracked) {
    const minutes = presence.minutesByUser.get(targetUserId) ?? 0;
    if (minutes < MIN_ATTENDANCE_MINUTES) {
      throw new AttendanceError(
        409,
        `This member was in the meeting for ${minutes} min — attendance credit needs at least ${MIN_ATTENDANCE_MINUTES}.`,
      );
    }
  } else {
    const invited = isRestricted
      ? await db.eventInvitee.findUnique({
          where: { eventId_userId: { eventId, userId: targetUserId } },
          select: { userId: true },
        })
      : null;
    if (!invited) {
      throw new AttendanceError(
        400,
        isRestricted ? "This member wasn't invited to this event." : "There's no meeting attendance recorded for this session.",
      );
    }
  }

  const existing = await db.attendance.findUnique({
    where: { eventId_userId_occurrenceDate: { eventId, userId: targetUserId, occurrenceDate } },
    select: {
      id: true,
      contributionEvent: { select: { ledgerEntries: { select: { id: true, status: true, hours: true } } } },
    },
  });
  if (existing) {
    // A credit the host removed comes back by flipping its earn to confirmed
    // again — the Attendance row was kept as the removal's record.
    const removedEntry = existing.contributionEvent?.ledgerEntries.find((entry) => entry.status === LedgerStatus.rejected);
    if (!removedEntry) {
      throw new AttendanceError(409, "Attendance has already been recorded for this member.");
    }
    await db.contributionLedger.update({
      where: { id: removedEntry.id },
      data: { status: LedgerStatus.confirmed, reason: null, resolvedByUserId: actingUser.id, resolvedAt: new Date() },
    });
    return { attendanceId: existing.id, ledgerEntryId: removedEntry.id, hoursEarned: removedEntry.hours.toNumber() };
  }

  const rule = await getAttendeeCreditRule();
  if (!rule) throw new AttendanceError(409, "The attendee earn rate isn't configured.");

  return db.$transaction((tx) => postAttendeeCredit(tx, event, rule, targetUserId, occurrenceDate));
}

/**
 * Takes back one member's attendee credit for a session: their earn becomes
 * `rejected` (out of their balance, with the reason shown on their ledger)
 * while the Attendance row stays, so the automatic credit on the next room
 * close never re-adds it. recordAttendeeAttendance() restores it. No
 * notification — the member was told they earned it; the ledger row's
 * reason is the record of why it went.
 */
export async function removeAttendeeCredit(
  eventId: string,
  targetUserId: string,
  occurrenceDate: Date,
  actingUser: UserModel,
): Promise<void> {
  const event = await db.event.findUnique({
    where: { id: eventId },
    select: { id: true, title: true, hostId: true, livekitRoomName: true },
  });
  if (!event) throw new AttendanceError(404, "Event not found.");

  await assertCanManageAttendeeCredit(event, targetUserId, actingUser);

  const attendance = await db.attendance.findUnique({
    where: { eventId_userId_occurrenceDate: { eventId, userId: targetUserId, occurrenceDate } },
    select: {
      role: true,
      user: { select: { name: true, email: true } },
      contributionEvent: { select: { ledgerEntries: { select: { id: true, status: true, hours: true } } } },
    },
  });
  if (!attendance || attendance.role !== AttendanceRole.attendee) {
    throw new AttendanceError(404, "This member has no attendance credit for this session.");
  }
  const entry = attendance.contributionEvent?.ledgerEntries.find((row) => row.status === LedgerStatus.confirmed);
  if (!entry) throw new AttendanceError(409, "This member's attendance credit was already removed.");

  await db.$transaction(async (tx) => {
    await tx.contributionLedger.update({
      where: { id: entry.id },
      data: {
        status: LedgerStatus.rejected,
        reason: REMOVED_REASON,
        resolvedByUserId: actingUser.id,
        resolvedAt: new Date(),
      },
    });
    if (actingUser.role === Role.admin && actingUser.id !== event.hostId) {
      await recordAdminAction(
        {
          actorId: actingUser.id,
          action: "ledger.rejected",
          entityType: "ContributionLedger",
          entityId: entry.id,
          metadata: {
            targetUserId,
            targetUserName: attendance.user.name ?? attendance.user.email,
            hours: entry.hours.toNumber(),
            activity: "Event attendance",
            reason: REMOVED_REASON,
            itemTitle: event.title,
            itemHref: `/calendar/${event.id}`,
          },
        },
        tx,
      );
    }
  });
}

/**
 * Credits every member who was in a Nasiha Conference session for at least
 * MIN_ATTENDANCE_MINUTES — no host confirmation needed, since the meeting's
 * own presence data is the ground truth (the host can still remove a credit
 * from the checklist). Skips the host (their hours go through the admin
 * queue), anyone already recorded for the session (credited, or credited and
 * removed), and sessions that haven't started yet (an early test join).
 * Idempotent: safe to run on every room_finished and from the backfill
 * script. Returns how many members were credited.
 */
export async function autoCreditMeetingAttendance(eventId: string, occurrenceDate: Date): Promise<number> {
  if (occurrenceDate >= new Date()) return 0;

  const event = await db.event.findUnique({
    where: { id: eventId },
    select: { id: true, title: true, hostId: true, livekitRoomName: true, cancelledAt: true, visibility: true },
  });
  if (!event?.livekitRoomName || event.cancelledAt) return 0;
  // A restricted event with a single invitee is a 1:1 in practice, and 1:1s
  // follow different Knowledge Hours rules (expert earns, requester spends —
  // see meeting-requests-server.ts), so it's never auto-credited as group
  // attendance; the host's manual checklist still applies.
  if (event.visibility === EventVisibility.invited && (await db.eventInvitee.count({ where: { eventId } })) <= 1) {
    return 0;
  }

  const presence = await getPresenceMinutes(eventId, occurrenceDate);
  const eligibleIds = Array.from(presence.minutesByUser.entries())
    .filter(([userId, minutes]) => userId !== event.hostId && minutes >= MIN_ATTENDANCE_MINUTES)
    .map(([userId]) => userId);
  if (eligibleIds.length === 0) return 0;

  const alreadyRecorded = await db.attendance.findMany({
    where: { eventId, occurrenceDate, userId: { in: eligibleIds } },
    select: { userId: true },
  });
  const recordedIds = new Set(alreadyRecorded.map((row) => row.userId));
  const toCredit = eligibleIds.filter((userId) => !recordedIds.has(userId));
  if (toCredit.length === 0) return 0;

  const rule = await getAttendeeCreditRule();
  if (!rule) {
    console.error(`[attendance] can't auto-credit event ${eventId}: the attendee earn rate isn't configured`);
    return 0;
  }

  let credited = 0;
  for (const userId of toCredit) {
    try {
      await db.$transaction((tx) => postAttendeeCredit(tx, event, rule, userId, occurrenceDate));
      credited += 1;
    } catch (error) {
      // A concurrent pass (redelivered webhook, host clicking at the same
      // moment) already recorded this member — the unique key held.
      if (isUniqueViolation(error)) continue;
      throw error;
    }
  }
  return credited;
}

/**
 * room_finished hook: auto-credits every recent session of the event that
 * owns this room (a 1:1 meeting request's room is skipped). Bounded to
 * sessions with a join in the last two days — the room that just closed
 * can only have been holding a recent one.
 */
export async function autoCreditFinishedRoom(roomName: string): Promise<number> {
  const event = await db.event.findFirst({ where: { livekitRoomName: roomName }, select: { id: true } });
  if (!event) return 0;

  const sessions = await db.meetingPresence.findMany({
    where: { eventId: event.id, joinedAt: { gte: new Date(Date.now() - 2 * 24 * 60 * 60 * 1000) } },
    distinct: ["occurrenceDate"],
    select: { occurrenceDate: true },
  });

  let credited = 0;
  for (const session of sessions) {
    credited += await autoCreditMeetingAttendance(event.id, session.occurrenceDate);
  }
  return credited;
}

function isUniqueViolation(error: unknown): boolean {
  return typeof error === "object" && error !== null && "code" in error && (error as { code?: string }).code === "P2002";
}
