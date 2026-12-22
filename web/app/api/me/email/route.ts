import { NextRequest, NextResponse } from "next/server";
import { AuthError, authErrorResponse, requireUser } from "@/lib/auth";
import { rateLimit } from "@/lib/rate-limit";
import { checkClerkPassword } from "@/lib/clerk-admin";
import {
  EmailChangeError,
  EmailInUseError,
  confirmEmailChange,
  startEmailChange,
} from "@/lib/email-change-server";
import { emailChangeActionSchema } from "@/lib/validation/email-change";

/**
 * POST /api/me/email — the signed-in member changes their own sign-in
 * email (/settings → Change Email). Always the caller's own account; never
 * accepts a user id. Admins changing someone else's go through
 * PATCH /api/admin/users/[id] instead.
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
      // Each start sends an email and checks a password — cap both.
      const limit = await rateLimit(`email-change-start:${user.id}`, { limit: 5, windowSeconds: 60 * 60 });
      if (!limit.success) {
        return NextResponse.json(
          { error: "Too many attempts. Please wait an hour and try again." },
          { status: 429 },
        );
      }

      const password = await checkClerkPassword(user.clerkUserId, parsed.data.currentPassword);
      if (password === "wrong") {
        return NextResponse.json(
          { error: "That password isn't right.", field: "currentPassword" },
          { status: 400 },
        );
      }

      await startEmailChange(user, parsed.data.newEmail);
      return NextResponse.json({ ok: true, pendingEmail: parsed.data.newEmail });
    }

    const newEmail = await confirmEmailChange(user, parsed.data.code);
    return NextResponse.json({ ok: true, email: newEmail });
  } catch (error) {
    if (error instanceof EmailInUseError) {
      return NextResponse.json({ error: error.message, field: "newEmail" }, { status: 409 });
    }
    if (error instanceof EmailChangeError) {
      return NextResponse.json({ error: error.message }, { status: 400 });
    }
    throw error;
  }
}
