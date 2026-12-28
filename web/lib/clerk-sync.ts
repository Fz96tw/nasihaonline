import { createClerkClient } from "@clerk/nextjs/server";
import { db } from "@/lib/db";
import { normalizeProfileLink } from "@/lib/profile-link";
import { ApplicationStatus, Role, Tier } from "@/lib/generated/prisma/enums";
import type { UserModel } from "@/lib/generated/prisma/models/User";
import { enqueueProfileIndexSync } from "@/lib/queues/search-index-queue";

const clerk = createClerkClient({ secretKey: process.env.CLERK_SECRET_KEY });

const KNOWN_ROLES = new Set<string>(Object.values(Role));
const KNOWN_TIERS = new Set<string>(Object.values(Tier));

function roleFromMetadata(publicMetadata: Record<string, unknown>): Role {
  const role = publicMetadata.role;
  return typeof role === "string" && KNOWN_ROLES.has(role) ? (role as Role) : Role.applicant;
}

function tierFromMetadata(publicMetadata: Record<string, unknown>): Tier | undefined {
  const tier = publicMetadata.tier;
  return typeof tier === "string" && KNOWN_TIERS.has(tier) ? (tier as Tier) : undefined;
}

function nameFromMetadata(publicMetadata: Record<string, unknown>): string | undefined {
  const name = publicMetadata.name;
  return typeof name === "string" && name.trim() ? name : undefined;
}

/**
 * The Profile row is only nested-created on first insert (the `create`
 * branch below), never touched on `update` — later Clerk metadata syncs
 * (e.g. a role/tier change) shouldn't reset profile fields a member has
 * since filled in via the (future) Profile domain UI, §4.3. `name` follows
 * the same rule: it's seeded from the invitation's metadata (see
 * provisionMemberAccount) only on creation, then owned entirely by the
 * member via PATCH /api/profile — a later metadata sync must not clobber
 * an edit they've made there.
 *
 * The Profile is pre-filled (create branch only, same rationale) from the
 * applicant's own approved MembershipApplication where the two overlap
 * (country/region, professional title, LinkedIn) — /join already asked for
 * these once (§3.1); the first-sign-in onboarding gate (§4.3) should only
 * be asking for what's genuinely still missing, not fields the member
 * already answered.
 */
export async function upsertUserFromClerkData(
  clerkUserId: string,
  email: string,
  publicMetadata: Record<string, unknown>,
): Promise<UserModel> {
  const approvedApplication = await db.membershipApplication.findFirst({
    where: { email, status: ApplicationStatus.approved },
    orderBy: { createdAt: "desc" },
  });

  let user: UserModel;
  try {
    user = await db.user.upsert({
      where: { clerkUserId },
      create: {
        clerkUserId,
        email,
        name: nameFromMetadata(publicMetadata),
        role: roleFromMetadata(publicMetadata),
        tier: tierFromMetadata(publicMetadata),
        requiresProfileOnboarding: true,
        profile: {
          create: {
            // New members start in every community (and any added later);
            // they narrow it themselves via the header's community edit.
            followsAllCommunities: true,
            countryRegion: approvedApplication?.countryRegion || undefined,
            titleSpecialty: approvedApplication?.professionalTitle || undefined,
            linkedinUrl: normalizeProfileLink(approvedApplication?.linkedinUrl ?? "") || undefined,
          },
        },
      },
      update: { email, role: roleFromMetadata(publicMetadata), tier: tierFromMetadata(publicMetadata) },
    });
  } catch (error) {
    // A brand-new session's first page load fires several concurrent RSC
    // requests, each calling this function before any has committed a row
    // for this clerkUserId yet. Prisma's upsert compiles to
    // INSERT ... ON CONFLICT ("clerkUserId") DO UPDATE, which only guards
    // the clerkUserId arbiter — a concurrent insert racing on the separate
    // `email` unique constraint still raises a hard P2002 instead of being
    // absorbed by ON CONFLICT. A P2002 here can only mean a concurrent call
    // already created the row for this clerkUserId, so just fetch it.
    const isDuplicate =
      typeof error === "object" && error !== null && "code" in error && (error as { code?: string }).code === "P2002";
    if (!isDuplicate) throw error;
    user = await db.user.findUniqueOrThrow({ where: { clerkUserId } });
  }

  // The nested Profile row above (create branch only) was otherwise never
  // enqueued for Meilisearch indexing — enqueueProfileIndexSync was only
  // ever called from the profile-edit/avatar-upload routes, so a brand-new
  // member stayed invisible to every search-backed feature (Directory
  // search, @-mention autocomplete, the restricted-event invitee picker)
  // until they happened to edit their profile. Enqueuing on every upsert
  // (not just create) is deliberately simple and idempotent — the worker
  // re-derives eligibility from the DB regardless of what triggered it —
  // rather than threading a "was this a create" flag through here.
  await enqueueProfileIndexSync(user.id);

  return user;
}

/**
 * Fallback for when the user.created/updated webhook hasn't landed yet
 * (misconfigured secret, endpoint unreachable, delivery delay/failure):
 * fetches the Clerk user directly and upserts on read, so a webhook
 * hiccup can't permanently strand an otherwise-valid session — see
 * getSessionUser() in lib/auth.ts, which calls this as a fallback.
 */
export async function syncUserFromClerk(clerkUserId: string): Promise<UserModel | null> {
  const clerkUser = await clerk.users.getUser(clerkUserId).catch(() => null);
  if (!clerkUser) return null;

  const primaryEmail =
    clerkUser.emailAddresses.find((e) => e.id === clerkUser.primaryEmailAddressId) ??
    clerkUser.emailAddresses[0];
  if (!primaryEmail) return null;

  return upsertUserFromClerkData(
    clerkUserId,
    primaryEmail.emailAddress,
    clerkUser.publicMetadata,
  );
}
