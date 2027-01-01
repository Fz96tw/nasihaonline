import { NextResponse } from "next/server";
import { AuthError, authErrorResponse, requireUser } from "@/lib/auth";
import { EventError, openEventToMembers } from "@/lib/events-server";
import { enqueueEventIndexSync } from "@/lib/queues/search-index-queue";
import { openToMembersBodySchema } from "@/lib/validation/event";

/**
 * POST /api/events/:id/open-to-members — the one-way "Open to all members"
 * switch of a published restricted event to members-only (PRD §4.6). Host
 * or admin only, and every other rule, enforced inside openEventToMembers();
 * this route checks the caller is signed in, validates the body and
 * re-indexes the event, which is now searchable by members.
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
  const parsed = openToMembersBodySchema.safeParse((await request.json().catch(() => null)) ?? {});
  if (!parsed.success) {
    return NextResponse.json({ error: parsed.error.issues[0]?.message ?? "Invalid request." }, { status: 400 });
  }

  try {
    await openEventToMembers(id, user, parsed.data);
    await enqueueEventIndexSync(id);
    return NextResponse.json({ ok: true });
  } catch (error) {
    if (error instanceof EventError) {
      return NextResponse.json({ error: error.message }, { status: error.status });
    }
    throw error;
  }
}
