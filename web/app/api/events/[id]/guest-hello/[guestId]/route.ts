import { NextResponse } from "next/server";
import { z } from "zod";
import { AuthError, authErrorResponse, requireUser } from "@/lib/auth";
import { EventError } from "@/lib/events-server";
import { GUEST_HELLO_MAX_LENGTH, sendGuestHello } from "@/lib/guest-hello-server";
import { rateLimit } from "@/lib/rate-limit";

const bodySchema = z.object({
  occurrence: z.iso.datetime(),
  message: z.string().trim().min(1).max(GUEST_HELLO_MAX_LENGTH),
});

/**
 * POST /api/events/:id/guest-hello/:guestId — "Say hello" to a guest from
 * People you met here (lib/guest-hello-server.ts holds the rules). Rate
 * limited per member on top of the one-per-guest rule, since each call
 * sends a real email to an outside address.
 */
export async function POST(request: Request, { params }: { params: Promise<{ id: string; guestId: string }> }) {
  let user;
  try {
    user = await requireUser();
  } catch (error) {
    if (error instanceof AuthError) return authErrorResponse(error);
    throw error;
  }

  const { success } = await rateLimit(`guest-hello:${user.id}`, { limit: 10, windowSeconds: 24 * 60 * 60 });
  if (!success) {
    return NextResponse.json({ error: "You've sent a lot of hellos today — try again tomorrow." }, { status: 429 });
  }

  const parsed = bodySchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: "Write a short message first." }, { status: 400 });
  }

  const { id, guestId } = await params;
  try {
    await sendGuestHello({
      eventId: id,
      occurrenceStartsAt: new Date(parsed.data.occurrence),
      registrationId: guestId,
      message: parsed.data.message,
      sender: user,
    });
    return NextResponse.json({ ok: true });
  } catch (error) {
    if (error instanceof EventError) {
      return NextResponse.json({ error: error.message }, { status: error.status });
    }
    throw error;
  }
}
