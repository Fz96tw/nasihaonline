import "server-only";
import { db } from "@/lib/db";
import { ApplicationStatus, NotificationType, Role, Tier } from "@/lib/generated/prisma/enums";
import type { MembershipApplicationModel } from "@/lib/generated/prisma/models/MembershipApplication";
import type { UserModel } from "@/lib/generated/prisma/models/User";
import { createNotification } from "@/lib/notifications-server";
import { recordAdminAction } from "@/lib/audit-server";
import { sendTierUpgradeDecisionEmail } from "@/lib/email";
import { normalizeProfileLink } from "@/lib/profile-link";
import { UPGRADE_PATH } from "@/lib/tier-upgrade";
import { TIER_LABELS } from "@/lib/validation/application-review";
import type { TierUpgradeRequestValues } from "@/lib/validation/tier-upgrade";

/**
 * Friend → full-tier upgrade requests (PRD §3.5). A request is an ordinary
 * MembershipApplication with upgradeFromUserId set, so it shows up in the
 * existing /admin/applications queue; approving one changes the existing
 * User's tier in place instead of provisioning a new Clerk account.
 */

export { UPGRADE_PATH } from "@/lib/tier-upgrade";

const PENDING_STATUSES: ApplicationStatus[] = [ApplicationStatus.submitted, ApplicationStatus.under_review];

export class TierUpgradeError extends Error {
  constructor(
    public readonly status: 403 | 409,
    message: string,
  ) {
    super(message);
  }
}

export function getPendingTierUpgrade(userId: string) {
  return db.membershipApplication.findFirst({
    where: { upgradeFromUserId: userId, status: { in: PENDING_STATUSES } },
    orderBy: { createdAt: "desc" },
  });
}

function splitName(name: string | null | undefined): { firstName: string; lastName: string } {
  const parts = (name ?? "").trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return { firstName: "", lastName: "" };
  return { firstName: parts[0], lastName: parts.slice(1).join(" ") };
}

/** Form defaults for /profile/upgrade, taken from the member's account and Profile. */
export async function getTierUpgradeFormDefaults(user: Pick<UserModel, "id" | "name">): Promise<TierUpgradeRequestValues> {
  const profile = await db.profile.findUnique({
    where: { userId: user.id },
    select: { titleSpecialty: true, linkedinUrl: true, countryRegion: true, expertiseAreas: true },
  });
  return {
    requestedTier: Tier.associate,
    ...splitName(user.name),
    professionalTitle: profile?.titleSpecialty ?? "",
    linkedinUrl: profile?.linkedinUrl ?? "",
    countryRegion: profile?.countryRegion ?? "",
    expertiseToShare: (profile?.expertiseAreas ?? []).join(", "),
    whyJoin: "",
  };
}

/**
 * Creates the upgrade request. Only a Friend can ask (403 otherwise), and
 * only one request may be pending at a time (409).
 */
export async function submitTierUpgradeRequest(
  user: Pick<UserModel, "id" | "email" | "tier">,
  input: TierUpgradeRequestValues,
): Promise<MembershipApplicationModel> {
  if (user.tier !== Tier.friend) {
    throw new TierUpgradeError(403, "Only Friends of NASIHA can request a membership upgrade.");
  }
  if (await getPendingTierUpgrade(user.id)) {
    throw new TierUpgradeError(409, "Your upgrade request is already under review.");
  }

  return db.membershipApplication.create({
    data: {
      upgradeFromUserId: user.id,
      email: user.email,
      firstName: input.firstName,
      lastName: input.lastName,
      professionalTitle: input.professionalTitle,
      linkedinUrl: normalizeProfileLink(input.linkedinUrl) || null,
      countryRegion: input.countryRegion,
      requestedTier: input.requestedTier,
      expertiseToShare: input.expertiseToShare || null,
      whyJoin: input.whyJoin,
      // No DB default on these list columns — /join blanks them the same way.
      availability: [],
      interestAreas: [],
      // They accepted the Code of Conduct when they joined as a Friend; the
      // column is required, so record the request time as the re-affirmation.
      codeOfConductAcceptedAt: new Date(),
    },
  });
}

type Admin = Pick<UserModel, "id" | "email">;
type ClerkTierSync = (clerkUserId: string, role: Role, tier: Tier | null) => Promise<unknown>;

async function upgradeSubject(application: MembershipApplicationModel) {
  if (!application.upgradeFromUserId) throw new Error("Not a tier-upgrade application");
  return db.user.findUniqueOrThrow({ where: { id: application.upgradeFromUserId } });
}

const firstNameOf = (user: UserModel, application: MembershipApplicationModel) =>
  splitName(user.name).firstName || application.firstName;

/**
 * Approves an upgrade: the member's existing account moves to `tier` (Clerk
 * metadata first, same convention as the admin user-edit route, so the DB
 * never diverges from what Clerk will re-sync), with a TierHistory row,
 * admin audit entry, bell notification and email. No invite is sent.
 */
export async function approveTierUpgrade(
  admin: Admin,
  application: MembershipApplicationModel,
  tier: Tier,
  syncToClerk: ClerkTierSync,
): Promise<MembershipApplicationModel> {
  const member = await upgradeSubject(application);
  await syncToClerk(member.clerkUserId, member.role, tier);

  const updated = await db.$transaction(async (tx) => {
    const application_ = await tx.membershipApplication.update({
      where: { id: application.id },
      data: { status: ApplicationStatus.approved, assignedTier: tier, reviewedAt: new Date(), reviewedByEmail: admin.email },
    });
    await tx.user.update({ where: { id: member.id }, data: { tier } });
    if (member.tier !== tier) {
      await tx.tierHistory.create({
        data: {
          userId: member.id,
          fromTier: member.tier,
          toTier: tier,
          changedByUserId: admin.id,
          reason: "Approved tier-upgrade request",
        },
      });
    }
    await createNotification(
      {
        recipientId: member.id,
        type: NotificationType.tier_upgrade_decision,
        message: `Your upgrade request was approved — you're now a(n) ${TIER_LABELS[tier]}. You can now message members.`,
        link: "/inbox",
      },
      tx,
    );
    await recordAdminAction(
      { actorId: admin.id, action: "application.upgrade_approved", entityType: "MembershipApplication", entityId: application.id },
      tx,
    );
    return application_;
  });

  await sendTierUpgradeDecisionEmail(member.email, firstNameOf(member, application), {
    approved: true,
    tierLabel: TIER_LABELS[tier],
  });
  return updated;
}

/** Rejects an upgrade: the member stays a Friend and is told by bell and email. */
export async function rejectTierUpgrade(
  admin: Admin,
  application: MembershipApplicationModel,
  adminNote: string,
  visibleToApplicant: boolean,
): Promise<MembershipApplicationModel> {
  const member = await upgradeSubject(application);
  const tierLabel = application.requestedTier ? TIER_LABELS[application.requestedTier] : "full member";

  const updated = await db.$transaction(async (tx) => {
    const application_ = await tx.membershipApplication.update({
      where: { id: application.id },
      data: {
        status: ApplicationStatus.rejected,
        adminNote,
        adminNoteVisibleToApplicant: visibleToApplicant,
        reviewedAt: new Date(),
        reviewedByEmail: admin.email,
      },
    });
    await createNotification(
      {
        recipientId: member.id,
        type: NotificationType.tier_upgrade_decision,
        message: "Your membership upgrade request wasn't approved this time. You remain a Friend of NASIHA.",
        link: UPGRADE_PATH,
      },
      tx,
    );
    await recordAdminAction(
      { actorId: admin.id, action: "application.upgrade_rejected", entityType: "MembershipApplication", entityId: application.id },
      tx,
    );
    return application_;
  });

  await sendTierUpgradeDecisionEmail(member.email, firstNameOf(member, application), {
    approved: false,
    tierLabel,
    note: visibleToApplicant ? adminNote : null,
  });
  return updated;
}
