import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { getSessionUser } from "@/lib/auth";
import { ShareButton } from "@/components/shared/share-button";
import {
  getKnowledgeItemPreviewById,
  getKnowledgeItemRoster,
  getPublishedKnowledgeItemById,
  getPublishedKnowledgeItemsByContributor,
  isKnowledgeItemPubliclyReadable,
} from "@/lib/library-server";
import { MessageMemberButton } from "@/components/members/message-member-button";
import { FollowMemberButton } from "@/components/members/follow-member-button";
import { getDirectoryMemberById, getMentionableMembers } from "@/lib/members-server";
import { getForumThreadDetail } from "@/lib/forums-server";
import { flattenForumPostBodies, LIBRARY_FORUM_SLUG } from "@/lib/forums";
import { mentionCandidatesUsedIn } from "@/lib/mentions";
import { CONTENT_TYPE_LABELS, LEVEL_LABELS, postedAt } from "@/lib/library";
import { FEED_TYPE_LABELS } from "@/lib/feed";
import { youtubeEmbedUrl, youtubeThumbnailUrl } from "@/lib/youtube";
import { KnowledgeContentType, KnowledgeStatus, KnowledgeVisibility, Role, Tier } from "@/lib/generated/prisma/enums";
import { Avatar } from "@/components/ui/avatar";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { BackLink } from "@/components/back-link";
import { ResourcePreview } from "@/components/library/resource-preview";
import { LibraryFlagButton } from "@/components/library/library-flag-button";
import { DeleteLibraryItemButton } from "@/components/library/delete-library-item-button";
import { UnpublishLibraryItemButton } from "@/components/library/unpublish-library-item-button";
import { LibraryDiscussionLink } from "@/components/library/library-discussion-link";
import { LibraryViewCounter } from "@/components/library/library-view-counter";
import { ManageLibraryInvitees } from "@/components/library/manage-invitees";
import { LibraryDetailTabs } from "@/components/library/library-detail-tabs";
import { LibraryItemCard } from "@/components/library/library-item-card";
import { ForumThreadView } from "@/components/forums/forum-thread-view";
import { SavedBanner } from "@/components/saved-banner";
import { HighlightText } from "@/components/highlight-text";
import { RestrictedAccessNotice } from "@/components/restricted-access-notice";

const MORE_BY_LIMIT = 4;

function formatDate(iso: string) {
  return new Date(iso).toLocaleDateString(undefined, { year: "numeric", month: "long", day: "numeric" });
}

const META_DESCRIPTION_MAX = 160;

// Shown above a not-yet-live item's preview (its contributor, or a Steward,
// viewing it before it's published) — see getKnowledgeItemPreviewById.
const PREVIEW_NOTE: Record<string, { label: string; text: string }> = {
  [KnowledgeStatus.draft]: {
    label: "Draft preview",
    text: "Only you can see this. It's how the resource will look once it's submitted and published.",
  },
  [KnowledgeStatus.pending_review]: {
    label: "Pending review",
    text: "A Steward is reviewing this resource. Other members will see it here once it's published.",
  },
  [KnowledgeStatus.rejected]: {
    label: "Not published",
    text: "This resource was rejected. Edit it and resubmit to send it back for review.",
  },
  [KnowledgeStatus.unpublished]: {
    label: "Unpublished",
    text: "Hidden from the Library, search and the feed, along with its discussion. Edit it and submit it for review to republish.",
  },
};

const SAVED_MESSAGE: Record<string, string> = {
  [KnowledgeStatus.draft]: "Draft saved.",
  [KnowledgeStatus.pending_review]: "Submitted for review.",
  [KnowledgeStatus.unpublished]: "Changes saved.",
};

function metaDescription(text: string): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > META_DESCRIPTION_MAX ? `${flat.slice(0, META_DESCRIPTION_MAX - 1).trimEnd()}…` : flat;
}

export async function generateMetadata({ params }: { params: { id: string } }): Promise<Metadata> {
  const user = await getSessionUser();
  const isPrivileged = user?.role === Role.moderator || user?.role === Role.admin;
  // Signed-out (null) gets the public-only gate, so a crawler sees real
  // metadata for exactly the items it can read and "not found" otherwise.
  const item = await getPublishedKnowledgeItemById(params.id, user?.id ?? null, isPrivileged);
  if (!item) {
    const preview = user ? await getKnowledgeItemPreviewById(params.id, user.id, isPrivileged) : null;
    return preview
      ? { title: `Preview: ${preview.title} — Knowledge Library`, robots: { index: false } }
      : { title: "Resource not found", robots: { index: false } };
  }
  const description = metaDescription(item.description);
  const path = `/library/${item.id}`;
  return {
    title: `${item.title} — Knowledge Library`,
    description,
    alternates: { canonical: path },
    openGraph: {
      type: "article",
      url: path,
      title: item.title,
      description,
      ...(item.heroImageUrl ? { images: [{ url: item.heroImageUrl, alt: item.title }] } : {}),
    },
    // Members-only items (restricted/flagged) render for the right members
    // but must never be indexed if a crawler somehow reaches one signed in.
    ...(item.visibility === KnowledgeVisibility.public && item.status === KnowledgeStatus.published
      ? {}
      : { robots: { index: false } }),
  };
}

/**
 * /library/[id] (§4.9) — detail page, public for signed-out readers when
 * the item passes PUBLIC_KNOWLEDGE_ITEM_WHERE (SEO objective 789ae42a;
 * they get a read-only view), members-gated otherwise; replacing the browse
 * grid's old preview modal. Originally member-only detail page, replacing the browse
 * grid's old preview modal. Published/flagged items for readers; a
 * draft/pending_review/rejected item renders as a preview for its own
 * contributor (or a Steward) only — with a status banner and without the
 * social parts (discussion, views, share, flag, more-by) — and 404s for
 * everyone else. Mirrors /blog/[slug]'s depth (author
 * byline, badges, edit/flag actions) but swaps Blog's native comments for
 * an on-demand link into the Library Discussions forum, since KnowledgeItem
 * has no body/comment model of its own.
 */
export default async function LibraryItemDetailPage({
  params,
  searchParams,
}: {
  params: { id: string };
  searchParams: { q?: string };
}) {
  const user = await getSessionUser();
  // null = signed-out reader (or crawler): public items only, read-only.
  const viewerId = user?.id ?? null;

  const isPrivileged = user?.role === Role.moderator || user?.role === Role.admin;
  const published = await getPublishedKnowledgeItemById(params.id, viewerId, isPrivileged);
  const item = published ?? (user ? await getKnowledgeItemPreviewById(params.id, user.id, isPrivileged) : null);
  if (!item) notFound();
  const isPreview = !published;
  const q = searchParams.q?.trim() || undefined;

  const authorProfile = await getDirectoryMemberById(item.contributor.id);
  const canEdit = !!user && (user.id === item.contributor.id || isPrivileged);
  const isRestricted = item.visibility === KnowledgeVisibility.restricted;
  const roster = isRestricted && user && !isPreview ? await getKnowledgeItemRoster(item.id) : null;
  const isInvited = roster?.some((member) => member.userId === user?.id) ?? false;
  const isPrivilegedOverride = !!user && isPrivileged && isRestricted && item.contributor.id !== user.id && !isInvited;

  const thread = item.forumThreadId && !isPreview
    ? await getForumThreadDetail(LIBRARY_FORUM_SLUG, item.forumThreadId, viewerId ?? undefined, isPrivileged)
    : null;
  const allMentionableMembers = thread ? await getMentionableMembers() : [];
  // A signed-out page only ships the members actually tagged in the thread.
  const mentionableMembers =
    thread && !user ? mentionCandidatesUsedIn(flattenForumPostBodies(thread.posts), allMentionableMembers) : allMentionableMembers;

  // "More by this author" — same visibility gate as the author's profile
  // Library tab (published/flagged only; restricted only if the viewer is
  // invited, the contributor, or privileged). Skipped when the author has no
  // directory profile: that's the same signal the byline uses to stay
  // unlinked, and "View all" would have nowhere to go. Fetches one past the
  // cap to know whether a "View all" link is warranted.
  const moreByFetched = authorProfile && !isPreview
    ? await getPublishedKnowledgeItemsByContributor(item.contributor.id, viewerId, isPrivileged, {
        excludeId: item.id,
        limit: MORE_BY_LIMIT + 1,
      })
    : [];
  const moreBy = moreByFetched.slice(0, MORE_BY_LIMIT);
  const authorName = item.contributor.name ?? "this author";

  // A custom hero image always wins. With none set, the video's YouTube
  // thumbnail is the browse-card/feed cover, but not here: the embedded
  // player in ResourcePreview already shows the video, so a thumbnail banner
  // above it would be redundant. Fall back to the thumbnail only when the
  // link can't be embedded.
  const heroImageUrl =
    item.heroImageUrl ?? (item.youtubeUrl && !youtubeEmbedUrl(item.youtubeUrl) ? youtubeThumbnailUrl(item.youtubeUrl) : null);

  const discussionPanel = thread ? (
    <ForumThreadView
      threadId={thread.id}
      // Drop the auto-authored opening post (always posts[0] — created
      // atomically with the thread in startKnowledgeItemDiscussion)
      // linking back to this resource: redundant here since we're
      // already on the resource page. The standalone
      // /forums/[category]/[threadId] view keeps it.
      posts={thread.posts.slice(1)}
      requireDeidentification={false}
      mentionableMembers={mentionableMembers}
      currentUserId={viewerId}
      isPrivileged={isPrivileged}
      highlightQuery={q}
    />
  ) : null;

  const moreByPanel =
    moreBy.length > 0 && authorProfile ? (
      <div className="flex flex-col gap-4">
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          {moreBy.map((other) => (
            <LibraryItemCard key={other.id} item={other} canEdit={canEdit} canFlag={!!user} />
          ))}
        </div>
        {user && moreByFetched.length > MORE_BY_LIMIT && (
          <Link href={`/members/${authorProfile.id}`} className="text-sm font-medium text-primary hover:underline">
            View all by {authorName}
          </Link>
        )}
      </div>
    ) : null;

  return (
    <main className="mx-auto max-w-3xl px-3 py-8 sm:px-8 sm:py-16">
      <BackLink
        fallbackHref={isPreview ? "/library/mine" : user ? "/library" : "/"}
        className="mb-6 inline-flex items-center gap-1 text-sm text-muted-foreground hover:underline"
      />
      <SavedBanner message={isPreview ? SAVED_MESSAGE[item.status] : undefined} />

      {isPreview && PREVIEW_NOTE[item.status] && (
        <div className="mb-6 flex flex-col gap-3 rounded-lg border border-warning/40 bg-warning/5 px-4 py-3 sm:flex-row sm:items-center sm:justify-between">
          <div className="text-sm">
            <p className="font-semibold text-foreground">{PREVIEW_NOTE[item.status].label}</p>
            <p className="text-muted-foreground">{PREVIEW_NOTE[item.status].text}</p>
          </div>
          <Button asChild size="sm" className="shrink-0">
            <Link href={`/library/${item.id}/edit`}>
              {item.status === KnowledgeStatus.pending_review ? "Edit" : "Continue editing"}
            </Link>
          </Button>
        </div>
      )}

      {isPrivilegedOverride && user && (
        <RestrictedAccessNotice role={user.role} ownerName={item.contributor.name ?? "the contributor"} />
      )}

      {heroImageUrl && (
        <div className="mb-6 flex h-72 w-full items-center justify-center overflow-hidden rounded-lg bg-muted">
          {/* eslint-disable-next-line @next/next/no-img-element -- MinIO-proxied or external YouTube URL, not a next/image-eligible local asset */}
          <img src={heroImageUrl} alt={item.title} className="h-full w-full object-cover" />
        </div>
      )}

      <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground">{FEED_TYPE_LABELS.library}</p>

      <div className="mb-3 flex flex-wrap items-center gap-2">
        {item.categories.map((category) => (
          <Badge key={category.slug} variant="info" className="w-fit">
            {category.communityName} · {category.name}
          </Badge>
        ))}
        <Badge variant="neutral">{CONTENT_TYPE_LABELS[item.contentType]}</Badge>
        {item.level && <Badge variant="neutral">{LEVEL_LABELS[item.level]}</Badge>}
        {item.status === KnowledgeStatus.flagged && <Badge variant="danger">Flagged</Badge>}
        {item.contentType === KnowledgeContentType.case_study && item.deidentificationConfirmed && (
          <Badge variant="info">De-identification confirmed</Badge>
        )}
      </div>

      <h1 className="mb-3 text-2xl font-bold tracking-tight">
        <HighlightText text={item.title} query={q} />
      </h1>

      <div className="mb-8 flex items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-3">
          {authorProfile && user ? (
            <Link
              href={`/members/${authorProfile.id}`}
              aria-label={`View ${item.contributor.name ?? "this member"}'s profile`}
              className="flex items-center gap-3 text-left"
            >
              <Avatar name={item.contributor.name ?? "Member"} src={authorProfile.avatarUrl} size="sm" />
              <div className="text-sm text-muted-foreground">
                <div className="font-medium text-foreground">{item.contributor.name ?? "Member"}</div>
                <div>{formatDate(postedAt(item))}</div>
              </div>
            </Link>
          ) : (
            <div className="flex items-center gap-3">
              <Avatar name={item.contributor.name ?? "Member"} size="sm" />
              <div className="text-sm text-muted-foreground">
                <div className="font-medium text-foreground">{item.contributor.name ?? "A member"}</div>
                <div>{formatDate(postedAt(item))}</div>
              </div>
            </div>
          )}
          {authorProfile && user && item.contributor.id !== user.id && (
            <>
              {authorProfile.tier !== Tier.friend && (
                <MessageMemberButton memberId={authorProfile.id} memberName={item.contributor.name ?? "this member"} />
              )}
              <FollowMemberButton memberId={authorProfile.id} memberName={item.contributor.name ?? "this member"} />
            </>
          )}
        </div>
        {!isPreview && <LibraryViewCounter itemId={item.id} initialViews={item.viewCount} record={!!user} />}
      </div>

      {item.contentType !== KnowledgeContentType.blog_post && !item.body?.trim() && item.description && (
        <p className="mb-8 whitespace-pre-wrap text-base leading-relaxed text-muted-foreground">
          <HighlightText text={item.description} query={q} />
        </p>
      )}

      <ResourcePreview
        title={item.title}
        contentType={item.contentType}
        youtubeUrl={item.youtubeUrl}
        externalUrl={item.externalUrl}
        attachment={item.attachment}
        body={item.body}
        highlightQuery={q}
      />

      <div className="mt-6 flex flex-wrap items-center gap-3">
        {canEdit && (
          <Button asChild size="sm" variant="outline">
            <Link href={`/library/${item.id}/edit`}>Edit Resource</Link>
          </Button>
        )}
        {canEdit && !isPreview && (
          <UnpublishLibraryItemButton itemId={item.id} title={item.title} isOwnItem={item.contributor.id === user?.id} />
        )}
        {canEdit && (
          <DeleteLibraryItemButton
            itemId={item.id}
            title={item.title}
            hasEarnedHours={item.hasEarnedHours}
            redirectTo="/library/mine"
          />
        )}
        {user && item.status === KnowledgeStatus.published && <LibraryFlagButton itemId={item.id} initialFlagged={false} />}
        {user && !isPreview && !item.forumThreadId && (
          <LibraryDiscussionLink itemId={item.id} initialThreadId={item.forumThreadId} />
        )}
        {/* Signed-out readers can pass a public item along too. */}
        {!isPreview && isKnowledgeItemPubliclyReadable(item) && <ShareButton path={`/library/${item.id}`} title={item.title} />}
      </div>

      {!user && (
        <div className="mt-8 rounded-[10px] border bg-muted/40 p-4 text-sm">
          <p className="mb-1 font-medium text-foreground">Shared in the NASIHA Knowledge Library</p>
          <p className="text-muted-foreground">
            NASIHA members share resources, teach, and give each other feedback.{" "}
            <Link href="/join" className="font-medium text-primary hover:underline">
              Apply to become a member
            </Link>{" "}
            to browse the full library and join the discussion, or{" "}
            <Link href="/sign-in" className="font-medium text-primary hover:underline">
              sign in
            </Link>
            .
          </p>
        </div>
      )}

      {roster ? (
        canEdit ? (
          <div className="mt-8">
            <ManageLibraryInvitees itemId={item.id} initialRoster={roster} />
          </div>
        ) : (
          <div className="mt-8 flex flex-col gap-2 border-t pt-6">
            <h2 className="text-sm font-semibold">Invited members ({roster.length})</h2>
            <ul className="flex flex-col divide-y">
              {roster.map((member) => (
                <li key={member.userId} className="flex items-center gap-2 py-2">
                  <Avatar name={member.name ?? "Member"} src={member.avatarUrl} size="xs" />
                  <span className="text-sm">{member.name ?? "A member"}</span>
                </li>
              ))}
            </ul>
          </div>
        )
      ) : null}

      {item.tags.length > 0 && (
        <div className="mt-8 flex flex-wrap gap-2">
          {item.tags.map((tag) => (
            <Badge key={tag.slug} variant="neutral">
              {tag.name}
            </Badge>
          ))}
        </div>
      )}

      {thread && moreBy.length > 0 ? (
        <LibraryDetailTabs
          replyCount={thread.replyCount}
          authorName={authorName}
          discussionContent={discussionPanel}
          moreContent={moreByPanel}
        />
      ) : thread ? (
        <div className="mt-10 border-t pt-8">
          <h2 className="mb-4 text-lg font-semibold">Discussion</h2>
          {discussionPanel}
        </div>
      ) : moreBy.length > 0 ? (
        <div className="mt-10 border-t pt-8">
          <h2 className="mb-4 text-lg font-semibold">More by {authorName}</h2>
          {moreByPanel}
        </div>
      ) : null}
    </main>
  );
}
