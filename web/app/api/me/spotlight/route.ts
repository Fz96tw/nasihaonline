import { NextRequest, NextResponse } from "next/server";
import { AuthError, authErrorResponse, requireUser } from "@/lib/auth";
import { getSpotlightRails, recordSpotlightDeckEvent } from "@/lib/spotlight-server";
import { spotlightDeckEventSchema } from "@/lib/validation/engagement-cards";

export const dynamic = "force-dynamic";

/**
 * GET /api/me/spotlight — the Spotlight tab's rails (§4.19, 1.13) for the
 * signed-in member only: the same discovery cards as the deck, built with the
 * same visibility rules, just more items per card. Read-only: it never stamps
 * the deck's pacing or any card state.
 */
export async function GET() {
  let user;
  try {
    user = await requireUser();
  } catch (error) {
    if (error instanceof AuthError) return authErrorResponse(error);
    throw error;
  }

  try {
    return NextResponse.json(await getSpotlightRails(user));
  } catch (error) {
    console.error("[spotlight] loading rails failed", error);
    return NextResponse.json({ error: "Couldn't load Spotlight" }, { status: 500 });
  }
}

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
