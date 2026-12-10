import { NextRequest, NextResponse } from "next/server";
import { AuthError, authErrorResponse, requireUser } from "@/lib/auth";
import { recordEngagementCardAction } from "@/lib/engagement-cards-server";
import { engagementCardActionSchema } from "@/lib/validation/engagement-cards";

/**
 * POST /api/me/engagement-cards — records the viewer's own dismiss / acted /
 * "Don't remind me" / onboarding showing for a Your Nasiha card (§4.19).
 * Always the signed-in member's own row; never accepts a user id.
 */
export async function POST(request: NextRequest) {
  let user;
  try {
    user = await requireUser();
  } catch (error) {
    if (error instanceof AuthError) return authErrorResponse(error);
    throw error;
  }

  const parsed = engagementCardActionSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: parsed.error.flatten() }, { status: 400 });

  await recordEngagementCardAction(user.id, parsed.data.cardKey, parsed.data.action);
  return NextResponse.json({ ok: true });
}
