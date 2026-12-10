import { z } from "zod";

/** POST /api/me/engagement-cards — what the member did with a Your Nasiha card (§4.19). */
export const engagementCardActionSchema = z.object({
  // Keys look like "meeting-request:{id}:{messageId}" or "onboarding:profile".
  cardKey: z
    .string()
    .min(3)
    .max(200)
    .regex(/^[a-z-]+:[A-Za-z0-9_:.\-]+$/, "Invalid card key"),
  action: z.enum(["shown", "dismissed", "hidden", "acted", "opted_out"]),
});

export type EngagementCardActionValues = z.infer<typeof engagementCardActionSchema>;
