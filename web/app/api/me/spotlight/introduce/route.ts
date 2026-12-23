import { NextRequest, NextResponse } from "next/server";
import { AuthError, authErrorResponse, requireUser } from "@/lib/auth";
import { SendMessageError } from "@/lib/inbox-server";
import { rateLimit } from "@/lib/rate-limit";
import { MAX_INTRODUCTIONS_PER_HOUR } from "@/lib/spotlight";
import { IntroduceError, introduceMember } from "@/lib/spotlight-intro-server";
import { spotlightIntroduceSchema } from "@/lib/validation/engagement-cards";

/**
 * POST /api/me/spotlight/introduce — the Spotlight's one-tap "Introduce
 * yourself" (§4.19): sends a template Inbox message from the signed-in member
 * to a member their people card could offer. Always sent as the signed-in
 * member; the body names only the recipient. At most 10 an hour (429).
 */
export async function POST(request: NextRequest) {
  let user;
  try {
    user = await requireUser();
  } catch (error) {
    if (error instanceof AuthError) return authErrorResponse(error);
    throw error;
  }

  const parsed = spotlightIntroduceSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: parsed.error.flatten() }, { status: 400 });

  const { success } = await rateLimit(`spotlight-introduce:${user.id}`, { limit: MAX_INTRODUCTIONS_PER_HOUR, windowSeconds: 3600 });
  if (!success) {
    return NextResponse.json({ error: "You've sent a lot of introductions. Try again later." }, { status: 429 });
  }

  try {
    await introduceMember(user, parsed.data.recipientId, parsed.data.purpose);
  } catch (error) {
    if (error instanceof IntroduceError || error instanceof SendMessageError) {
      // The inbox's 403 (no access) is reported as 404, like a missing member.
      const status = error.status === 403 ? 404 : error.status;
      return NextResponse.json({ error: error.message }, { status });
    }
    throw error;
  }
  return NextResponse.json({ ok: true });
}
