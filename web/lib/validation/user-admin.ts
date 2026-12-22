import { z } from "zod";
import { Role, Tier } from "@/lib/generated/prisma/enums";
import { newEmailSchema } from "@/lib/validation/email-change";

export const ROLE_LABELS: Record<Role, string> = {
  [Role.guest]: "Guest",
  [Role.applicant]: "Applicant",
  [Role.member]: "Member",
  [Role.moderator]: "Moderator",
  [Role.admin]: "Admin",
};

export const ROLE_BADGE_VARIANT: Record<Role, "success" | "info" | "warning" | "neutral" | "danger"> = {
  [Role.guest]: "neutral",
  [Role.applicant]: "neutral",
  [Role.member]: "success",
  [Role.moderator]: "info",
  [Role.admin]: "danger",
};

export const updateRoleTierActionSchema = z.object({
  action: z.literal("update_role_tier"),
  role: z.nativeEnum(Role),
  tier: z.nativeEnum(Tier).nullable(),
  // Optional context for the tier-history audit row (§7.3) — only
  // meaningful when tier actually changes; ignored otherwise.
  reason: z.string().trim().max(500).optional(),
});

export const suspendActionSchema = z.object({ action: z.literal("suspend") });
export const reinstateActionSchema = z.object({ action: z.literal("reinstate") });
// Admin override of a member's sign-in email — no code to the new address,
// the admin vouches for it (e.g. the member lost access to the old inbox).
export const changeEmailActionSchema = z.object({
  action: z.literal("change_email"),
  newEmail: newEmailSchema,
});

export const userAdminActionSchema = z.discriminatedUnion("action", [
  updateRoleTierActionSchema,
  suspendActionSchema,
  reinstateActionSchema,
  changeEmailActionSchema,
]);

export type UserAdminAction = z.infer<typeof userAdminActionSchema>;
