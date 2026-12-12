import { NextRequest, NextResponse } from "next/server";
import { AuthError, authErrorResponse, requireUser } from "@/lib/auth";
import { recordSpotlightDeckEvent } from "@/lib/spotlight-server";
import { spotlightDeckEventSchema } from "@/lib/validation/engagement-cards";

/**
 * POST /api/me/spotlight — paces the viewer's own Spotlight deck (§4.19):
 * `shown` stamps when a deck appeared (one per local day, on any device),
 * `closed` records whether the member tapped anything (backoff). Always the
 * signed-in member's own row; never accepts a user id.
 */
export async function POST(request: NextRequest) {
  let user;
  try {
    user = await requireUser();
  } catch (error) {
    if (error instanceof AuthError) return authErrorResponse(error);
    throw error;
  }

  const parsed = spotlightDeckEventSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: parsed.error.flatten() }, { status: 400 });

  await recordSpotlightDeckEvent(user.id, parsed.data.event, parsed.data.event === "closed" ? parsed.data.engaged : false);
  return NextResponse.json({ ok: true });
}
