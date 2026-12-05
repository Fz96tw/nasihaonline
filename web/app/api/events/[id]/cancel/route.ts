import { NextResponse } from "next/server";
import { AuthError, authErrorResponse, requireUser } from "@/lib/auth";
import { EventError, cancelEvent } from "@/lib/events-server";
import { enqueueEventIndexSync } from "@/lib/queues/search-index-queue";
import { cancelEventBodySchema } from "@/lib/validation/event";

/**
 * POST /api/events/:id/cancel — cancels an event (host or admin only,
 * enforced inside cancelEvent()), for any visibility. Notifies everyone who
 * committed to it (invitees, RSVP'd members, external registrants) — see
 * cancelEvent's own comment.
 */
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  let user;
  try {
    user = await requireUser();
  } catch (error) {
    if (error instanceof AuthError) return authErrorResponse(error);
    throw error;
  }

  const { id } = await params;
  const parsed = cancelEventBodySchema.safeParse((await request.json().catch(() => null)) ?? {});
  if (!parsed.success) {
    return NextResponse.json({ error: parsed.error.issues[0]?.message ?? "Invalid request." }, { status: 400 });
  }
  const deleteRecordings = parsed.data.deleteRecordings === true;

  try {
    await cancelEvent(id, user, { deleteRecordings });
    await enqueueEventIndexSync(id);
    return NextResponse.json({ ok: true });
  } catch (error) {
    if (error instanceof EventError) {
      return NextResponse.json({ error: error.message }, { status: error.status });
    }
    throw error;
  }
}
