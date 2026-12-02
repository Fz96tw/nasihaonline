import { NextResponse } from "next/server";
import { z } from "zod";
import { AuthError, authErrorResponse, requireUser } from "@/lib/auth";
import { AttendanceError, recordAttendeeAttendance, removeAttendeeCredit } from "@/lib/attendance-server";

const recordAttendeeSchema = z.object({ userId: z.string().min(1), occurrenceDate: z.string().min(1) });

/**
 * POST /api/events/:id/attendance/attendees — records one member's
 * attendance on a restricted or Nasiha Conference event and posts their
 * confirmed Knowledge Hours earn (Audience-Restricted Group Events,
 * Objective 04), or restores a credit the host removed. DELETE removes one.
 * Nasiha Conference sessions are normally credited automatically when the
 * room closes (autoCreditMeetingAttendance). Distinct from POST /api/events/:id/attendance (the host's
 * own row, untouched). Authorization and eligibility beyond "is signed in"
 * (host, co-host or admin, started sessions only, 5+ meeting minutes when there's
 * meeting data) live in recordAttendeeAttendance().
 */
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  return handle(request, params, recordAttendeeAttendance);
}

export async function DELETE(request: Request, { params }: { params: Promise<{ id: string }> }) {
  return handle(request, params, async (...args) => {
    await removeAttendeeCredit(...args);
    return { removed: true };
  });
}

async function handle(
  request: Request,
  params: Promise<{ id: string }>,
  action: (eventId: string, userId: string, occurrenceDate: Date, user: Awaited<ReturnType<typeof requireUser>>) => Promise<unknown>,
) {
  let user;
  try {
    user = await requireUser();
  } catch (error) {
    if (error instanceof AuthError) return authErrorResponse(error);
    throw error;
  }

  const { id } = await params;
  const body = await request.json().catch(() => null);
  const parsed = recordAttendeeSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: parsed.error.flatten() }, { status: 400 });
  }

  const occurrenceDate = new Date(parsed.data.occurrenceDate);
  if (Number.isNaN(occurrenceDate.getTime())) {
    return NextResponse.json({ error: "occurrenceDate isn't a valid date." }, { status: 400 });
  }

  try {
    const result = await action(id, parsed.data.userId, occurrenceDate, user);
    return NextResponse.json(result);
  } catch (error) {
    if (error instanceof AttendanceError) {
      return NextResponse.json({ error: error.message }, { status: error.status });
    }
    throw error;
  }
}
