import { NextRequest, NextResponse } from "next/server";
import { AuthError, authErrorResponse, requireUser } from "@/lib/auth";
import {
  EmailChangeError,
  EmailChangeRateLimitedError,
  EmailInUseError,
  WrongPasswordError,
  confirmEmailChange,
  requestEmailChange,
} from "@/lib/email-change-server";
import { emailChangeActionSchema } from "@/lib/validation/email-change";

/**
 * POST /api/me/email — the signed-in member changes their own sign-in
 * email (/settings → Change Email). Always the caller's own account; never
 * accepts a user id. Admins changing someone else's go through
 * PATCH /api/admin/users/[id] instead. The rules (rate limit, password,
 * code) live in lib/email-change.ts.
 */
export async function POST(request: NextRequest) {
  let user;
  try {
    user = await requireUser();
  } catch (error) {
    if (error instanceof AuthError) return authErrorResponse(error);
    throw error;
  }

  const parsed = emailChangeActionSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    const message = parsed.error.issues[0]?.message ?? "Invalid request";
    return NextResponse.json({ error: message }, { status: 400 });
  }

  try {
    if (parsed.data.action === "start") {
      const pendingEmail = await requestEmailChange(user, {
        newEmail: parsed.data.newEmail,
        currentPassword: parsed.data.currentPassword,
      });
      return NextResponse.json({ ok: true, pendingEmail });
    }

    const email = await confirmEmailChange(user, parsed.data.code);
    return NextResponse.json({ ok: true, email });
  } catch (error) {
    if (error instanceof EmailChangeRateLimitedError) {
      return NextResponse.json({ error: error.message }, { status: 429 });
    }
    if (error instanceof WrongPasswordError) {
      return NextResponse.json({ error: error.message, field: "currentPassword" }, { status: 400 });
    }
    if (error instanceof EmailInUseError) {
      return NextResponse.json({ error: error.message, field: "newEmail" }, { status: 409 });
    }
    if (error instanceof EmailChangeError) {
      return NextResponse.json({ error: error.message }, { status: 400 });
    }
    throw error;
  }
}
