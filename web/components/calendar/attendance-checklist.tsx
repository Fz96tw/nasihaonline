"use client";

import { useState } from "react";
import { CheckCircle2, Clock } from "lucide-react";
import { Avatar } from "@/components/ui/avatar";
import { Button } from "@/components/ui/button";
import { getCsrfToken } from "@/lib/csrf-client";
import { MIN_ATTENDANCE_MINUTES, type AttendanceChecklistMember, type AttendanceCreditStatus } from "@/lib/events";

/**
 * Host/admin-facing post-event attendance checklist for a restricted or
 * Nasiha Conference event (Audience-Restricted Group Events, Objective 04;
 * meeting minutes from getEventAttendanceChecklist). On a Nasiha Conference
 * session everyone with enough minutes is credited automatically when the
 * meeting ends, so the host's job here is the exceptions: remove a credit
 * (or restore it), or credit someone the automatic pass didn't.
 */
export function AttendanceChecklist({
  eventId,
  occurrenceDate,
  initialMembers,
}: {
  eventId: string;
  /** ISO instant of the specific session this checklist is for (the master's own startsAt for a non-recurring event). */
  occurrenceDate: string;
  initialMembers: AttendanceChecklistMember[];
}) {
  const [members, setMembers] = useState(initialMembers);
  const [pendingId, setPendingId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function setCredit(userId: string, credit: boolean) {
    setPendingId(userId);
    setError(null);
    try {
      const csrfToken = await getCsrfToken();
      const res = await fetch(`/api/events/${eventId}/attendance/attendees`, {
        method: credit ? "POST" : "DELETE",
        headers: { "Content-Type": "application/json", "x-csrf-token": csrfToken },
        body: JSON.stringify({ userId, occurrenceDate }),
      });
      if (!res.ok) {
        const payload = await res.json().catch(() => null);
        throw new Error(typeof payload?.error === "string" ? payload.error : "Something went wrong.");
      }
      const status: AttendanceCreditStatus = credit ? "credited" : "removed";
      setMembers((current) => current.map((m) => (m.userId === userId ? { ...m, status } : m)));
    } catch (err) {
      setError(err instanceof Error ? err.message : "Something went wrong.");
    } finally {
      setPendingId(null);
    }
  }

  if (members.length === 0) return null;
  const hasMeetingData = members.some((m) => m.minutesAttended !== null);

  return (
    <div className="flex flex-col gap-2 border-t pt-6">
      <h2 className="text-sm font-semibold">Attendance</h2>
      <p className="text-xs text-muted-foreground">
        {hasMeetingData
          ? `Members who were in the meeting for at least ${MIN_ATTENDANCE_MINUTES} minutes earn their Knowledge Hours automatically when it ends. Remove a credit here if someone shouldn't have it.`
          : "Marking a member attended posts their Knowledge Hours right away."}
      </p>
      <ul className="flex flex-col divide-y">
        {members.map((member) => (
          <li key={member.userId} className="flex items-center justify-between gap-3 py-2">
            <div className="flex min-w-0 items-center gap-2">
              <Avatar name={member.name ?? "Member"} src={member.avatarUrl} size="xs" />
              <span className="truncate text-sm">{member.name ?? "A member"}</span>
              {member.minutesAttended !== null && (
                <span className="flex flex-shrink-0 items-center gap-1 text-xs text-muted-foreground" title="Time in the meeting">
                  <Clock className="h-3 w-3" aria-hidden />
                  {member.minutesAttended === 0 ? "Didn't join" : `${member.minutesAttended} min`}
                </span>
              )}
            </div>
            {member.isSelf ? (
              <span className="flex-shrink-0 text-xs text-muted-foreground">
                {member.status === "credited" ? "Credited" : "You — the host confirms"}
              </span>
            ) : member.status === "credited" ? (
              <div className="flex flex-shrink-0 items-center gap-2">
                <span className="flex items-center gap-1 text-xs text-success">
                  <CheckCircle2 className="h-3.5 w-3.5" />
                  Credited
                </span>
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={pendingId === member.userId}
                  onClick={() => setCredit(member.userId, false)}
                >
                  {pendingId === member.userId ? "Removing…" : "Remove"}
                </Button>
              </div>
            ) : !member.eligible ? (
              <span className="flex-shrink-0 text-xs text-muted-foreground">
                {member.minutesAttended !== null ? `Under ${MIN_ATTENDANCE_MINUTES} min` : "Not eligible"}
              </span>
            ) : (
              <div className="flex flex-shrink-0 items-center gap-2">
                {member.status === "removed" && <span className="text-xs text-muted-foreground">Removed</span>}
                <Button
                  size="sm"
                  variant="outline"
                  disabled={pendingId === member.userId}
                  onClick={() => setCredit(member.userId, true)}
                >
                  {pendingId === member.userId
                    ? "Saving…"
                    : member.status === "removed"
                      ? "Restore"
                      : "Mark attended"}
                </Button>
              </div>
            )}
          </li>
        ))}
      </ul>
      {error && <p className="text-xs text-destructive">{error}</p>}
    </div>
  );
}
