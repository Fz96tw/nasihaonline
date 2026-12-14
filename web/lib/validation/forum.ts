import { z } from "zod";
import { ForumThreadVisibility } from "@/lib/generated/prisma/enums";

// Member-Initiated Restricted Forum Threads (§4.13/§11.16) — `invitedUserIds`
// only matters when visibility is `invited` (a `community` thread ignores
// it), same "superRefine only on the restricted branch" shape as
// requireRestrictedEventInvariants in lib/validation/event.ts.
function requireRestrictedThreadInvariants(
  data: { visibility: ForumThreadVisibility; invitedUserIds: string[] },
  ctx: z.RefinementCtx,
) {
  if (data.visibility !== ForumThreadVisibility.invited) return;
  if (data.invitedUserIds.length === 0) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["invitedUserIds"],
      message: "Select at least one member to invite.",
    });
  }
}

/** Most skills a help request can ask for (same cap as peer review). */
export const MAX_HELP_SKILLS = 10;
const helpSkillIds = z.array(z.string()).max(MAX_HELP_SKILLS, `Pick at most ${MAX_HELP_SKILLS} skills`);

/**
 * "New Thread" body shape (§4.13) — shared between the client form
 * (zodResolver) and POST /api/forums/:forumId/threads's server-side parse,
 * same pattern as createKnowledgeItemSchema. Whether deidentificationConfirmed
 * is actually required depends on which forum the thread is going into,
 * which this schema doesn't know — that gate lives in createForumThread.
 */
export const createForumThreadSchema = z
  .object({
    title: z.string().trim().min(1, "Title is required").max(200),
    body: z.string().trim().min(1, "Post can't be empty").max(10000),
    deidentificationConfirmed: z.boolean(),
    visibility: z.nativeEnum(ForumThreadVisibility),
    invitedUserIds: z.array(z.string()),
    // Optional, multi-select "Topics" (community-based-categorization
    // initiative, objective 6) — no minimum, unlike Event/KnowledgeItem's
    // required community tag; the thread's forum already doubles as the
    // required top-level classification.
    categoryIds: z.array(z.string()),
    // "I'm asking for help" (§4.19). Optional so other callers (MCP, group
    // messages) needn't send it.
    isHelpRequest: z.boolean().optional(),
    // Skills a help request asks for (Skill catalog). Optional; ignored on
    // a thread that isn't a help request.
    skillIds: helpSkillIds.optional(),
  })
  .superRefine(requireRestrictedThreadInvariants);

export type CreateForumThreadValues = z.infer<typeof createForumThreadSchema>;

/**
 * PATCH /api/forums/threads/:threadId/invitees body shape — mirrors
 * updateKnowledgeItemInvitees's route-level inline schema, promoted here so
 * it sits next to createForumThreadSchema.
 */
export const updateForumThreadInviteesSchema = z.object({
  addUserIds: z.array(z.string()).default([]),
  removeUserIds: z.array(z.string()).default([]),
});

export type UpdateForumThreadInviteesValues = z.infer<typeof updateForumThreadInviteesSchema>;

/**
 * POST /api/forums/threads/:threadId/posts body shape (§4.13). A top-level
 * reply omits parentId; replying to a specific post sets it — the server
 * verifies that post belongs to the same thread before nesting under it,
 * same "trust but verify the thread" pattern as createCommentSchema.
 */
export const createForumPostSchema = z.object({
  body: z.string().trim().min(1, "Reply can't be empty").max(10000),
  parentId: z.string().trim().min(1).nullable(),
  deidentificationConfirmed: z.boolean(),
});

export type CreateForumPostValues = z.infer<typeof createForumPostSchema>;

/**
 * PATCH /api/forums/posts/:postId body shape — body-only edit, shared by
 * the opening ForumPost and any reply (both are the same ForumPost row
 * shape; only body is ever mutable after posting).
 */
export const updateForumPostSchema = z.object({
  body: z.string().trim().min(1, "Post can't be empty").max(10000),
});

export type UpdateForumPostValues = z.infer<typeof updateForumPostSchema>;

/**
 * PATCH /api/forums/threads/:threadId body shape — title, audience,
 * destination forum ("Post to"/"Category") and Topics edit for a standalone
 * thread. Reuses requireRestrictedThreadInvariants exactly as
 * createForumThreadSchema does. When the thread is already `invited` and
 * staying `invited`, the client pre-fills invitedUserIds with the thread's
 * current roster purely to satisfy this invariant — updateForumThread
 * ignores the field entirely in that case (roster changes keep going
 * through the existing PATCH .../invitees endpoint). Like create, whether
 * deidentificationConfirmed is required depends on the destination forum,
 * so that gate lives in updateForumThread (only on a move into Clinical
 * Discussions).
 */
export const updateForumThreadSchema = z
  .object({
    title: z.string().trim().min(1, "Title is required").max(200),
    visibility: z.nativeEnum(ForumThreadVisibility),
    invitedUserIds: z.array(z.string()),
    forumId: z.string().trim().min(1),
    categoryIds: z.array(z.string()),
    deidentificationConfirmed: z.boolean(),
    // Omitted = leave the thread's flag as it is.
    isHelpRequest: z.boolean().optional(),
    // Omitted = leave the thread's skills as they are (cleared anyway when
    // the thread is no longer a help request).
    skillIds: helpSkillIds.optional(),
  })
  .superRefine(requireRestrictedThreadInvariants);

export type UpdateForumThreadValues = z.infer<typeof updateForumThreadSchema>;
