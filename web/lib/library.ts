// Client-safe Knowledge Library types/constants (PRD §4.9) — kept separate
// from library-server.ts so client components can import them without
// pulling in the "server-only" query logic, same split as lib/events.ts.
import { KnowledgeContentType, KnowledgeLevel, KnowledgeStatus, KnowledgeVisibility } from "@/lib/generated/prisma/enums";

export const CONTENT_TYPE_LABELS: Record<KnowledgeContentType, string> = {
  [KnowledgeContentType.recorded_lecture]: "Recorded Lecture",
  [KnowledgeContentType.article]: "Article / Summary",
  [KnowledgeContentType.case_study]: "Case Study",
  [KnowledgeContentType.guideline]: "Guideline",
  [KnowledgeContentType.blog_post]: "Blog Post",
};

export const LEVEL_LABELS: Record<KnowledgeLevel, string> = {
  [KnowledgeLevel.student_friendly]: "Student-Friendly",
  [KnowledgeLevel.early_career]: "Early Career",
  [KnowledgeLevel.advanced]: "Advanced",
  [KnowledgeLevel.all_levels]: "All Levels",
};

export const STATUS_LABELS: Record<KnowledgeStatus, string> = {
  [KnowledgeStatus.draft]: "Draft",
  [KnowledgeStatus.pending_review]: "Pending Review",
  [KnowledgeStatus.published]: "Published",
  [KnowledgeStatus.flagged]: "Flagged",
  [KnowledgeStatus.rejected]: "Rejected",
  [KnowledgeStatus.unpublished]: "Unpublished",
};

export const STATUS_BADGE_VARIANT: Record<KnowledgeStatus, "neutral" | "success" | "warning" | "danger" | "info"> = {
  [KnowledgeStatus.draft]: "neutral",
  [KnowledgeStatus.pending_review]: "warning",
  [KnowledgeStatus.published]: "success",
  [KnowledgeStatus.flagged]: "danger",
  [KnowledgeStatus.rejected]: "danger",
  [KnowledgeStatus.unpublished]: "neutral",
};

export type KnowledgeCategoryOption = {
  id: string;
  name: string;
  slug: string;
  communityId: string;
};

export type KnowledgeTagOption = {
  id: string;
  name: string;
  slug: string;
};

/** /library/mine — a submitter's own item, at any status. */
export type MySubmission = {
  id: string;
  title: string;
  contentType: KnowledgeContentType;
  status: KnowledgeStatus;
  categories: { name: string }[];
  createdAt: string;
  /** Last save — /library/mine and /my-posts show it for a still-draft item (see activityDate). */
  updatedAt: string;
  /** Null until a Steward publishes it. */
  publishedAt: string | null;
  // See KnowledgeItemDetail.hasEarnedHours.
  hasEarnedHours: boolean;
};

/** /library browse card (§4.9) — published or flagged items only. */
export type LibraryCard = {
  id: string;
  title: string;
  description: string;
  contentType: KnowledgeContentType;
  level: KnowledgeLevel;
  status: KnowledgeStatus;
  visibility: KnowledgeVisibility;
  categories: { name: string; slug: string }[];
  contributor: { id: string; name: string | null };
  createdAt: string;
  /** When a Steward published it — null for older items published before this was recorded; use postedAt() for the date to show/sort by. */
  publishedAt: string | null;
  youtubeUrl: string | null;
  // Custom cover image (§4.9), pre-resolved server-side to a proxied URL —
  // null means "no custom image", which renderers fall back to the video's
  // YouTube thumbnail for, not "broken image".
  heroImageUrl: string | null;
  // Overlay the title (white text, dark bottom-gradient scrim) directly on
  // heroImageUrl instead of rendering it separately — always false when
  // heroImageUrl is null (server-enforced, see createKnowledgeItem/
  // updateKnowledgeItem).
  showTitleOverlay: boolean;
  // Alternative to `attachment` for article/case_study/guideline items — a
  // link to a resource hosted elsewhere, mutually exclusive with it.
  externalUrl: string | null;
  // url is pre-resolved server-side (getKnowledgeDocumentUrl lives in the
  // server-only lib/storage.ts) so client components never need to import
  // that module themselves.
  attachment: { fileName: string; mimeType: string; url: string } | null;
  viewCount: number;
  // Reply count on the on-demand discussion thread, excluding the
  // auto-authored opening post — 0 when no thread has been started yet.
  commentCount: number;
  // Required, multi-select top-level classification (standardized onto
  // Events' EventCommunity shape) — every item has >=1, unlike `categories`
  // above which is now optional.
  communities: { id: string; name: string; slug: string }[];
};

export type LibrarySort = "recent" | "viewed" | "commented";

/**
 * /library/[id] detail page's data load (§4.9) — the browse card's fields
 * plus tags, the de-identification badge, and the on-demand discussion
 * thread's linkage (null forumThreadId means "Start a Discussion", not yet
 * started; forumReplyCount excludes the auto-authored opening post, same
 * derivation as MemberEvent.forumReplyCount).
 */
export type KnowledgeItemDetail = Omit<LibraryCard, "categories"> & {
  // Widened from LibraryCard's plain {name, slug} — the detail page also
  // surfaces which Community each category belongs to (community-based-
  // categorization initiative, objective 3), unlike the browse-grid card.
  categories: { name: string; slug: string; communityName: string }[];
  tags: { name: string; slug: string }[];
  deidentificationConfirmed: boolean;
  forumThreadId: string | null;
  forumReplyCount: number | null;
  viewCount: number;
  // Full rich-text (Tiptap) content — set only for contentType = blog_post.
  body: string | null;
  // Whether this item has already earned the contributor a ContributionEvent
  // (Knowledge Hours) — surfaced so the delete confirmation can reassure
  // them that credit already earned isn't lost by removing the resource.
  hasEarnedHours: boolean;
};

/**
 * A not-yet-live item (draft/pending_review/rejected) as its contributor
 * previews it on /library/[id] — same shape as KnowledgeItemDetail except
 * that a draft may not have picked a level yet.
 */
export type KnowledgeItemPreview = Omit<KnowledgeItemDetail, "level"> & { level: KnowledgeLevel | null };

/**
 * Full per-person invited-member roster for a restricted item's detail page
 * (Restricted Knowledge Library Submissions, Objective 05) — mirrors
 * EventRosterMember, minus the RSVP-derived `status` field: there's no
 * RSVP analog for the Library, so every invitee is presented flat, with no
 * per-person state to distinguish them by.
 */
export type KnowledgeItemRosterMember = {
  userId: string;
  name: string | null;
  avatarUrl: string | null;
};

/** /library/[id]/edit's data load — a submission's full editable field set, at any status. */
export type KnowledgeItemForEdit = {
  id: string;
  title: string;
  // Nullable only for a still-draft item — every other status has one
  // (submit-time validation requires it).
  description: string | null;
  // Full rich-text (Tiptap) content — set only for contentType = blog_post.
  body: string | null;
  contentType: KnowledgeContentType;
  // Nullable only for a still-draft item, same reason as `description`.
  level: KnowledgeLevel | null;
  status: KnowledgeStatus;
  communityIds: string[];
  categoryIds: string[];
  tagIds: string[];
  youtubeUrl: string | null;
  heroImageUrl: string | null;
  showTitleOverlay: boolean;
  externalUrl: string | null;
  deidentificationConfirmed: boolean;
  contributorId: string;
  // Editable after submission (both directions) — see editKnowledgeItemSchema.
  visibility: KnowledgeVisibility;
  attachment: { fileName: string; url: string } | null;
};

/** /admin/library/review-queue row (§4.9) — Steward/admin only. */
export type ReviewQueueItem = {
  id: string;
  title: string;
  description: string;
  contentType: KnowledgeContentType;
  level: KnowledgeLevel;
  categories: { name: string }[];
  contributor: { name: string | null; email: string };
  deidentificationConfirmed: boolean;
  youtubeUrl: string | null;
  externalUrl: string | null;
  attachments: { id: string; fileName: string; mimeType: string; sizeBytes: number; objectKey: string }[];
  visibility: KnowledgeVisibility;
  invitees: { name: string | null }[];
  createdAt: string;
};

// Plain-text excerpt from Tiptap-authored HTML — strips tags rather than
// rendering, so a blog_post card/search result never leaks unclosed markup
// from a truncation cut mid-tag. Used to auto-derive a blog_post's
// description from its body (createKnowledgeItem/updateKnowledgeItem).
export function excerptFromHtml(html: string, maxLength = 180): string {
  const text = html
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (text.length <= maxLength) return text;
  return `${text.slice(0, maxLength).trimEnd()}…`;
}

/** The date a Library item "went up": when it was published, falling back to when it was first created (same rule as the What's New feed). */
export function postedAt(item: { publishedAt: string | null; createdAt: string }): string {
  return item.publishedAt ?? item.createdAt;
}
