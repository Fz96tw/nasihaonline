import "dotenv/config";
import { db } from "@/lib/db";
import { autoCreditMeetingAttendance } from "@/lib/attendance-server";

/**
 * One-off backfill for automatic Nasiha Conference attendance credit: runs
 * autoCreditMeetingAttendance over every already-held session that has
 * meeting presence data, so sessions from before the auto-credit shipped
 * (when the host had to confirm each attendee by hand, and mostly didn't)
 * get the same credit a room close now posts. Idempotent — members already
 * recorded for a session are skipped.
 *
 * Dry run by default (lists who would be credited); pass --apply to write.
 * lib/attendance-server.ts imports "server-only", so run it with the stub:
 *   NODE_OPTIONS='--require ./lib/test-support/stub-server-only.cjs' \
 *     npx tsx scripts/backfill-meeting-attendance-credit.ts [--apply]
 */
async function main() {
  const apply = process.argv.includes("--apply");
  const { MIN_ATTENDANCE_MINUTES } = await import("@/lib/events");
  const { getPresenceMinutes } = await import("@/lib/meeting-presence-server");

  const sessions = await db.meetingPresence.findMany({
    where: { occurrenceDate: { lt: new Date() } },
    distinct: ["eventId", "occurrenceDate"],
    select: {
      eventId: true,
      occurrenceDate: true,
      event: { select: { title: true, hostId: true, visibility: true, _count: { select: { invitees: true } } } },
    },
    orderBy: { occurrenceDate: "asc" },
  });

  let total = 0;
  for (const session of sessions) {
    const label = `${session.occurrenceDate.toISOString()} "${session.event.title}" (${session.eventId})`;
    if (apply) {
      const credited = await autoCreditMeetingAttendance(session.eventId, session.occurrenceDate);
      total += credited;
      console.log(`${label}: credited ${credited}`);
      continue;
    }

    // Same 1:1 exclusion autoCreditMeetingAttendance applies.
    if (session.event.visibility === "invited" && session.event._count.invitees <= 1) {
      console.log(`${label}: skipped — one-invitee restricted event (1:1)`);
      continue;
    }
    const { minutesByUser } = await getPresenceMinutes(session.eventId, session.occurrenceDate);
    const recorded = new Set(
      (
        await db.attendance.findMany({
          where: { eventId: session.eventId, occurrenceDate: session.occurrenceDate },
          select: { userId: true },
        })
      ).map((row) => row.userId),
    );
    const pending = Array.from(minutesByUser.entries()).filter(
      ([userId, minutes]) => userId !== session.event.hostId && minutes >= MIN_ATTENDANCE_MINUTES && !recorded.has(userId),
    );
    const users = await db.user.findMany({ where: { id: { in: pending.map(([id]) => id) } }, select: { id: true, name: true } });
    const names = new Map(users.map((user) => [user.id, user.name]));
    total += pending.length;
    console.log(`${label}: would credit ${pending.length}`);
    for (const [userId, minutes] of pending) console.log(`    ${names.get(userId) ?? userId} (${minutes} min)`);
  }

  console.log(apply ? `Done — credited ${total} member(s).` : `Dry run — ${total} member(s) would be credited. Re-run with --apply.`);
}

main()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(() => db.$disconnect());
