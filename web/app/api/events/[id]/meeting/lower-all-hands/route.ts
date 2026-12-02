import { NextResponse } from "next/server";
import { AuthError, authErrorResponse, requireUser } from "@/lib/auth";
import { EventError, getEventMeetingStatus } from "@/lib/events-server";
import { lowerAllHands } from "@/lib/livekit";

/**
 * POST /api/events/:id/meeting/lower-all-hands — clears every raised hand
 * (the host's own included) in the live LiveKit call, e.g. at the end of
 * Q&A. Host/co-host only, enforced here exactly like lower-hand.
 */
export async function POST(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  let user;
  try {
    user = await requireUser();
  } catch (error) {
    if (error instanceof AuthError) return authErrorResponse(error);
    throw error;
  }

  const { id } = await params;

  try {
    const status = await getEventMeetingStatus(id, user.id);
    if (!status.started || !status.livekitRoomName) {
      return NextResponse.json({ error: "This meeting hasn't started yet." }, { status: 409 });
    }
    if (!status.isHostOrCoHost) {
      return NextResponse.json({ error: "Only the host or a co-host can lower everyone's hands." }, { status: 403 });
    }

    const result = await lowerAllHands(status.livekitRoomName);
    if (!result || result.failed > 0) {
      return NextResponse.json({ error: "Couldn't lower everyone's hands. Try again." }, { status: 502 });
    }
    return NextResponse.json({ ok: true, lowered: result.lowered });
  } catch (error) {
    if (error instanceof EventError) {
      return NextResponse.json({ error: error.message }, { status: error.status });
    }
    throw error;
  }
}
