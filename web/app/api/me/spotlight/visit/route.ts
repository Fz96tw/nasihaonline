import { NextRequest, NextResponse } from "next/server";
import { AuthError, authErrorResponse, requireUser } from "@/lib/auth";
import { recordSpotlightVisit } from "@/lib/spotlight-server";
import { spotlightVisitSchema } from "@/lib/validation/engagement-cards";

/**
 * POST /api/me/spotlight/visit — the rail items the Spotlight tab just put on
 * screen (§4.19, 1.15), so they stop counting as new and the pill's dot
 * clears on every device. Always the signed-in member's own rows; never
 * accepts a user id.
 */
export async function POST(request: NextRequest) {
  let user;
  try {
    user = await requireUser();
  } catch (error) {
    if (error instanceof AuthError) return authErrorResponse(error);
    throw error;
  }

  const parsed = spotlightVisitSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: parsed.error.flatten() }, { status: 400 });

  await recordSpotlightVisit(user.id, parsed.data.items);
  return NextResponse.json({ ok: true });
}
