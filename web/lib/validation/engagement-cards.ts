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

/** POST /api/me/spotlight/introduce — "Send a hello" to a member on a people card. Never a sender id. */
export const spotlightIntroduceSchema = z.object({
  recipientId: z.string().min(1).max(64).regex(/^[A-Za-z0-9_-]+$/, "Invalid member"),
  /** Mentors available's "Ask about mentoring": only to a member open to mentoring, with the mentoring template. */
  purpose: z.enum(["mentoring"]).optional(),
});

/**
 * POST /api/me/spotlight/visit — the rail items the Spotlight tab just put on
 * screen (1.15), so they stop counting as new on every device. Always the
 * signed-in member's own rows: there's no user id.
 */
export const spotlightVisitSchema = z.object({
  items: z
    .array(
      z.object({
        kind: z.enum(["help", "unanswered", "people", "mentors", "new-members"]),
        id: z.string().min(1).max(64).regex(/^[A-Za-z0-9_-]+$/, "Invalid item"),
      }),
    )
    // Five rails of at most RAIL_MAX_ITEMS (12) each.
    .max(60),
});
