import "server-only";
import { signInHref } from "@/lib/sign-in-link";
import { db } from "@/lib/db";
import { sanitizeKnowledgeItemBody } from "@/lib/library-body-sanitize";
import {
  uploadKnowledgeDocument,
  getKnowledgeDocumentUrl,
  deleteKnowledgeDocument,
  uploadKnowledgeItemHeroImage,
  getKnowledgeItemHeroImageUrl,
  getProfileAvatarUrl,
  UploadValidationError,
} from "@/lib/storage";
import { searchLibraryDocuments } from "@/lib/meilisearch";
import { ensureCommunityMembership } from "@/lib/profile-server";
import { extractYoutubeVideoId } from "@/lib/youtube";
import {
  NotificationType,
  KnowledgeContentType,
  KnowledgeLevel,
  KnowledgeStatus,
  KnowledgeVisibility,
  Role,
  ContributionSource,
  LedgerStatus,
  LedgerTransactionType,
  PastedImageOwnerType,
} from "@/lib/generated/prisma/enums";
import type { Prisma } from "@/lib/generated/prisma/client";
import { DIRECTORY_TIERS } from "@/lib/members";
import type { UserModel } from "@/lib/generated/prisma/models/User";
import { createNotification } from "@/lib/notifications-server";
import { recordAdminAction } from "@/lib/audit-server";
import { countPastedImageReferences, linkPastedImages, MAX_PASTED_IMAGES_PER_BODY } from "@/lib/pasted-images-server";
import { LIBRARY_FORUM_SLUG } from "@/lib/forums";
import { deleteKnowledgeHeroImageIfUnreferenced } from "@/lib/knowledge-hero-image-server";
import { sendLibraryInviteEmail, sendLibraryLifecycleEmail } from "@/lib/email";
import {
  excerptFromHtml,
  postedAt,
  type KnowledgeCategoryOption,
  type KnowledgeItemDetail,
  type KnowledgeItemPreview,
  type KnowledgeItemForEdit,
  type KnowledgeItemRosterMember,
  type KnowledgeTagOption,
  type LibraryCard,
  type LibrarySort,
  type MySubmission,
  type ReviewQueueItem,
} from "@/lib/library";

// Absolute, not relative — same rationale as events-server.ts's createEvent:
// lib/linkify.tsx's linkifyText only turns absolute http(s) URLs into links.
const APP_URL = process.env.NEXT_PUBLIC_APP_URL ?? "";

const LIBRARY_CARD_SELECT = {
  id: true,
  title: true,
  description: true,
  contentType: true,
  level: true,
  status: true,
  visibility: true,
  createdAt: true,
  publishedAt: true,
  youtubeUrl: true,
  heroImageUrl: true,
  showTitleOverlay: true,
  externalUrl: true,
  categories: { select: { category: { select: { name: true, slug: true } } } },
  communities: { select: { community: { select: { id: true, name: true, slug: true } } } },
  contributor: { select: { id: true, name: true } },
  attachments: { select: { fileName: true, mimeType: true, objectKey: true }, take: 1 },
  _count: { select: { views: true } },
  forumThread: { select: { _count: { select: { posts: true } } } },
} as const;

function toLibraryCard(item: {
  id: string;
  title: string;
  // Nullable only for a draft row — see the `level` comment below, same
  // "always published/flagged here, so always set" guarantee.
  description: string | null;
  contentType: KnowledgeContentType;
  // Nullable only for a draft row — this is always called against
  // published/flagged items (see LIBRARY_CARD_SELECT's callers), which are
  // guaranteed a non-null level by the submit-time validation in
  // withContentTypeRefinements, so the cast below is safe.
  level: KnowledgeLevel | null;
  status: KnowledgeStatus;
  visibility: KnowledgeVisibility;
  createdAt: Date;
  publishedAt: Date | null;
  youtubeUrl: string | null;
  heroImageUrl: string | null;
  showTitleOverlay: boolean;
  externalUrl: string | null;
  categories: { category: { name: string; slug: string } }[];
  communities: { community: { id: string; name: string; slug: string } }[];
  contributor: { id: string; name: string | null };
  attachments: { fileName: string; mimeType: string; objectKey: string }[];
  _count: { views: number };
  forumThread: { _count: { posts: number } } | null;
}): LibraryCard {
  return {
    id: item.id,
    title: item.title,
    description: item.description ?? "",
    contentType: item.contentType,
    // Non-null assertion, not a fallback value — see the param comment
    // above, a genuinely-null level here would mean a draft leaked past
    // the status filter every caller applies.
    level: item.level!,
    status: item.status,
    visibility: item.visibility,
    categories: item.categories.map(({ category }) => category),
    communities: item.communities.map(({ community }) => community),
    contributor: item.contributor,
    createdAt: item.createdAt.toISOString(),
    publishedAt: item.publishedAt?.toISOString() ?? null,
    youtubeUrl: item.youtubeUrl,
    // Custom cover image, if the contributor uploaded one — null falls
    // back to the video's YouTube thumbnail in every renderer (browse
    // card, detail page, feed), not resolved here since those already
    // have their own youtubeThumbnailUrl(youtubeUrl) fallback logic.
    heroImageUrl: getKnowledgeItemHeroImageUrl(item.heroImageUrl),
    showTitleOverlay: item.showTitleOverlay,
    externalUrl: item.externalUrl,
    attachment: item.attachments[0]
      ? {
          fileName: item.attachments[0].fileName,
          mimeType: item.attachments[0].mimeType,
          url: getKnowledgeDocumentUrl(item.attachments[0].objectKey),
        }
      : null,
    viewCount: item._count.views,
    commentCount: item.forumThread ? Math.max(item.forumThread._count.posts - 1, 0) : 0,
  };
}

// Applied in JS rather than a Prisma `orderBy` — commentCount depends on the
// optional forumThread relation, which Prisma can't order a top-level
// findMany by, and this way the same logic also covers the Meilisearch
// relevance-ordered `q` path.
function sortLibraryCards(cards: LibraryCard[], sort: LibrarySort): LibraryCard[] {
  const sorted = [...cards];
  if (sort === "viewed") sorted.sort((a, b) => b.viewCount - a.viewCount);
  else if (sort === "commented") sorted.sort((a, b) => b.commentCount - a.commentCount);
  // "Recent" means most recently published — an item that sat as a draft sorts by when it went live, not when it was first saved.
  else sorted.sort((a, b) => postedAt(b).localeCompare(postedAt(a)));
  return sorted;
}

export async function getKnowledgeCategories(): Promise<KnowledgeCategoryOption[]> {
  return db.knowledgeCategory.findMany({ orderBy: { name: "asc" } });
}

/**
 * Powers /library's CommunityFilterPillsNav item-count hints ("mine" plus
 * one per community) — same visibility-scoped counting as
 * getKnowledgeCategoriesWithCounts, but against the direct
 * KnowledgeItemCommunity relation (standardization objective) rather than
 * derived through categories, and pre-shaped into the "mine"/communityId
 * keying CommunityFilterPillsNav's `counts` prop expects. "mine" is every
 * visible item tagged to at least one of the member's own communities.
 */
export async function getLibraryCommunityCounts(params: {
  userId: string;
  isPrivileged: boolean;
  myCommunityIds: string[];
}): Promise<Map<string, number>> {
  const visibleStatuses = [KnowledgeStatus.published, KnowledgeStatus.flagged];
  const visibilityFilter = params.isPrivileged
    ? {}
    : {
        OR: [
          { visibility: KnowledgeVisibility.public },
          { contributorId: params.userId },
          { invitees: { some: { userId: params.userId } } },
        ],
      };
  const baseWhere = { status: { in: visibleStatuses }, ...visibilityFilter };

  const [mine, perCommunity] = await Promise.all([
    params.myCommunityIds.length > 0
      ? db.knowledgeItem.count({
          where: { ...baseWhere, communities: { some: { communityId: { in: params.myCommunityIds } } } },
        })
      : Promise.resolve(0),
    db.knowledgeItemCommunity.groupBy({
      by: ["communityId"],
      where: { knowledgeItem: baseWhere },
      _count: { _all: true },
    }),
  ]);

  const counts = new Map<string, number>();
  counts.set("mine", mine);
  for (const row of perCommunity) counts.set(row.communityId, row._count._all);
  return counts;
}

export async function getKnowledgeTags(): Promise<KnowledgeTagOption[]> {
  return db.knowledgeTag.findMany({ orderBy: { name: "asc" } });
}

export class KnowledgeItemError extends Error {
  constructor(
    public readonly status: 400 | 403 | 404,
    message: string,
  ) {
    super(message);
  }
}

/**
 * "Submit Resource" (§4.9) — always creates a `pending_review` item, never
 * publishes immediately (that's the Steward review workflow's job). Mirrors
 * createPost's licenseConsented gate, plus createEvent's contentType-
 * conditional deidentificationConfirmed gate. Unlike createPost, which type
 * requires binary and which requires youtubeUrl also has to be checked here
 * (not expressible in createKnowledgeItemSchema, since "was a file actually
 * attached" depends on the multipart FormData, not the parsed JSON-ish body).
 *
 * Restricted Knowledge Library Submissions, Objective 03: `visibility`/
 * `invitedUserIds` mirror createEvent's restricted-audience handling —
 * invitees are re-resolved against the same DIRECTORY_TIERS +
 * listInDirectory eligibility (belt-and-suspenders against
 * createKnowledgeItemSchema's own invariant), the contributor is excluded
 * (already implicitly "in" as the submitter), and KnowledgeItemInvitee rows
 * are created in the same write as the item. Unlike createEvent, no
 * notification/email is sent here — the item is pending_review and
 * invisible to everyone (including invitees) until a Steward publishes it,
 * so notifying now would point at content invitees can't see yet
 * (deferred to Objective 05).
 *
 * Save as Draft initiative: `mode: "draft"` skips every completeness check
 * below (license consent, case_study de-identification, body content,
 * restricted-visibility invitee requirement, recorded_lecture YouTube URL,
 * attachment/link requirement) and persists a `draft`-status row instead of
 * `pending_review` — the row is otherwise built from whatever fields were
 * actually filled in. Checks that are data-integrity rather than
 * completeness (category ids must be real, file+externalUrl can't both be
 * set, the pasted-image cap) still apply in both modes.
 */
export async function createKnowledgeItem(
  contributorId: string,
  input: {
    title: string;
    body: string | null;
    contentType: KnowledgeContentType;
    level: KnowledgeLevel | null;
    /** Required, multi-select top-level classification (standardized onto Events' EventCommunity shape). */
    communityIds: string[];
    /** Optional, scoped in the UI to the chosen communities above. */
    categoryIds: string[];
    tagIds: string[];
    youtubeUrl: string | null;
    externalUrl: string | null;
    deidentificationConfirmed: boolean;
    showTitleOverlay: boolean;
    licenseConsented: boolean;
    visibility: KnowledgeVisibility;
    invitedUserIds: string[];
    file: File | null;
    heroImage: File | null;
  },
  mode: "draft" | "submit" = "submit",
): Promise<{ id: string }> {
  const isDraft = mode === "draft";
  if (!isDraft && !input.licenseConsented) {
    throw new KnowledgeItemError(400, "You must acknowledge the content licensing terms to submit.");
  }
  if (!isDraft && input.contentType === KnowledgeContentType.case_study && !input.deidentificationConfirmed) {
    throw new KnowledgeItemError(400, "You must confirm all patient information has been de-identified.");
  }
  const isBlogPost = input.contentType === KnowledgeContentType.blog_post;
  if (!isDraft && !input.body?.trim()) {
    throw new KnowledgeItemError(400, "Write your content before submitting.");
  }
  // Sanitized once here (rather than inline at the db.create below) so both
  // the stored body and the excerpt derived from it below share one
  // sanitized value — a body that's nothing but disallowed markup (e.g.
  // just a <script> tag) collapses to empty and re-triggers the same
  // "write your content" rejection, instead of silently saving a blank item.
  const sanitizedBody = sanitizeKnowledgeItemBody(input.body ?? "");
  if (!isDraft && !sanitizedBody.trim()) {
    throw new KnowledgeItemError(400, "Write your content before submitting.");
  }
  if (countPastedImageReferences(sanitizedBody, PastedImageOwnerType.library_item) > MAX_PASTED_IMAGES_PER_BODY) {
    throw new KnowledgeItemError(400, `An item can reference at most ${MAX_PASTED_IMAGES_PER_BODY} pasted images.`);
  }

  const isRestricted = input.visibility === KnowledgeVisibility.restricted;
  const invitedUsers = isRestricted
    ? await db.user.findMany({
        where: {
          id: { in: input.invitedUserIds, notIn: [contributorId] },
          tier: { in: DIRECTORY_TIERS },
          profile: { listInDirectory: true },
        },
        select: { id: true },
      })
    : [];
  if (!isDraft && isRestricted && invitedUsers.length === 0) {
    throw new KnowledgeItemError(400, "Select at least one member to invite.");
  }

  const categories = await db.knowledgeCategory.findMany({
    where: { id: { in: input.categoryIds } },
    select: { id: true },
  });
  if (categories.length !== input.categoryIds.length) {
    throw new KnowledgeItemError(400, "Select at least one valid category.");
  }

  const isRecordedLecture = input.contentType === KnowledgeContentType.recorded_lecture;
  if (!isDraft && isRecordedLecture && !input.youtubeUrl) {
    throw new KnowledgeItemError(400, "A YouTube URL is required for a recorded lecture.");
  }
  // Optional companion video on every other content type (article,
  // case_study, guideline, blog_post) — additive to any attachment/
  // externalUrl, and must actually be embeddable since there's no
  // "couldn't be embedded" fallback copy outside recorded_lecture.
  if (!isRecordedLecture && input.youtubeUrl && !extractYoutubeVideoId(input.youtubeUrl)) {
    throw new KnowledgeItemError(400, "Enter a valid YouTube video URL.");
  }
  const requiresAttachmentOrLink = !isRecordedLecture && !isBlogPost;
  if (requiresAttachmentOrLink && input.file && input.externalUrl) {
    throw new KnowledgeItemError(400, "Choose either a file upload or an external link, not both.");
  }
  if (!isDraft && requiresAttachmentOrLink && !input.file && !input.externalUrl) {
    throw new KnowledgeItemError(400, "A file upload or external link is required for this content type.");
  }

  let attachment: { objectKey: string; fileName: string; mimeType: string; sizeBytes: number } | null = null;
  if (requiresAttachmentOrLink && input.file) {
    try {
      attachment = await uploadKnowledgeDocument(input.file);
    } catch (error) {
      if (error instanceof UploadValidationError) {
        throw new KnowledgeItemError(400, error.message);
      }
      throw error;
    }
  }

  // Optional cover image, any content type — for a recorded_lecture, this
  // is purely an override: leaving it unset isn't a missing-data state,
  // every renderer falls back to the video's own YouTube thumbnail.
  let heroImageUrl: string | null = null;
  if (input.heroImage) {
    try {
      heroImageUrl = await uploadKnowledgeItemHeroImage(input.heroImage);
    } catch (error) {
      if (error instanceof UploadValidationError) {
        throw new KnowledgeItemError(400, error.message);
      }
      throw error;
    }
  }

  const item = await db.knowledgeItem.create({
    data: {
      title: input.title,
      // No separate excerpt input for any content type — same "derive it
      // from the body" UX as Blog's Post.body/excerpt split.
      description: excerptFromHtml(sanitizedBody),
      body: sanitizedBody,
      contentType: input.contentType,
      level: input.level,
      contributorId,
      youtubeUrl: input.youtubeUrl,
      heroImageUrl,
      // Belt-and-suspenders against a client that submits the checkbox
      // checked with no image actually attached — never trust the
      // disabled-checkbox UI alone.
      showTitleOverlay: heroImageUrl ? input.showTitleOverlay : false,
      externalUrl: requiresAttachmentOrLink ? input.externalUrl : null,
      deidentificationConfirmed: input.deidentificationConfirmed,
      licenseConsented: isDraft ? false : true,
      status: isDraft ? KnowledgeStatus.draft : KnowledgeStatus.pending_review,
      visibility: input.visibility,
      communities: { create: input.communityIds.map((communityId) => ({ communityId })) },
      categories: { create: input.categoryIds.map((categoryId) => ({ categoryId })) },
      tags: { create: input.tagIds.map((tagId) => ({ tagId })) },
      attachments: attachment ? { create: [attachment] } : undefined,
      invitees: invitedUsers.length > 0 ? { create: invitedUsers.map((user) => ({ userId: user.id })) } : undefined,
    },
    select: { id: true },
  });

  await linkPastedImages({
    ownerType: PastedImageOwnerType.library_item,
    ownerId: item.id,
    uploaderId: contributorId,
    body: sanitizedBody,
  });

  await ensureCommunityMembership([contributorId, ...invitedUsers.map((user) => user.id)], input.communityIds);

  return item;
}

/**
 * /library/[id]/edit's data load (editing a submission, §4.9) — the full
 * editable field set at any status (unlike getPublishedKnowledgeItems, a
 * pending_review or rejected item is still editable by its contributor).
 * Permission (contributor / Steward / admin) is checked by the caller, same
 * split as getPublishedPostBySlug + EditBlogPostPage.
 */
export async function getKnowledgeItemForEdit(id: string): Promise<KnowledgeItemForEdit | null> {
  const item = await db.knowledgeItem.findUnique({
    where: { id },
    select: {
      id: true,
      title: true,
      description: true,
      body: true,
      contentType: true,
      level: true,
      status: true,
      communities: { select: { communityId: true } },
      categories: { select: { categoryId: true } },
      youtubeUrl: true,
      heroImageUrl: true,
      showTitleOverlay: true,
      externalUrl: true,
      deidentificationConfirmed: true,
      contributorId: true,
      visibility: true,
      tags: { select: { tagId: true } },
      attachments: { select: { fileName: true, objectKey: true }, take: 1 },
    },
  });
  if (!item) return null;

  return {
    id: item.id,
    title: item.title,
    description: item.description,
    body: item.body,
    contentType: item.contentType,
    level: item.level,
    status: item.status,
    communityIds: item.communities.map(({ communityId }) => communityId),
    categoryIds: item.categories.map(({ categoryId }) => categoryId),
    tagIds: item.tags.map(({ tagId }) => tagId),
    youtubeUrl: item.youtubeUrl,
    heroImageUrl: getKnowledgeItemHeroImageUrl(item.heroImageUrl),
    showTitleOverlay: item.showTitleOverlay,
    externalUrl: item.externalUrl,
    deidentificationConfirmed: item.deidentificationConfirmed,
    contributorId: item.contributorId,
    visibility: item.visibility,
    attachment: item.attachments[0]
      ? { fileName: item.attachments[0].fileName, url: getKnowledgeDocumentUrl(item.attachments[0].objectKey) }
      : null,
  };
}

/**
 * PATCH /api/library/:id — editing a submission (§4.9), by its contributor,
 * a Library Steward (moderator), or an admin. Stewards get edit rights here
 * (not just publish/reject) since correcting "quality, correct tagging"
 * (§4.9) directly is faster than reject-and-ask-to-resubmit. A rejected
 * item is the resubmit path — there's no separate "resubmit" action — so
 * an edit sends it back to pending_review; a published/flagged item's edit
 * goes live immediately with no re-review, same "no re-review on edit"
 * precedent as Blog (§11.12) — only the *initial* submission gates on
 * Steward review.
 *
 * Save as Draft initiative: while the row is still `status: draft`,
 * `mode: "draft"` keeps saving it as a draft with every completeness check
 * skipped (same relaxations as createKnowledgeItem's draft mode), and
 * `mode: "submit"` is the draft's real first submission — it resolves
 * `licenseConsented`/`visibility`/`invitedUserIds` exactly as
 * createKnowledgeItem does and transitions the row to `pending_review`.
 * `mode: "draft"` against a non-draft row is rejected (nothing to
 * un-submit); once the row is no longer `draft`, `mode` is ignored and
 * behavior is exactly what it was before this initiative.
 *
 * Visibility is editable after submission too, in both directions (owner,
 * Steward or admin — the same edit authority as every other field here).
 * Public → restricted needs at least one eligible invitee from
 * `invitedUserIds`; they're notified/emailed the same way as an invitee
 * added later through updateKnowledgeItemInvitees (only once the item is
 * visible — a pending/rejected item's invitees hear about it at publish).
 * Restricted → public clears the invited list (no longer meaningful, and
 * a later switch back to restricted starts from a fresh, notified list)
 * and notifies no one. `invitedUserIds` is ignored on a non-draft item
 * otherwise; an already-restricted item's list is managed only through
 * updateKnowledgeItemInvitees. Omitting `visibility` keeps the stored value.
 */
export async function updateKnowledgeItem(
  id: string,
  actingUser: UserModel,
  input: {
    title: string;
    body: string | null;
    contentType: KnowledgeContentType;
    level: KnowledgeLevel | null;
    /** Required, multi-select — genuinely editable here. */
    communityIds: string[];
    categoryIds: string[];
    tagIds: string[];
    youtubeUrl: string | null;
    externalUrl: string | null;
    deidentificationConfirmed: boolean;
    showTitleOverlay: boolean;
    file: File | null;
    heroImage: File | null;
    /** Clear the existing hero image (ignored when a new heroImage is uploaded, which replaces it anyway). */
    removeHeroImage?: boolean;
    /** licenseConsented only matters while the row is still `status: draft`; visibility/invitedUserIds also drive a post-submission visibility change — see doc comment above. */
    licenseConsented?: boolean;
    visibility?: KnowledgeVisibility;
    invitedUserIds?: string[];
  },
  mode: "draft" | "save" | "submit" = "submit",
): Promise<{ id: string; status: KnowledgeStatus }> {
  const item = await db.knowledgeItem.findUnique({
    where: { id },
    select: {
      id: true,
      contributorId: true,
      status: true,
      visibility: true,
      heroImageUrl: true,
      attachments: { select: { id: true, objectKey: true }, take: 1 },
    },
  });
  if (!item) throw new KnowledgeItemError(404, "Resource not found.");
  if (input.visibility !== undefined && !Object.values(KnowledgeVisibility).includes(input.visibility)) {
    throw new KnowledgeItemError(400, "Invalid visibility.");
  }

  const isPrivileged = actingUser.role === Role.admin || actingUser.role === Role.moderator;
  if (!isPrivileged && item.contributorId !== actingUser.id) {
    throw new KnowledgeItemError(403, "Only the submitter or a Library Steward/admin can edit this resource.");
  }

  const wasDraft = item.status === KnowledgeStatus.draft;
  // An unpublished item can be saved without resubmitting (`mode: "save"`
  // keeps it unpublished) — but it was complete when it went live, so every
  // completeness check still applies, unlike a real draft's relaxations.
  const wasUnpublished = item.status === KnowledgeStatus.unpublished;
  if (mode === "draft" && !wasDraft) {
    throw new KnowledgeItemError(400, "Only a draft can be saved as a draft.");
  }
  if (mode === "save" && !wasUnpublished) {
    throw new KnowledgeItemError(400, "Only an unpublished resource can be saved without submitting.");
  }
  const isDraft = mode === "draft";
  const keepsUnpublished = mode === "save";

  if (!isDraft && input.contentType === KnowledgeContentType.case_study && !input.deidentificationConfirmed) {
    throw new KnowledgeItemError(400, "You must confirm all patient information has been de-identified.");
  }
  const isBlogPost = input.contentType === KnowledgeContentType.blog_post;
  if (!isDraft && !input.body?.trim()) {
    throw new KnowledgeItemError(400, "Write your content before submitting.");
  }
  const sanitizedBody = sanitizeKnowledgeItemBody(input.body ?? "");
  if (!isDraft && !sanitizedBody.trim()) {
    throw new KnowledgeItemError(400, "Write your content before submitting.");
  }
  if (countPastedImageReferences(sanitizedBody, PastedImageOwnerType.library_item) > MAX_PASTED_IMAGES_PER_BODY) {
    throw new KnowledgeItemError(400, `An item can reference at most ${MAX_PASTED_IMAGES_PER_BODY} pasted images.`);
  }

  const categories = await db.knowledgeCategory.findMany({
    where: { id: { in: input.categoryIds } },
    select: { id: true },
  });
  if (categories.length !== input.categoryIds.length) {
    throw new KnowledgeItemError(400, "Select at least one valid category.");
  }

  const isRecordedLecture = input.contentType === KnowledgeContentType.recorded_lecture;
  if (!isDraft && isRecordedLecture && !input.youtubeUrl) {
    throw new KnowledgeItemError(400, "A YouTube URL is required for a recorded lecture.");
  }
  // Optional companion video on every other content type (article,
  // case_study, guideline, blog_post) — additive to any attachment/
  // externalUrl, and must actually be embeddable since there's no
  // "couldn't be embedded" fallback copy outside recorded_lecture.
  if (!isRecordedLecture && input.youtubeUrl && !extractYoutubeVideoId(input.youtubeUrl)) {
    throw new KnowledgeItemError(400, "Enter a valid YouTube video URL.");
  }
  const requiresAttachmentOrLink = !isRecordedLecture && !isBlogPost;
  if (requiresAttachmentOrLink && input.file && input.externalUrl) {
    throw new KnowledgeItemError(400, "Choose either a file upload or an external link, not both.");
  }
  const existingAttachment = item.attachments[0] ?? null;
  if (!isDraft && requiresAttachmentOrLink && !input.file && !existingAttachment && !input.externalUrl) {
    throw new KnowledgeItemError(400, "A file upload or external link is required for this content type.");
  }

  // A draft's first submission resolves visibility/invitees from scratch;
  // a post-submission visibility change is handled separately below.
  let resolvedVisibility: KnowledgeVisibility | undefined;
  let invitedUsers: { id: string }[] = [];
  if (wasDraft) {
    resolvedVisibility = input.visibility ?? KnowledgeVisibility.public;
    const isRestricted = resolvedVisibility === KnowledgeVisibility.restricted;
    invitedUsers = isRestricted
      ? await db.user.findMany({
          where: {
            id: { in: input.invitedUserIds ?? [], notIn: [item.contributorId] },
            tier: { in: DIRECTORY_TIERS },
            profile: { listInDirectory: true },
          },
          select: { id: true },
        })
      : [];
    if (!isDraft && isRestricted && invitedUsers.length === 0) {
      throw new KnowledgeItemError(400, "Select at least one member to invite.");
    }
    if (!isDraft && !input.licenseConsented) {
      throw new KnowledgeItemError(400, "You must acknowledge the content licensing terms to submit.");
    }
  }

  // Post-submission visibility change (see doc comment above).
  const changesVisibility = !wasDraft && input.visibility !== undefined && input.visibility !== item.visibility;
  const becomesRestricted = changesVisibility && input.visibility === KnowledgeVisibility.restricted;
  const becomesPublic = changesVisibility && input.visibility === KnowledgeVisibility.public;
  const newlyInvited = becomesRestricted
    ? await db.user.findMany({
        where: {
          id: { in: input.invitedUserIds ?? [], notIn: [item.contributorId] },
          tier: { in: DIRECTORY_TIERS },
          profile: { listInDirectory: true },
        },
        select: { id: true, email: true, name: true },
      })
    : [];
  if (becomesRestricted && newlyInvited.length === 0) {
    throw new KnowledgeItemError(400, "Select at least one member to invite.");
  }
  const itemIsVisible = item.status === KnowledgeStatus.published || item.status === KnowledgeStatus.flagged;
  const contributorName = becomesRestricted && itemIsVisible
    ? ((await db.user.findUnique({ where: { id: item.contributorId }, select: { name: true } }))?.name ?? "A member")
    : "A member";

  let newAttachment: { objectKey: string; fileName: string; mimeType: string; sizeBytes: number } | null = null;
  if (requiresAttachmentOrLink && input.file) {
    try {
      newAttachment = await uploadKnowledgeDocument(input.file);
    } catch (error) {
      if (error instanceof UploadValidationError) {
        throw new KnowledgeItemError(400, error.message);
      }
      throw error;
    }
  }

  // Same "upload the replacement, then delete the old object afterward"
  // shape as updateEvent's heroImageUrl handling — a new upload replaces
  // whatever's there; no new file provided keeps the existing one as-is
  // unless removeHeroImage asks to clear it.
  let heroImageUrl = input.removeHeroImage ? null : item.heroImageUrl;
  if (input.heroImage) {
    try {
      heroImageUrl = await uploadKnowledgeItemHeroImage(input.heroImage);
    } catch (error) {
      if (error instanceof UploadValidationError) {
        throw new KnowledgeItemError(400, error.message);
      }
      throw error;
    }
  }

  const nextStatus = isDraft
    ? KnowledgeStatus.draft
    : wasDraft
      ? KnowledgeStatus.pending_review
      : item.status === KnowledgeStatus.rejected
        ? KnowledgeStatus.pending_review
        : wasUnpublished
          ? keepsUnpublished
            ? KnowledgeStatus.unpublished
            : KnowledgeStatus.pending_review
          : item.status;
  // Drop the old attachment when it's being replaced by a new file, when
  // contentType moved to recorded_lecture/blog_post (neither stores an
  // attachment), or when the edit switches from a file to an external link.
  const dropsExistingAttachment =
    existingAttachment !== null &&
    (isRecordedLecture || isBlogPost || newAttachment !== null || (requiresAttachmentOrLink && input.externalUrl !== null));

  const updated = await db.$transaction(async (tx) => {
    await tx.knowledgeItemTag.deleteMany({ where: { knowledgeItemId: item.id } });
    await tx.knowledgeItemCategory.deleteMany({ where: { knowledgeItemId: item.id } });
    await tx.knowledgeItemCommunity.deleteMany({ where: { knowledgeItemId: item.id } });
    // The invitee list is otherwise only editable post-publish via the
    // separate updateKnowledgeItemInvitees action — re-resolving it on every
    // save here is safe only because it's gated to wasDraft, where this is
    // still the item's pre-publish, single-owner editing loop.
    if (wasDraft || becomesPublic) {
      await tx.knowledgeItemInvitee.deleteMany({ where: { knowledgeItemId: item.id } });
    }
    if (becomesRestricted) {
      // Defensive: a public item shouldn't have invitee rows, but clear any
      // so createMany can't collide with the (item, user) unique key.
      await tx.knowledgeItemInvitee.deleteMany({ where: { knowledgeItemId: item.id } });
      await tx.knowledgeItemInvitee.createMany({
        data: newlyInvited.map((user) => ({ knowledgeItemId: item.id, userId: user.id })),
      });
      if (itemIsVisible) {
        await notifyInvitedLibraryUsers(tx, {
          knowledgeItemId: item.id,
          title: input.title,
          contributorName,
          userIds: newlyInvited.map((user) => user.id),
        });
      }
    }
    if (dropsExistingAttachment) {
      await tx.knowledgeAttachment.delete({ where: { id: existingAttachment!.id } });
    }
    const result = await tx.knowledgeItem.update({
      where: { id: item.id },
      data: {
        title: input.title,
        description: excerptFromHtml(sanitizedBody),
        body: sanitizedBody,
        contentType: input.contentType,
        level: input.level,
        youtubeUrl: input.youtubeUrl,
        heroImageUrl,
        // Same belt-and-suspenders as createKnowledgeItem — never trust the
        // disabled-checkbox UI alone.
        showTitleOverlay: heroImageUrl ? input.showTitleOverlay : false,
        externalUrl: requiresAttachmentOrLink ? input.externalUrl : null,
        deidentificationConfirmed: input.deidentificationConfirmed,
        status: nextStatus,
        ...(wasDraft
          ? {
              visibility: resolvedVisibility,
              licenseConsented: isDraft ? (input.licenseConsented ?? false) : true,
              invitees:
                invitedUsers.length > 0 ? { create: invitedUsers.map((user) => ({ userId: user.id })) } : undefined,
            }
          : changesVisibility
            ? { visibility: input.visibility }
            : {}),
        communities: { create: input.communityIds.map((communityId) => ({ communityId })) },
        categories: { create: input.categoryIds.map((categoryId) => ({ categoryId })) },
        tags: { create: input.tagIds.map((tagId) => ({ tagId })) },
        attachments: newAttachment ? { create: [newAttachment] } : undefined,
      },
      select: { id: true, status: true },
    });
    // Keep the on-demand discussion thread's title (set from item.title at
    // creation in startKnowledgeItemDiscussion) in sync with renames — a
    // no-op updateMany when no thread has been started yet.
    await tx.forumThread.updateMany({
      where: { knowledgeItemId: item.id },
      data: { title: input.title },
    });
    return result;
  });

  if ((input.heroImage || input.removeHeroImage) && item.heroImageUrl) {
    await deleteKnowledgeHeroImageIfUnreferenced(item.heroImageUrl);
  }

  if (dropsExistingAttachment) {
    await deleteKnowledgeDocument(existingAttachment!.objectKey);
  }

  await linkPastedImages({
    ownerType: PastedImageOwnerType.library_item,
    ownerId: updated.id,
    uploaderId: actingUser.id,
    body: sanitizedBody,
  });

  if (wasDraft) {
    await ensureCommunityMembership(
      [item.contributorId, ...invitedUsers.map((user) => user.id)],
      input.communityIds,
    );
  }

  if (becomesRestricted) {
    // Best-effort, after commit — same as updateKnowledgeItemInvitees.
    if (itemIsVisible) {
      await emailInvitedLibraryUsers(newlyInvited, { knowledgeItemId: item.id, title: input.title, contributorName });
    }
    await ensureCommunityMembership(
      newlyInvited.map((user) => user.id),
      input.communityIds,
    );
  }

  return updated;
}

/**
 * Deletes a submission (§4.9) and everything attached to it — contributor or
 * Library Steward/admin only, same ownership rule as updateKnowledgeItem.
 * KnowledgeAttachment/categories/tags/invitees/views/legacyBlogSlugs cascade
 * via the schema; ForumThread does not (no onDelete clause) and is hard-
 * deleted here, per the confirmed UX ("delete the discussion, not just
 * detach it") — its own ForumPost/ForumThreadInvitee/ThreadView rows then
 * cascade off the thread. ContributionEvent and ReviewItem.publishedKnowledgeItemId
 * also lack a cascade and are deliberately *not* deleted: nulling the FK
 * keeps a contributor's already-earned Knowledge Hours record and a
 * peer-review item's history intact after the Library item they produced is
 * removed. MinIO objects and the Meilisearch doc aren't touched by the DB
 * transaction — cleaned up by the caller/below, same two-step order as
 * updateKnowledgeItem's hero-image/attachment cleanup above.
 */
export async function deleteKnowledgeItem(itemId: string, actingUser: UserModel): Promise<void> {
  const item = await db.knowledgeItem.findUnique({
    where: { id: itemId },
    select: {
      id: true,
      title: true,
      contributorId: true,
      heroImageUrl: true,
      attachments: { select: { objectKey: true } },
      forumThread: { select: { id: true } },
    },
  });
  if (!item) throw new KnowledgeItemError(404, "Resource not found.");

  const isPrivileged = actingUser.role === Role.admin || actingUser.role === Role.moderator;
  if (!isPrivileged && item.contributorId !== actingUser.id) {
    throw new KnowledgeItemError(403, "Only the submitter or a Library Steward/admin can delete this resource.");
  }

  // Unlike resolveFlaggedKnowledgeItem's "remove" (a status flip, row kept),
  // this is a hard delete — the row won't exist to join against afterward,
  // so the log entry is the only surviving record this item ever existed.
  // Logged for every caller, not just self-deletes: a privileged delete of
  // someone else's item had zero audit trail before this too.
  const isSelfDelete = item.contributorId === actingUser.id;

  await db.$transaction(async (tx) => {
    if (item.forumThread) {
      await tx.forumThread.delete({ where: { id: item.forumThread.id } });
    }
    await tx.contributionEvent.updateMany({ where: { knowledgeItemId: item.id }, data: { knowledgeItemId: null } });
    await tx.reviewItem.updateMany({
      where: { publishedKnowledgeItemId: item.id },
      data: { publishedKnowledgeItemId: null },
    });
    await tx.knowledgeItem.delete({ where: { id: item.id } });
    await recordAdminAction(
      {
        actorId: actingUser.id,
        action: isSelfDelete ? "content.self_deleted" : "content.deleted",
        entityType: "KnowledgeItem",
        entityId: item.id,
        metadata: { title: item.title, contributorId: item.contributorId },
      },
      tx,
    );
  });

  for (const attachment of item.attachments) {
    await deleteKnowledgeDocument(attachment.objectKey);
  }
  await deleteKnowledgeHeroImageIfUnreferenced(item.heroImageUrl);
}

/**
 * /library browse listing (§4.9) — plain Postgres query filtered/sorted by
 * createdAt for a browse view (`q` absent), or a Meilisearch-backed query
 * for `q` present (§7.2/§9), same "real query goes to Meilisearch, browse
 * stays on Postgres" split as getPublishedPosts. `published` and `flagged`
 * items both appear — only `pending_review`/`rejected` are excluded, since
 * flagged items "stay visible" per the community-flagging model.
 */
export async function getPublishedKnowledgeItems(params: {
  contentType?: KnowledgeContentType;
  level?: KnowledgeLevel;
  categorySlug?: string;
  /**
   * Community-based-categorization initiative, objective 3. Applied on top
   * of categorySlug (redundant but harmless when both are set — a specific
   * category already implies its community) — see
   * getDefaultCommunityFilter in lib/profile-server.ts for how callers
   * derive this (explicit ?community= selection, or the member's own
   * communities as the default when neither is picked).
   */
  communityIds?: string[];
  q?: string;
  sort?: LibrarySort;
  userId: string;
  isPrivileged: boolean;
}): Promise<LibraryCard[]> {
  const visibleStatuses = [KnowledgeStatus.published, KnowledgeStatus.flagged];
  // Queries the direct KnowledgeItemCommunity relation (standardization
  // objective) rather than deriving through categories — categories are now
  // optional, so an item tagged with a community but zero categories would
  // otherwise be unfindable by this filter.
  const communityFilter = params.communityIds?.length
    ? { communities: { some: { communityId: { in: params.communityIds } } } }
    : {};
  const filters = {
    ...(params.contentType ? { contentType: params.contentType } : {}),
    ...(params.level ? { level: params.level } : {}),
    ...(params.categorySlug ? { categories: { some: { category: { slug: params.categorySlug } } } } : {}),
    ...communityFilter,
  };
  const visibilityFilter = params.isPrivileged
    ? {}
    : {
        OR: [
          { visibility: KnowledgeVisibility.public },
          { contributorId: params.userId },
          { invitees: { some: { userId: params.userId } } },
        ],
      };
  const sort = params.sort ?? "recent";

  if (params.q?.trim()) {
    const hits = await searchLibraryDocuments(params.q.trim(), {
      contentType: params.contentType,
      level: params.level,
      categorySlug: params.categorySlug,
    });
    if (hits.length === 0) return [];

    const items = await db.knowledgeItem.findMany({
      where: {
        id: { in: hits.map((hit) => hit.id) },
        status: { in: visibleStatuses },
        ...communityFilter,
        ...visibilityFilter,
      },
      select: LIBRARY_CARD_SELECT,
    });
    const byId = new Map(items.map((item) => [item.id, item]));
    const cards = hits.map((hit) => byId.get(hit.id)).filter((item) => item != null).map(toLibraryCard);
    return sortLibraryCards(cards, sort);
  }

  const items = await db.knowledgeItem.findMany({
    where: { status: { in: visibleStatuses }, ...filters, ...visibilityFilter },
    select: LIBRARY_CARD_SELECT,
    // Tie-break order only — sortLibraryCards below is authoritative, and also
    // folds in items published before publishedAt was recorded (null).
    orderBy: [{ publishedAt: { sort: "desc", nulls: "last" } }, { createdAt: "desc" }],
  });
  return sortLibraryCards(items.map(toLibraryCard), sort);
}

/**
 * Public (signed-out / crawler) readability of a Library item (SEO
 * objective 789ae42a — detail pages open to the web; the /library browse
 * page stays members-only). Stricter than the member gate: `published`
 * only (a `flagged` item is under moderator review and stays members-only
 * until resolved) and `public` visibility only (a restricted item is never
 * shown outside its invite list). Every signed-out read path — the detail
 * page, its attachment/body-image proxies, and the sitemap — goes through
 * this one filter so they can't drift apart.
 */
export const PUBLIC_KNOWLEDGE_ITEM_WHERE = {
  status: KnowledgeStatus.published,
  visibility: KnowledgeVisibility.public,
} satisfies Prisma.KnowledgeItemWhereInput;

export function isKnowledgeItemPubliclyReadable(item: { status: KnowledgeStatus; visibility: KnowledgeVisibility }): boolean {
  return item.status === KnowledgeStatus.published && item.visibility === KnowledgeVisibility.public;
}

/** sitemap.xml's Library entries — every publicly readable item, newest first. */
export async function getPublicKnowledgeItemSitemapEntries(): Promise<{ id: string; lastModified: Date }[]> {
  const items = await db.knowledgeItem.findMany({
    where: PUBLIC_KNOWLEDGE_ITEM_WHERE,
    select: { id: true, updatedAt: true },
    orderBy: { updatedAt: "desc" },
  });
  return items.map((item) => ({ id: item.id, lastModified: item.updatedAt }));
}

const KNOWLEDGE_ITEM_DETAIL_SELECT = {
  ...LIBRARY_CARD_SELECT,
  // Overrides LIBRARY_CARD_SELECT's plain {name, slug} categories
  // select — only the detail page needs each category's Community too.
  categories: { select: { category: { select: { name: true, slug: true, community: { select: { name: true } } } } } },
  body: true,
  deidentificationConfirmed: true,
  tags: { select: { tag: { select: { name: true, slug: true } } } },
  forumThread: { select: { id: true, _count: { select: { posts: true } } } },
  contributionEvent: { select: { id: true } },
  _count: { select: { views: true } },
} satisfies Prisma.KnowledgeItemSelect;

function toKnowledgeItemDetail(
  item: Prisma.KnowledgeItemGetPayload<{ select: typeof KNOWLEDGE_ITEM_DETAIL_SELECT }>,
): KnowledgeItemDetail {
  return {
    ...toLibraryCard(item),
    categories: item.categories.map(({ category }) => ({
      name: category.name,
      slug: category.slug,
      communityName: category.community.name,
    })),
    body: item.body,
    deidentificationConfirmed: item.deidentificationConfirmed,
    tags: item.tags.map(({ tag }) => tag),
    forumThreadId: item.forumThread?.id ?? null,
    forumReplyCount: item.forumThread ? item.forumThread._count.posts - 1 : null,
    viewCount: item._count.views,
    hasEarnedHours: item.contributionEvent !== null,
  };
}

/**
 * /library/[id] (§4.9) — the detail page's data load. Published/flagged
 * only, same visibility gate as getPublishedKnowledgeItems. A
 * draft/pending_review/rejected item isn't returned here — the page falls
 * back to getKnowledgeItemPreviewById for its contributor (or a Steward).
 * forumThread's post count includes the auto-authored opening post, so
 * forumReplyCount subtracts one, same derivation as
 * getMemberEventById's forumReplyCount.
 */
export async function getPublishedKnowledgeItemById(
  id: string,
  /** null = signed-out visitor/crawler — gets only PUBLIC_KNOWLEDGE_ITEM_WHERE items. */
  userId: string | null,
  isPrivileged: boolean,
): Promise<KnowledgeItemDetail | null> {
  const item = await db.knowledgeItem.findFirst({
    where: {
      id,
      ...(userId === null
        ? PUBLIC_KNOWLEDGE_ITEM_WHERE
        : {
            status: { in: [KnowledgeStatus.published, KnowledgeStatus.flagged] },
            ...(isPrivileged
              ? {}
              : {
                  OR: [
                    { visibility: KnowledgeVisibility.public },
                    { contributorId: userId },
                    { invitees: { some: { userId } } },
                  ],
                }),
          }),
    },
    select: KNOWLEDGE_ITEM_DETAIL_SELECT,
  });
  return item ? toKnowledgeItemDetail(item) : null;
}

/**
 * /library/[id]'s preview of a not-yet-live item (draft, pending_review,
 * rejected or unpublished) — only for its own contributor, or a Steward/admin, the same
 * people who can open /library/[id]/edit. Everyone else still gets a 404,
 * so an unpublished item stays invisible to other members and crawlers.
 * `level` (and `description`) may still be unset on a draft, so unlike
 * KnowledgeItemDetail the level is nullable here.
 */
export async function getKnowledgeItemPreviewById(
  id: string,
  userId: string,
  isPrivileged: boolean,
): Promise<KnowledgeItemPreview | null> {
  const item = await db.knowledgeItem.findFirst({
    where: {
      id,
      status: {
        in: [KnowledgeStatus.draft, KnowledgeStatus.pending_review, KnowledgeStatus.rejected, KnowledgeStatus.unpublished],
      },
      ...(isPrivileged ? {} : { contributorId: userId }),
    },
    select: KNOWLEDGE_ITEM_DETAIL_SELECT,
  });
  return item ? { ...toKnowledgeItemDetail(item), level: item.level } : null;
}

/**
 * Full per-person invited-member roster for a restricted item's detail page
 * (Restricted Knowledge Library Submissions, Objective 05) — every invited
 * member, no RSVP-equivalent to join against (see KnowledgeItemRosterMember's
 * doc comment). Caller enforces the access gate, same "caller enforces"
 * convention as getEventRoster — the page only calls this for a restricted
 * item it has already confirmed the viewer can see via
 * getPublishedKnowledgeItemById.
 */
export async function getKnowledgeItemRoster(knowledgeItemId: string): Promise<KnowledgeItemRosterMember[]> {
  const invitees = await db.knowledgeItemInvitee.findMany({
    where: { knowledgeItemId },
    select: {
      userId: true,
      user: { select: { name: true, profile: { select: { avatarUrl: true } } } },
    },
    orderBy: { createdAt: "asc" },
  });

  return invitees.map((invitee) => ({
    userId: invitee.userId,
    name: invitee.user.name,
    avatarUrl: getProfileAvatarUrl(invitee.user.profile?.avatarUrl ?? null),
  }));
}

/**
 * Bell-notifies invitees that a restricted item is now visible to them
 * (Restricted Knowledge Library Submissions, Objective 05) — reused by
 * reviewKnowledgeItem's publish branch (every current invitee, first time
 * the item becomes visible) and updateKnowledgeItemInvitees (a newly-added
 * invitee on an already-visible item), same "shared helper, two call
 * sites" precedent as events-server.ts's notifyInvitedUsers. Takes a
 * transaction client so callers can post it alongside other writes in the
 * same transaction.
 */
async function notifyInvitedLibraryUsers(
  tx: Prisma.TransactionClient,
  params: { knowledgeItemId: string; title: string; contributorName: string; userIds: string[] },
): Promise<void> {
  if (params.userIds.length === 0) return;
  const link = `/library/${params.knowledgeItemId}`;
  const message = `${params.contributorName} shared "${params.title}" with you in the Knowledge Library.`;
  await tx.notification.createMany({
    data: params.userIds.map((userId) => ({
      recipientId: userId,
      type: NotificationType.library_item_shared,
      message,
      link,
    })),
  });
}

/**
 * Emails invitees the same "shared with you" copy, best-effort — reused by
 * reviewKnowledgeItem and updateKnowledgeItemInvitees, same split as
 * notifyInvitedLibraryUsers.
 */
async function emailInvitedLibraryUsers(
  users: { email: string; name: string | null }[],
  params: { knowledgeItemId: string; title: string; contributorName: string },
): Promise<void> {
  if (users.length === 0) return;
  // Through /sign-in so a signed-out invitee lands on the item, not a 404.
  const link = signInHref(`/library/${params.knowledgeItemId}`, APP_URL);
  await Promise.allSettled(
    users.map((user) =>
      sendLibraryInviteEmail(user.email, user.name ?? "there", {
        contributorName: params.contributorName,
        title: params.title,
        link,
      }),
    ),
  );
}

/**
 * PATCH /api/library/:id/invitees — adds and/or removes members from a
 * restricted item's invited list after submission (Restricted Knowledge
 * Library Submissions, Objective 05), mirrors updateEventInvitees. Both
 * add and remove notifications are gated on the item already being
 * visible (published/flagged) — a still-pending_review item's invited
 * list changes silently either way, since nothing is visible to notify
 * anyone *about* yet (same rationale as createKnowledgeItem's doc comment:
 * notifying about content invitees can't see would be worse than useless,
 * it'd leak the existence of an unreviewed submission). reviewKnowledgeItem's
 * publish branch is the sole "first time visible" notification site.
 */
export async function updateKnowledgeItemInvitees(
  itemId: string,
  actingUser: UserModel,
  input: { addUserIds: string[]; removeUserIds: string[] },
): Promise<{ added: number; removed: number }> {
  const item = await db.knowledgeItem.findUnique({
    where: { id: itemId },
    select: {
      id: true,
      title: true,
      status: true,
      visibility: true,
      contributorId: true,
      communities: { select: { communityId: true } },
    },
  });
  if (!item) throw new KnowledgeItemError(404, "Resource not found.");
  if (item.visibility !== KnowledgeVisibility.restricted) {
    throw new KnowledgeItemError(400, "Only a restricted item has an invited list.");
  }

  const isPrivileged = actingUser.role === Role.admin || actingUser.role === Role.moderator;
  const isContributor = actingUser.id === item.contributorId;
  if (!isPrivileged && !isContributor) {
    throw new KnowledgeItemError(403, "Only the submitter or a Library Steward/admin can manage invitees.");
  }

  const contributor = await db.user.findUnique({ where: { id: item.contributorId }, select: { name: true } });
  const contributorName = contributor?.name ?? "A member";

  // Re-resolved against directory eligibility, same rationale as
  // createKnowledgeItem — ids that aren't eligible (or already invited, or
  // the contributor) are silently dropped rather than erroring.
  const [addCandidates, alreadyInvited, removeCandidates] = await Promise.all([
    input.addUserIds.length > 0
      ? db.user.findMany({
          where: {
            id: { in: input.addUserIds, notIn: [item.contributorId] },
            tier: { in: DIRECTORY_TIERS },
            profile: { listInDirectory: true },
          },
          select: { id: true, email: true, name: true },
        })
      : Promise.resolve([]),
    input.addUserIds.length > 0
      ? db.knowledgeItemInvitee.findMany({
          where: { knowledgeItemId: itemId, userId: { in: input.addUserIds } },
          select: { userId: true },
        })
      : Promise.resolve([]),
    input.removeUserIds.length > 0
      ? db.knowledgeItemInvitee.findMany({
          where: { knowledgeItemId: itemId, userId: { in: input.removeUserIds } },
          select: { userId: true, user: { select: { email: true, name: true } } },
        })
      : Promise.resolve([]),
  ]);
  const alreadyInvitedIds = new Set(alreadyInvited.map((row) => row.userId));
  const newInvitees = addCandidates.filter((user) => !alreadyInvitedIds.has(user.id));
  const itemIsVisible = item.status === KnowledgeStatus.published || item.status === KnowledgeStatus.flagged;

  await db.$transaction(async (tx) => {
    if (newInvitees.length > 0) {
      await tx.knowledgeItemInvitee.createMany({
        data: newInvitees.map((user) => ({ knowledgeItemId: itemId, userId: user.id })),
      });
      if (itemIsVisible) {
        await notifyInvitedLibraryUsers(tx, {
          knowledgeItemId: itemId,
          title: item.title,
          contributorName,
          userIds: newInvitees.map((user) => user.id),
        });
      }
    }

    if (removeCandidates.length > 0) {
      const removeIds = removeCandidates.map((row) => row.userId);
      await tx.knowledgeItemInvitee.deleteMany({ where: { knowledgeItemId: itemId, userId: { in: removeIds } } });

      if (itemIsVisible) {
        const message = `You no longer have access to "${item.title}" in the Knowledge Library.`;
        await tx.notification.createMany({
          data: removeIds.map((userId) => ({
            recipientId: userId,
            type: NotificationType.library_item_removed,
            message,
            // No link: a removed invitee loses access to the item's
            // detail page, so a stored link would 404. Informational-only,
            // same rationale as event_removed.
            link: null,
          })),
        });
      }
    }
  });

  // Best-effort, same rationale as every other email call in this file —
  // the DB rows already reflect the new invited list by this point.
  await Promise.all([
    itemIsVisible
      ? emailInvitedLibraryUsers(newInvitees, { knowledgeItemId: itemId, title: item.title, contributorName })
      : Promise.resolve(),
    itemIsVisible && removeCandidates.length > 0
      ? Promise.allSettled(
          removeCandidates.map((row) =>
            sendLibraryLifecycleEmail(row.user.email, row.user.name ?? "there", {
              subject: `Update: ${item.title}`,
              message: `You no longer have access to "${item.title}" in the Knowledge Library.`,
              // No link — same rationale as the in-app notification above.
            }),
          ),
        )
      : Promise.resolve(),
  ]);

  await ensureCommunityMembership(
    newInvitees.map((user) => user.id),
    item.communities.map((c) => c.communityId),
  );

  return { added: newInvitees.length, removed: removeCandidates.length };
}

export async function getKnowledgeItemViewCount(knowledgeItemId: string): Promise<number> {
  return db.knowledgeItemView.count({ where: { knowledgeItemId } });
}

/**
 * Action-level visibility re-check for a restricted item (Authorization
 * re-checks, Objective 08) — mirrors the exact OR-shape
 * getPublishedKnowledgeItemById's read path already gates on (Objective 04):
 * public, the contributor, an invitee, or Steward/admin. Every action route
 * below that takes an item id from an untrusted caller re-checks this
 * independently rather than trusting that the page itself only ever renders
 * the button for someone who can see the item — same "every action route
 * re-checks independently" convention rsvpToEvent/startEventDiscussion
 * already follow for restricted events.
 */
export function canViewKnowledgeItem(
  item: { visibility: KnowledgeVisibility; contributorId: string; invitees: { userId: string }[] },
  actingUser: UserModel,
): boolean {
  const isPrivileged = actingUser.role === Role.admin || actingUser.role === Role.moderator;
  return (
    item.visibility === KnowledgeVisibility.public ||
    item.contributorId === actingUser.id ||
    item.invitees.some((invitee) => invitee.userId === actingUser.id) ||
    isPrivileged
  );
}

/**
 * Records a unique visit to a resource's detail page for the eye-icon
 * count, called from POST /api/library/:id/view on every page load. Mirrors
 * recordEventView — /library/[id] redirects a signed-out visitor to
 * /sign-in before this can ever fire, so `actingUser` is always a real
 * member and this dedupes on the `[knowledgeItemId, userId]` unique
 * constraint directly. 404s (not 403s) for a restricted item this viewer
 * can't see, same as the discussion/flag re-checks below, so a guessed id
 * doesn't confirm the item's existence.
 */
export async function recordKnowledgeItemView(knowledgeItemId: string, actingUser: UserModel): Promise<number> {
  const item = await db.knowledgeItem.findUnique({
    where: { id: knowledgeItemId },
    select: { id: true, visibility: true, contributorId: true, invitees: { select: { userId: true } } },
  });
  if (!item) throw new KnowledgeItemError(404, "Resource not found.");
  if (!canViewKnowledgeItem(item, actingUser)) throw new KnowledgeItemError(404, "Resource not found.");

  await db.knowledgeItemView.createMany({ data: { knowledgeItemId, userId: actingUser.id }, skipDuplicates: true });
  return getKnowledgeItemViewCount(knowledgeItemId);
}

/**
 * POST /api/library/:id/discussion (§4.9) — the on-demand "Start a
 * Discussion" action, any signed-in member (not just the contributor),
 * mirroring how any member can flag a published item. Unlike Events'
 * opt-in-at-creation checkbox, a Library item earns its thread lazily, the
 * first time anyone actually wants to discuss it — idempotent, so a second
 * call after one already exists just returns the existing thread instead
 * of erroring. Lives in the seeded "Library Discussions" forum
 * (LIBRARY_FORUM_SLUG), not Research & Resources.
 */
export async function startKnowledgeItemDiscussion(
  itemId: string,
  actingUser: UserModel,
): Promise<{ threadId: string }> {
  const item = await db.knowledgeItem.findUnique({
    where: { id: itemId },
    select: {
      id: true,
      title: true,
      status: true,
      visibility: true,
      contributorId: true,
      invitees: { select: { userId: true } },
      forumThread: { select: { id: true } },
      communities: { select: { communityId: true } },
    },
  });
  if (!item) throw new KnowledgeItemError(404, "Resource not found.");
  if (!canViewKnowledgeItem(item, actingUser)) throw new KnowledgeItemError(404, "Resource not found.");
  if (item.status !== KnowledgeStatus.published && item.status !== KnowledgeStatus.flagged) {
    throw new KnowledgeItemError(400, "Only a published resource can have a discussion thread.");
  }
  if (item.forumThread) return { threadId: item.forumThread.id };

  const forum = await db.forum.findUnique({ where: { slug: LIBRARY_FORUM_SLUG }, select: { id: true } });
  if (!forum) {
    throw new KnowledgeItemError(400, "The Library Discussions forum isn't set up yet — contact an admin.");
  }

  const thread = await db.$transaction(async (tx) => {
    const created = await tx.forumThread.create({
      data: { forumId: forum.id, authorId: actingUser.id, title: item.title, knowledgeItemId: item.id },
      select: { id: true },
    });
    await tx.forumPost.create({
      data: {
        threadId: created.id,
        authorId: actingUser.id,
        body: `Discussion thread for this resource. [View resource details](${APP_URL}/library/${item.id})`,
      },
    });
    return created;
  });

  await ensureCommunityMembership(
    [actingUser.id],
    item.communities.map((c) => c.communityId),
  );

  return { threadId: thread.id };
}

/**
 * /members/[memberId]'s Library section (§4.5/§4.9) — this member's
 * published/flagged submissions, newest first. Same visible-statuses gate
 * as getPublishedKnowledgeItems; a still-pending_review or rejected
 * submission stays private to /library/mine. `excludeId`/`limit` serve the
 * detail page's "More by this author" tab (skip the item being viewed, cap
 * the list); omitted, the profile page gets the full list as before.
 */
export async function getPublishedKnowledgeItemsByContributor(
  contributorId: string,
  /** null = signed-out visitor/crawler — gets only PUBLIC_KNOWLEDGE_ITEM_WHERE items. */
  viewerId: string | null,
  isPrivileged: boolean,
  options: { excludeId?: string; limit?: number } = {},
): Promise<LibraryCard[]> {
  const items = await db.knowledgeItem.findMany({
    where: {
      contributorId,
      ...(options.excludeId ? { id: { not: options.excludeId } } : {}),
      ...(viewerId === null
        ? PUBLIC_KNOWLEDGE_ITEM_WHERE
        : {
            status: { in: [KnowledgeStatus.published, KnowledgeStatus.flagged] },
            ...(isPrivileged
              ? {}
              : {
                  OR: [
                    { visibility: KnowledgeVisibility.public },
                    { contributorId: viewerId },
                    { invitees: { some: { userId: viewerId } } },
                  ],
                }),
          }),
    },
    select: LIBRARY_CARD_SELECT,
    orderBy: { createdAt: "desc" },
    ...(options.limit ? { take: options.limit } : {}),
  });
  return items.map(toLibraryCard);
}


const TRENDING_WINDOW_DAYS = 30;

/**
 * Dashboard "What's Trending" — library items with the most views in the
 * last 30 days. Gated the same way as getPublishedKnowledgeItemById: a
 * `public` item is visible to everyone, a `restricted` item only to its
 * contributor/invitees, and isPrivileged (admin/moderator) bypasses the gate
 * entirely.
 */
export async function getTrendingLibraryItems(
  userId: string,
  isPrivileged: boolean,
  limit = 3,
): Promise<{ id: string; title: string; contentType: KnowledgeContentType; viewCount: number }[]> {
  const since = new Date(Date.now() - TRENDING_WINDOW_DAYS * 24 * 60 * 60 * 1000);
  const grouped = await db.knowledgeItemView.groupBy({
    by: ["knowledgeItemId"],
    where: { createdAt: { gte: since } },
    _count: { knowledgeItemId: true },
    orderBy: { _count: { knowledgeItemId: "desc" } },
    take: limit,
  });
  if (grouped.length === 0) return [];

  const items = await db.knowledgeItem.findMany({
    where: {
      id: { in: grouped.map((group) => group.knowledgeItemId) },
      status: { in: [KnowledgeStatus.published, KnowledgeStatus.flagged] },
      ...(isPrivileged
        ? {}
        : {
            OR: [
              { visibility: KnowledgeVisibility.public },
              { contributorId: userId },
              { invitees: { some: { userId } } },
            ],
          }),
    },
    select: { id: true, title: true, contentType: true },
  });
  const byId = new Map(items.map((item) => [item.id, item]));

  return grouped.flatMap((group) => {
    const item = byId.get(group.knowledgeItemId);
    return item
      ? [{ id: item.id, title: item.title, contentType: item.contentType, viewCount: group._count.knowledgeItemId }]
      : [];
  });
}

/** /library/mine (§4.9) — a member's own submissions at any status, newest first. */
export async function getMySubmissions(contributorId: string): Promise<MySubmission[]> {
  const items = await db.knowledgeItem.findMany({
    where: { contributorId },
    select: {
      id: true,
      title: true,
      contentType: true,
      status: true,
      categories: { select: { category: { select: { name: true } } } },
      createdAt: true,
      updatedAt: true,
      publishedAt: true,
      contributionEvent: { select: { id: true } },
    },
    orderBy: { createdAt: "desc" },
  });

  return items.map(({ contributionEvent, ...item }) => ({
    ...item,
    categories: item.categories.map(({ category }) => category),
    createdAt: item.createdAt.toISOString(),
    updatedAt: item.updatedAt.toISOString(),
    publishedAt: item.publishedAt?.toISOString() ?? null,
    hasEarnedHours: contributionEvent !== null,
  }));
}

/** Draft count for the dashboard's "All My Activity" link (Save as Draft initiative). */
export async function getDraftKnowledgeItemCount(contributorId: string): Promise<number> {
  return db.knowledgeItem.count({ where: { contributorId, status: KnowledgeStatus.draft } });
}

/** GET /api/admin/library/review-queue (§4.9) — Steward/admin pre-publish queue. */
export async function getReviewQueue(): Promise<ReviewQueueItem[]> {
  const items = await db.knowledgeItem.findMany({
    where: { status: KnowledgeStatus.pending_review },
    select: {
      id: true,
      title: true,
      description: true,
      contentType: true,
      level: true,
      categories: { select: { category: { select: { name: true } } } },
      contributor: { select: { name: true, email: true } },
      deidentificationConfirmed: true,
      youtubeUrl: true,
      externalUrl: true,
      attachments: { select: { id: true, fileName: true, mimeType: true, sizeBytes: true, objectKey: true } },
      visibility: true,
      invitees: { select: { user: { select: { name: true } } } },
      createdAt: true,
    },
    orderBy: { createdAt: "asc" },
  });

  return items.map((item) => ({
    ...item,
    // Non-null assertions, not fallback values — every pending_review row
    // passed through submit-time validation (withContentTypeRefinements),
    // which requires both to be set; only a still-draft row could have
    // either null, and this query already excludes those.
    description: item.description!,
    level: item.level!,
    categories: item.categories.map(({ category }) => category),
    invitees: item.invitees.map((invitee) => invitee.user),
    createdAt: item.createdAt.toISOString(),
  }));
}

/** Cheap count for the `/admin` dashboard badge — mirrors getReviewQueue's filter. */
export async function getReviewQueueCount(): Promise<number> {
  return db.knowledgeItem.count({ where: { status: KnowledgeStatus.pending_review } });
}

const CURATE_RESOURCE_ACTIVITY_KEY = "curate_resource";

/**
 * POST /api/admin/library/:id/publish (§4.9) — transitions a pending_review
 * item to published or rejected and notifies the submitter
 * (resource_review_update), mirroring how createPostComment notifies a
 * post's author. Only pending_review items can be acted on — already-
 * reviewed items (or a double-submit) are rejected with a 409-shaped error.
 *
 * On publish, also auto-credits Knowledge Hours (§4.4/§4.9) via the
 * curate_resource rule, same pattern as createPost's blog_post auto-earn —
 * best-effort: publishing must still succeed if the rule is missing/inactive,
 * and the entry lands pending in the admin's counterpart-less confirmation
 * queue since a curated-resource submission has no natural counterpart.
 */
export async function reviewKnowledgeItem(id: string, action: "publish" | "reject"): Promise<{ id: string; status: KnowledgeStatus }> {
  const item = await db.knowledgeItem.findUnique({
    where: { id },
    select: {
      id: true,
      title: true,
      status: true,
      contributorId: true,
      visibility: true,
      publishedAt: true,
      contributor: { select: { name: true } },
      // Set when an earlier publish already credited Knowledge Hours — an
      // unpublished item being republished keeps those and earns no more.
      contributionEvent: { select: { id: true } },
    },
  });
  if (!item) throw new KnowledgeItemError(404, "Resource not found.");
  if (item.status !== KnowledgeStatus.pending_review) {
    throw new KnowledgeItemError(400, `This resource is already ${item.status}.`);
  }

  const status = action === "publish" ? KnowledgeStatus.published : KnowledgeStatus.rejected;
  const contributorName = item.contributor.name ?? "A member";
  const curateResourceRule =
    action === "publish"
      ? await db.contributionRule.findUnique({ where: { activityKey: CURATE_RESOURCE_ACTIVITY_KEY } })
      : null;

  const now = new Date();
  const { updated, invitees } = await db.$transaction(async (tx) => {
    const result = await tx.knowledgeItem.update({
      where: { id },
      data: {
        status,
        // lastActivityAt starts at the publish time — the item's first
        // What's New appearance — rather than its (possibly much earlier)
        // draft creation time.
        // A republished (previously unpublished) item keeps its original
        // publish date, so it returns to its old place in the feed rather
        // than resurfacing as new.
        ...(action === "publish" ? { publishedAt: item.publishedAt ?? now, lastActivityAt: now } : {}),
      },
      select: { id: true, status: true },
    });

    if (
      !item.contributionEvent &&
      curateResourceRule &&
      curateResourceRule.active &&
      curateResourceRule.type === LedgerTransactionType.earned
    ) {
      const event = await tx.contributionEvent.create({
        data: {
          ruleId: curateResourceRule.id,
          actorId: item.contributorId,
          note: `Library submission: ${item.title}`,
          source: ContributionSource.library_submission,
          knowledgeItemId: item.id,
        },
      });

      await tx.contributionLedger.create({
        data: {
          userId: item.contributorId,
          eventId: event.id,
          type: LedgerTransactionType.earned,
          status: LedgerStatus.pending,
          hours: curateResourceRule.hours,
        },
      });
    }

    // Restricted Knowledge Library Submissions, Objective 05: the sole
    // "new restricted submission" notification site, deferred from
    // creation (createKnowledgeItem's doc comment) since a pending_review
    // item is invisible to everyone, invitees included, until this
    // publish transition makes it visible for the first time. Read fresh
    // from the DB inside the transaction rather than trusting any
    // caller-supplied list.
    let notifiedInvitees: { userId: string; email: string; name: string | null }[] = [];
    if (action === "publish" && item.visibility === KnowledgeVisibility.restricted) {
      const currentInvitees = await tx.knowledgeItemInvitee.findMany({
        where: { knowledgeItemId: item.id },
        select: { userId: true, user: { select: { email: true, name: true } } },
      });
      notifiedInvitees = currentInvitees.map((invitee) => ({
        userId: invitee.userId,
        email: invitee.user.email,
        name: invitee.user.name,
      }));
      await notifyInvitedLibraryUsers(tx, {
        knowledgeItemId: item.id,
        title: item.title,
        contributorName,
        userIds: notifiedInvitees.map((invitee) => invitee.userId),
      });
    }

    return { updated: result, invitees: notifiedInvitees };
  });

  await createNotification({
    recipientId: item.contributorId,
    type: NotificationType.resource_review_update,
    message:
      action === "publish"
        ? `Your submission "${item.title}" was published to the Knowledge Library.`
        : `Your submission "${item.title}" was not approved for the Knowledge Library.`,
    link: "/library/mine",
  });

  if (invitees.length > 0) {
    await emailInvitedLibraryUsers(invitees, { knowledgeItemId: item.id, title: item.title, contributorName });
  }

  return updated;
}

/**
 * POST /api/library/:id/unpublish (§4.9) — takes a live (published or
 * flagged) item back down to `unpublished`, by its contributor or a
 * Steward/admin (same authority as updateKnowledgeItem). Nothing else is
 * touched: visibility, invitees, views, earned Knowledge Hours and the
 * discussion thread all stay (the thread is hidden from everyone but the
 * contributor and Stewards/admins while the item is down — see
 * forums-server's isKnowledgeItemThreadVisible). Republishing is an edit +
 * "Submit for Review", which goes through pending_review and a Steward again;
 * reviewKnowledgeItem then keeps the original publish date and credits no
 * second set of hours. Audit-logged either way; a Steward/admin unpublishing
 * someone else's item also notifies the contributor. The caller re-syncs the
 * search index.
 */
export async function unpublishKnowledgeItem(
  id: string,
  actingUser: UserModel,
): Promise<{ id: string; status: KnowledgeStatus }> {
  const item = await db.knowledgeItem.findUnique({
    where: { id },
    select: { id: true, title: true, status: true, contributorId: true },
  });
  if (!item) throw new KnowledgeItemError(404, "Resource not found.");
  const isPrivileged = actingUser.role === Role.admin || actingUser.role === Role.moderator;
  const isContributor = item.contributorId === actingUser.id;
  if (!isPrivileged && !isContributor) {
    // Same 404-not-403 as flagKnowledgeItem: don't confirm the id to strangers.
    throw new KnowledgeItemError(404, "Resource not found.");
  }
  if (item.status !== KnowledgeStatus.published && item.status !== KnowledgeStatus.flagged) {
    throw new KnowledgeItemError(400, "Only a published resource can be unpublished.");
  }

  const updated = await db.$transaction(async (tx) => {
    const result = await tx.knowledgeItem.update({
      where: { id },
      // A pending community flag is moot once the item is down; the item
      // is re-reviewed by a Steward before it can go live again anyway.
      data: { status: KnowledgeStatus.unpublished, flagReason: null },
      select: { id: true, status: true },
    });
    // Logged either way, same split as deleteKnowledgeItem's self_deleted/deleted.
    await recordAdminAction(
      {
        actorId: actingUser.id,
        action: isContributor ? "content.self_unpublished" : "content.unpublished",
        entityType: "KnowledgeItem",
        entityId: id,
      },
      tx,
    );
    return result;
  });

  if (!isContributor) {
    await createNotification({
      recipientId: item.contributorId,
      type: NotificationType.resource_review_update,
      message: `Your resource "${item.title}" was unpublished by a Library Steward. You can edit it and submit it for review again.`,
      link: `/library/${item.id}`,
    });
  }

  return updated;
}

/**
 * POST /api/library/:id/flag (§4.9) — community flagging. Only a currently
 * `published` item can be flagged (not pending_review/rejected, and not a
 * second time while already flagged) — a Steward resolves a flagged item
 * back to published or removes it, which is out of scope for this
 * objective (no admin tooling for it yet). Re-checks canViewKnowledgeItem
 * (Objective 08) before the status gate, same 404-not-403 rationale as
 * startKnowledgeItemDiscussion — a non-invitee flagging a restricted item's
 * guessed id shouldn't learn it exists.
 */
export async function flagKnowledgeItem(
  id: string,
  actingUser: UserModel,
  reason: string,
): Promise<{ id: string; status: KnowledgeStatus }> {
  const item = await db.knowledgeItem.findUnique({
    where: { id },
    select: { id: true, status: true, visibility: true, contributorId: true, invitees: { select: { userId: true } } },
  });
  if (!item) throw new KnowledgeItemError(404, "Resource not found.");
  if (!canViewKnowledgeItem(item, actingUser)) throw new KnowledgeItemError(404, "Resource not found.");
  if (item.status !== KnowledgeStatus.published) {
    throw new KnowledgeItemError(400, "Only a published resource can be flagged.");
  }

  return db.knowledgeItem.update({
    where: { id },
    data: { status: KnowledgeStatus.flagged, flagReason: reason },
    select: { id: true, status: true },
  });
}

/**
 * PATCH /api/admin/content (§4.11) — a Steward/admin resolving a flagged
 * item from the shared moderation queue: "dismiss" returns it to published
 * (stays visible, unchanged), "remove" rejects it, the same status Library
 * items already use to mean "not visible" (getPublishedKnowledgeItems only
 * shows published/flagged).
 */
export async function resolveFlaggedKnowledgeItem(
  id: string,
  action: "dismiss" | "remove",
  adminId: string,
): Promise<{ id: string; status: KnowledgeStatus }> {
  const item = await db.knowledgeItem.findUnique({ where: { id }, select: { id: true, status: true } });
  if (!item) throw new KnowledgeItemError(404, "Resource not found.");
  if (item.status !== KnowledgeStatus.flagged) {
    throw new KnowledgeItemError(400, "This resource is not currently flagged.");
  }

  return db.$transaction(async (tx) => {
    const updated = await tx.knowledgeItem.update({
      where: { id },
      data: {
        status: action === "remove" ? KnowledgeStatus.rejected : KnowledgeStatus.published,
        flagReason: null,
      },
      select: { id: true, status: true },
    });
    await recordAdminAction(
      {
        actorId: adminId,
        action: action === "remove" ? "content.removed" : "content.dismissed",
        entityType: "KnowledgeItem",
        entityId: id,
      },
      tx,
    );
    return updated;
  });
}
