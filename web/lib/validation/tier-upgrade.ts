import { z } from "zod";
import { Tier } from "@/lib/generated/prisma/enums";

/** Tiers a Friend can ask to move up to — every tier with Inbox access (INBOX_TIERS). */
export const UPGRADE_TARGET_TIERS = [Tier.associate, Tier.student, Tier.active] as const;

/**
 * In-app Friend → full-tier upgrade request (/profile/upgrade). The account
 * already identifies the member (email comes from the session, never the
 * body), so this asks only for what the Board reviews on plus a reason.
 */
export const tierUpgradeRequestSchema = z.object({
  requestedTier: z.enum(UPGRADE_TARGET_TIERS, { message: "Select the tier you'd like to move to" }),
  firstName: z.string().trim().min(1, "First name is required").max(100),
  lastName: z.string().trim().min(1, "Last name is required").max(100),
  professionalTitle: z.string().trim().min(1, "Professional title / occupation is required").max(200),
  // Optional, same as on /join.
  linkedinUrl: z.string().trim().max(500),
  countryRegion: z.string().trim().min(1, "Country / region is required").max(120),
  expertiseToShare: z.string().trim().max(2000),
  whyJoin: z.string().trim().min(1, "Tell the Board a little about why you'd like to upgrade").max(2000),
});

export type TierUpgradeRequestValues = z.infer<typeof tierUpgradeRequestSchema>;
