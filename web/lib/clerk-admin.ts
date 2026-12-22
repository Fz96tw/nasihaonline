import { createClerkClient } from "@clerk/nextjs/server";
import type { Role, Tier } from "@/lib/generated/prisma/enums";

const clerk = createClerkClient({ secretKey: process.env.CLERK_SECRET_KEY });

/**
 * The only supported way a Clerk account is ever created for Nasiha:
 * server-side, via Clerk's backend API, never through Clerk's hosted
 * sign-up UI (which stays disabled at the Clerk project level). Called by
 * the admin-approval flow (app/api/admin/applications/[id]/route.ts) once
 * a tier/role is assigned to an applicant, and by
 * scripts/create-test-user.ts to provision a test account.
 *
 * The invited user sets their own password via Clerk's hosted invitation
 * flow, so no plaintext password ever exists in Nasiha's systems. `role`
 * and `tier` ride along in publicMetadata so the user.created webhook
 * (lib/clerk-sync.ts) can assign them to the local User row it creates.
 * `firstName`/`lastName` ride along the same way so that row gets a `name`
 * on creation without asking the applicant to type it again during
 * accept-invite — they already gave it on the application form.
 *
 * redirectUrl points at our own /accept-invite (a <SignUp/> mount) rather
 * than leaving Clerk to default to its generic hosted Account Portal —
 * the ticket Clerk issues here is a sign-up ticket (setting an initial
 * password for a brand-new account), which needs a <SignUp/>-shaped form;
 * <SignIn/> can't render that step. Restricted mode still rejects anyone
 * without a valid ticket at /accept-invite, so this doesn't reopen
 * self-serve registration.
 *
 * notify: false stops Clerk from sending its own invitation email — those
 * count against Clerk's dev-instance monthly email cap independently of
 * the email-verification/device-code toggles in the Clerk dashboard, so
 * disabling those doesn't stop them. With notify: false, Clerk returns the
 * accept-invite `url` on the response instead, which the caller forwards
 * via the app's own Resend-based welcome email.
 */
export async function provisionMemberAccount(
  email: string,
  role: Role,
  tier?: Tier,
  firstName?: string,
  lastName?: string,
) {
  const name = [firstName, lastName].filter(Boolean).join(" ") || undefined;
  return clerk.invitations.createInvitation({
    emailAddress: email,
    publicMetadata: { role, ...(tier ? { tier } : {}), ...(name ? { name } : {}) },
    ignoreExisting: true,
    redirectUrl: `${process.env.NEXT_PUBLIC_APP_URL}/accept-invite`,
    notify: false,
  });
}

/**
 * Re-issues a sign-up ticket for an applicant who was already approved but
 * never completed (or never received) the original invite — e.g. the
 * welcome email bounced/never sent, or the link expired. Clerk only ever
 * returns an invitation's `url` once, at creation time, so there's no way
 * to fetch the original link back; revoking any still-pending invitation
 * for this email and creating a fresh one is the only way to get a new,
 * valid `url` to re-send. Safe to call even if no prior invitation exists
 * (ignoreExisting: true) or if one was already revoked/expired/accepted —
 * Clerk just issues a new one regardless.
 */
export async function resendMemberInvitation(
  email: string,
  role: Role,
  tier?: Tier,
  firstName?: string,
  lastName?: string,
) {
  const { data: pending } = await clerk.invitations.getInvitationList({
    query: email,
    status: "pending",
  });
  await Promise.all(
    pending
      .filter((invitation) => invitation.emailAddress === email)
      .map((invitation) => clerk.invitations.revokeInvitation(invitation.id)),
  );

  return provisionMemberAccount(email, role, tier, firstName, lastName);
}

/**
 * Role/tier is sourced from Clerk's publicMetadata on every user.updated
 * webhook (lib/clerk-sync.ts's roleFromMetadata/tierFromMetadata) — a role
 * change written only to Postgres would get silently overwritten by the
 * next such webhook. This keeps the two in sync whenever an admin edits
 * role/tier from /admin/users, the same way provisionMemberAccount already
 * does for a brand-new invitation.
 */
export async function syncUserRoleTierToClerk(clerkUserId: string, role: Role, tier: Tier | null) {
  await clerk.users.updateUserMetadata(clerkUserId, {
    publicMetadata: tier ? { role, tier } : { role, tier: null },
  });
}

export class EmailInUseError extends Error {
  constructor() {
    super("That email address is already used by another account.");
  }
}

function clerkErrorCodes(error: unknown): string[] {
  const errors = (error as { errors?: Array<{ code?: string }> })?.errors;
  return Array.isArray(errors) ? errors.map((e) => e.code ?? "") : [];
}

/**
 * Makes `newEmail` the Clerk user's verified primary address and removes
 * every other address, so the old one can no longer be used to sign in.
 * Callers are responsible for having verified the address (member flow:
 * a code sent to it) or vouching for it (admin override). Creating it as
 * primary in one call means every user.updated webhook Clerk fires along
 * the way already carries the new primary — the webhook's upsert never
 * writes the old address back over ours.
 */
export async function setClerkPrimaryEmail(clerkUserId: string, newEmail: string) {
  const user = await clerk.users.getUser(clerkUserId);
  const existing = user.emailAddresses.find(
    (address) => address.emailAddress.toLowerCase() === newEmail,
  );

  let primaryId: string;
  if (existing) {
    await clerk.emailAddresses.updateEmailAddress(existing.id, { verified: true, primary: true });
    primaryId = existing.id;
  } else {
    try {
      const created = await clerk.emailAddresses.createEmailAddress({
        userId: clerkUserId,
        emailAddress: newEmail,
        verified: true,
        primary: true,
      });
      primaryId = created.id;
    } catch (error) {
      const codes = clerkErrorCodes(error);
      if (codes.includes("form_identifier_exists") || codes.includes("email_address_exists")) {
        throw new EmailInUseError();
      }
      throw error;
    }
  }

  // Best-effort: an address tied to a social login can refuse deletion; the
  // switch has already happened (new primary), so don't fail it over that.
  for (const address of user.emailAddresses) {
    if (address.id === primaryId) continue;
    await clerk.emailAddresses.deleteEmailAddress(address.id).catch((error) => {
      console.warn(`[clerk] Could not remove old email address ${address.id}`, error);
    });
  }
}

/** Whether the Clerk user has a password at all, and if so whether `password` is it. */
export async function checkClerkPassword(
  clerkUserId: string,
  password: string | undefined,
): Promise<"ok" | "wrong" | "no_password"> {
  const user = await clerk.users.getUser(clerkUserId);
  if (!user.passwordEnabled) return "no_password";
  if (!password) return "wrong";
  try {
    await clerk.users.verifyPassword({ userId: clerkUserId, password });
    return "ok";
  } catch {
    return "wrong";
  }
}

/**
 * Clerk-first deletion, same convention as syncUserRoleTierToClerk: Clerk is
 * the source of truth for the account, so it goes first. This also fires
 * Clerk's own user.deleted webhook (app/api/webhooks/clerk/route.ts), which
 * best-effort deletes the local User row too — harmless double-delete since
 * the admin route deletes the row itself rather than waiting on that async
 * webhook. Tolerates the account already being gone from Clerk.
 */
export async function deleteClerkUser(clerkUserId: string) {
  try {
    await clerk.users.deleteUser(clerkUserId);
  } catch (error) {
    const status = (error as { status?: number })?.status;
    if (status !== 404) throw error;
  }
}
