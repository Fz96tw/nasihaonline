import { z } from "zod";

/** POST /api/me/engagement-cards — what the member did with a Spotlight card (§4.19). */
export const engagementCardActionSchema = z.object({
  // Keys look like "help:{threadId}", "people:2026-W50" or "onboarding:profile".
  cardKey: z
    .string()
    .min(3)
    .max(200)
    .regex(/^[a-z-]+:[A-Za-z0-9_:.\-]+$/, "Invalid card key"),
  action: z.enum(["shown", "seen", "acted", "opted_out"]),
});

export type EngagementCardActionValues = z.infer<typeof engagementCardActionSchema>;

/** POST /api/me/spotlight — a deck was shown, or closed (engaged = the member tapped something). */
export const spotlightDeckEventSchema = z.discriminatedUnion("event", [
  z.object({ event: z.literal("shown") }),
  z.object({ event: z.literal("closed"), engaged: z.boolean() }),
]);

/** POST /api/me/spotlight/introduce — "Introduce yourself" to a member on a people card. Never a sender id. */
export const spotlightIntroduceSchema = z.object({
  recipientId: z.string().min(1).max(64).regex(/^[A-Za-z0-9_-]+$/, "Invalid member"),
});
