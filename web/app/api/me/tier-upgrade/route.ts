import { NextRequest, NextResponse } from "next/server";
import { AuthError, authErrorResponse, requireUser } from "@/lib/auth";
import { TierUpgradeError, submitTierUpgradeRequest } from "@/lib/tier-upgrade-server";
import { tierUpgradeRequestSchema } from "@/lib/validation/tier-upgrade";

/**
 * POST /api/me/tier-upgrade — a signed-in Friend asks the Board to move them
 * to Associate, Student or Active (/profile/upgrade). Always the caller's own
 * account: email and user come from the session, never the body. 401 when
 * signed out, 403 for anyone who isn't a Friend, 409 if a request is already
 * pending.
 */
export async function POST(request: NextRequest) {
  let user;
  try {
    user = await requireUser();
  } catch (error) {
    if (error instanceof AuthError) return authErrorResponse(error);
    throw error;
  }

  const parsed = tierUpgradeRequestSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: parsed.error.flatten() }, { status: 400 });
  }

  try {
    const application = await submitTierUpgradeRequest(user, parsed.data);
    return NextResponse.json({ id: application.id }, { status: 201 });
  } catch (error) {
    if (error instanceof TierUpgradeError) {
      return NextResponse.json({ error: error.message }, { status: error.status });
    }
    throw error;
  }
}
