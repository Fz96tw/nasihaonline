import { NextResponse } from "next/server";
import { AuthError, authErrorResponse, requireUser } from "@/lib/auth";
import { getSpotlightRails } from "@/lib/spotlight-server";

export const dynamic = "force-dynamic";

/**
 * GET /api/me/spotlight — the Spotlight tab's rails (§4.19, 1.13) for the
 * signed-in member only, built with the discovery cards' visibility rules.
 * Read-only: it never records any card state.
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
