import { NextResponse } from "next/server";
import { AuthError, authErrorResponse, requireUser } from "@/lib/auth";
import { getSpotlightSummary } from "@/lib/spotlight-server";

export const dynamic = "force-dynamic";

/**
 * GET /api/me/spotlight/new — how many Spotlight tab items are new for the
 * signed-in member, per kind (§4.19, 1.15), which lights the dot on the
 * Spotlight pill, plus what the All feed's summary row shows (1.16): the
 * most relevant new item, a few faces, and whether the member dismissed the
 * row for these counts. Built only from the member's own rails, so only items
 * they may see. Read-only.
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
    return NextResponse.json(await getSpotlightSummary(user));
  } catch (error) {
    console.error("[spotlight] counting new items failed", error);
    return NextResponse.json({ error: "Couldn't count new Spotlight items" }, { status: 500 });
  }
}
