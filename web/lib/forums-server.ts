import "server-only";
import { db } from "@/lib/db";
import {
  EventVisibility,
  ForumThreadVisibility,
  KnowledgeStatus,
  KnowledgeVisibility,
  NotificationType,
  PastedImageOwnerType,
  RecordingOwnerType,
} from "@/lib/generated/prisma/enums";
import type { Prisma } from "@/lib/generated/prisma/client";
import { createNotification } from "@/lib/notifications-server";
import { recordAdminAction } from "@/lib/audit-server";
import { getDirectoryMembersByIds, getMentionableMembers } from "@/lib/members-server";
import { getProfileAvatarUrl } from "@/lib/storage";
import { findMentionedMembers } from "@/lib/mentions";
import { getSystemUserIds } from "@/lib/system-user";
import { reflectionImageUrl } from "@/lib/reflection-images";
import { DIRECTORY_TIERS } from "@/lib/members";
import { CLINICAL_DISCUSSIONS_SLUG, EVENTS_FORUM_SLUG, FROM_THE_WEB_FORUM_SLUG, LIBRARY_FORUM_SLUG, RETIRED_NEED_HELP_FORUM_SLUG } from "@/lib/forums";
import { isIndexableForumThread } from "@/lib/forum-indexing";
import { ensureCommunityMembership, getMemberCommunityContext, type MemberCommunityContext } from "@/lib/profile-server";
import {
  emailGroupParticipantsAboutPost,
  groupMessageLink,
  markGroupMessageRead,
  notifyAddedToGroup,
  notifyGroupOfAdditions,
} from "@/lib/inbox-groups-server";
import { MAX_GROUP_MESSAGE_PARTICIPANTS } from "@/lib/inbox";
import { countPastedImageReferences, linkPastedImages, MAX_PASTED_IMAGES_PER_BODY } from "@/lib/pasted-images-server";
import { countSharedRecordingTargets, linkSharedRecording, unlinkSharedRecordings } from "@/lib/quick-recordings-server";
import { validSkillIds } from "@/lib/skills-server";
import type {
  ForumCategory,
  ForumThreadListItem,
  ForumThreadDetail,
  ForumThreadRosterMember,
  ForumPostNode,
  MemberForumThread,
} from "@/lib/forums";

export class ForumError extends Error {
  constructor(
    public readonly status: 400 | 403 | 404,
    message: string,
  ) {
    super(message);
  }
}

/**
 * /forums (§4.13) — the six member-browsable seeded forum categories,
 * admin-manageable but not editable here yet. Excludes Events Discussion and
 * Library Discussions: those two forums only ever get threads on-demand,
 * created from an Event's/Knowledge Library item's own detail page rather
 * than picked by a member browsing here, so listing them as a browsable
 * category would be a dead end (no "new thread" flow reachable from here)
 * and could leak the existence of a thread whose visibility is inherited
 * from a restricted event/item to members who can't see it. Their threads
 * stay reachable via the source item's page and direct
 * /forums/{events,library-discussions}/[threadId] URLs (still subject to
 * getForumThreadDetail's visibility check) — only this index listing hides
 * them. postCount/lastActivityAt are derived from each thread's latest post
 * (every thread has at least one, from creation) so the "most active" /
 * "most recent" sort buttons on the page have something to sort by without
 * a denormalized column on Forum itself.
 */
export async function getForumCategories(userId?: string, isPrivileged = false): Promise<ForumCategory[]> {
  const forums = await db.forum.findMany({
    where: { active: true, slug: { notIn: [EVENTS_FORUM_SLUG, LIBRARY_FORUM_SLUG, FROM_THE_WEB_FORUM_SLUG] } },
    select: {
      id: true,
      name: true,
      slug: true,
      description: true,
      category: { select: { communityId: true } },
      threads: {
        select: {
          _count: { select: { posts: true } },
          posts: { select: { createdAt: true }, orderBy: { createdAt: "desc" }, take: 1 },
          event: EVENT_THREAD_ACCESS_SELECT,
          knowledgeItem: KNOWLEDGE_ITEM_THREAD_ACCESS_SELECT,
          ...OWN_THREAD_ACCESS_SELECT,
        },
      },
    },
    orderBy: { displayOrder: "asc" },
  });

  // Community-based-categorization initiative, objective 6 — a non-member
  // of a category-forum's parent community doesn't even see its tile, same
  // hard boundary getForumBySlug enforces at the page level. Every
  // pre-existing (untouched) forum (categoryId null) is exempt.
  const member = await getMemberCommunityContext(userId ?? null);
  const accessibleForums = forums.filter((forum) => isForumAccessibleToMember(forum, member, isPrivileged));

  return accessibleForums.map((forum) => {
    // Same per-thread visibility gate getForumBySlug's own thread list
    // applies (isThreadVisible, minus the forum-level access check already
    // applied above) — threadCount/postCount/lastActivityAt must reflect
    // only what this viewer can actually see. Before this fix, a forum with
    // Member-Initiated Restricted threads (§4.13/§11.16) this viewer wasn't
    // invited to counted (and dated) those threads anyway: the tile read
    // "N threads" while clicking in showed fewer (or none) — the restricted
    // threads' existence, activity, and reply volume were leaking through
    // the count even though the threads themselves stayed hidden.
    const visibleThreads = forum.threads.filter(
      (thread) =>
        !thread.removed &&
        isEventThreadVisible(thread.event, userId) &&
        isKnowledgeItemThreadVisible(thread.knowledgeItem, userId, isPrivileged) &&
        isOwnThreadVisible(thread, userId, isPrivileged),
    );
    const postCount = visibleThreads.reduce((sum, thread) => sum + thread._count.posts, 0);
    const lastActivityAt = visibleThreads.reduce<Date | null>((latest, thread) => {
      const postDate = thread.posts[0]?.createdAt;
      if (!postDate) return latest;
      return !latest || postDate > latest ? postDate : latest;
    }, null);

    return {
      id: forum.id,
      name: forum.name,
      slug: forum.slug,
      description: forum.description,
      threadCount: visibleThreads.length,
      postCount,
      lastActivityAt: lastActivityAt ? lastActivityAt.toISOString() : null,
      communityId: forum.category?.communityId ?? null,
    };
  });
}

// A restricted (invited-only) Event's discussion thread carries the same
// visibility as the event itself (§4.6 extension) — the Events forum has no
// per-thread ACL of its own, so every read path that can surface a thread
// (browse list, search, direct URL, a member's profile, a reply/view POST)
// has to run its result through this before showing or accepting anything.
// A thread with no linked event (every non-Events forum, plus an Events
// forum thread started standalone rather than from event creation) is
// always visible — only an `invited`-visibility event's thread is gated.
export type EventThreadAccess = {
  visibility: EventVisibility;
  hostId: string;
  invitees: { userId: string }[];
  cancelledAt: Date | null;
} | null;

export const EVENT_THREAD_ACCESS_SELECT = {
  select: { visibility: true, hostId: true, invitees: { select: { userId: true } }, cancelledAt: true },
} as const;

function isEventThreadVisible(event: EventThreadAccess, viewerId: string | undefined): boolean {
  if (!event || event.visibility !== EventVisibility.invited) return true;
  if (!viewerId) return false;
  return event.hostId === viewerId || event.invitees.some((invitee) => invitee.userId === viewerId);
}

// Same idea as EventThreadAccess/isEventThreadVisible above, for a
// restricted Knowledge Library item's on-demand discussion thread
// (§4.9) — mirrors canViewKnowledgeItem in library-server.ts (Authorization
// re-checks, Objective 08): public, the contributor, an invitee, or
// Steward/admin. Every read path that can surface a thread (browse list,
// search, direct URL, a member's profile, a reply/view POST) has to run its
// result through this — a thread with no linked item (every non-Library
// forum, plus a Library thread's parent item being public) is always
// visible; only a `restricted`-visibility item's thread is gated, and a
// removed invitee loses access exactly when they lose it on the item's own
// detail page — Steward/admin retain theirs regardless, same blanket
// moderation visibility as every other Library read path.
export type KnowledgeItemThreadAccess = {
  status: KnowledgeStatus;
  visibility: KnowledgeVisibility;
  contributorId: string;
  invitees: { userId: string }[];
} | null;

export const KNOWLEDGE_ITEM_THREAD_ACCESS_SELECT = {
  select: { status: true, visibility: true, contributorId: true, invitees: { select: { userId: true } } },
} as const;

function isKnowledgeItemThreadVisible(
  item: KnowledgeItemThreadAccess,
  viewerId: string | undefined,
  isPrivileged: boolean,
): boolean {
  if (!item) return true;
  if (isPrivileged) return true;
  // The discussion goes down with its item: while the item isn't live
  // (unpublished, or removed by a Steward → rejected) only its contributor
  // (and Stewards/admins, above) can see the thread. It's kept intact, so it
  // comes back with its replies when the item is republished.
  if (item.status !== KnowledgeStatus.published && item.status !== KnowledgeStatus.flagged) {
    return !!viewerId && item.contributorId === viewerId;
  }
  if (item.visibility !== KnowledgeVisibility.restricted) return true;
  if (!viewerId) return false;
  return item.contributorId === viewerId || item.invitees.some((invitee) => invitee.userId === viewerId);
}

// Member-Initiated Restricted Forum Threads (§4.13/§11.16) — a standalone
// thread's own independently-set restriction, same shape as
// KnowledgeItemThreadAccess above (author takes the contributor/host role,
// isPrivileged still bypasses). Always vacuously visible for a thread with
// an eventId/knowledgeItemId, since createForumThread/
// updateForumThreadInvitees never let a thread carry both inherited and
// member-initiated restriction at once — visibility stays `community` on
// every such thread.
export type OwnThreadAccess = {
  visibility: ForumThreadVisibility;
  authorId: string;
  invitees: { userId: string }[];
  removed: boolean;
};

export const OWN_THREAD_ACCESS_SELECT = {
  visibility: true,
  authorId: true,
  invitees: { select: { userId: true } },
  removed: true,
} as const;

/** An Inbox group message's participants (§4.7): its author plus its invitees. */
function isGroupParticipant(thread: Pick<OwnThreadAccess, "authorId" | "invitees">, userId: string): boolean {
  return thread.authorId === userId || thread.invitees.some((invitee) => invitee.userId === userId);
}

function isOwnThreadVisible(thread: OwnThreadAccess, viewerId: string | undefined, isPrivileged: boolean): boolean {
  if (thread.visibility !== ForumThreadVisibility.invited) return true;
  if (isPrivileged) return true;
  if (!viewerId) return false;
  return thread.authorId === viewerId || thread.invitees.some((invitee) => invitee.userId === viewerId);
}

// The member ids a restricted thread's `@`-tags may resolve to — its author
// + invitees for a member-initiated restricted thread, or the host +
// invitees for an invite-only event's discussion thread (whose own
// visibility always stays `community`, see OwnThreadAccess above) — or null
// when anyone can be tagged. A mention notification (or resolved "@Name"
// tag, or autocomplete suggestion) for someone outside this list would leak
// the thread's existence to a member who can never actually open it.
function getThreadMentionAllowedIds(
  thread: { event: EventThreadAccess } & Pick<OwnThreadAccess, "visibility" | "authorId" | "invitees">,
): string[] | null {
  if (thread.visibility === ForumThreadVisibility.invited) {
    return [thread.authorId, ...thread.invitees.map((invitee) => invitee.userId)];
  }
  if (thread.event?.visibility === EventVisibility.invited) {
    return [thread.event.hostId, ...thread.event.invitees.map((invitee) => invitee.userId)];
  }
  return null;
}

// Community-based-categorization initiative, objective 6 — a forum with
// categoryId set (one of the new, seeded-one-per-KnowledgeCategory forums,
// e.g. "Health-tech") is accessible only to members of that category's
// community, or followsAllCommunities, or a moderator/admin — access is
// derived transitively via category.communityId, not stored directly on
// Forum (an earlier revision of this objective stored Forum.communityId
// directly, one row per Community rather than per Category; reverted per
// product decision — see the objective's own revision history). Every
// pre-existing (untouched) forum has categoryId null and is exempt
// entirely — universally accessible, per the existing "generic forums
// apply to all communities" decision. This is a hard, blanket gate: a
// non-member can't reach the forum page at all, not just some threads
// inside it — orthogonal to (and ANDed with, not either/or against) a
// thread's own `invited`-visibility restriction below, which still applies
// independently within an already-accessible forum.
export type ForumCommunityAccess = { category: { communityId: string } | null };

export const FORUM_COMMUNITY_ACCESS_SELECT = { select: { category: { select: { communityId: true } } } } as const;

export function isForumAccessibleToMember(
  forum: ForumCommunityAccess,
  member: MemberCommunityContext | null,
  isPrivileged: boolean,
): boolean {
  const communityId = forum.category?.communityId ?? null;
  if (!communityId) return true;
  if (isPrivileged) return true;
  if (!member) return false;
  if (member.followsAllCommunities) return true;
  return member.communityIds.includes(communityId);
}

export function isThreadVisible(
  thread: { event: EventThreadAccess; knowledgeItem: KnowledgeItemThreadAccess; forum: ForumCommunityAccess } & OwnThreadAccess,
  viewerId: string | undefined,
  isPrivileged: boolean,
  member: MemberCommunityContext | null,
): boolean {
  // deleteForumThread's soft-delete — unconditional, no isPrivileged bypass,
  // same "gone for everyone including moderators" rule as a removed
  // ForumPost's body placeholder (the AdminActionLog entry it writes is the
  // only surviving trail, not continued read access through this path).
  if (thread.removed) return false;
  return (
    isForumAccessibleToMember(thread.forum, member, isPrivileged) &&
    isEventThreadVisible(thread.event, viewerId) &&
    isKnowledgeItemThreadVisible(thread.knowledgeItem, viewerId, isPrivileged) &&
    isOwnThreadVisible(thread, viewerId, isPrivileged)
  );
}

/**
 * Public (signed-out / crawler) readability of a forum thread (SEO
 * objective 789ae42a — thread detail pages open to the web; /forums and
 * /forums/[category] browse pages stay members-only). The anonymous
 * equivalent of isThreadVisible, expressed as a Prisma filter so the detail
 * page, the pasted-image proxy and the sitemap all share one rule:
 * - not removed, in an active forum
 * - never the Clinical Discussions forum (product decision: stays members-only)
 * - community-gated forums (categoryId set) ARE included (follow-up
 *   objective bd5ab015) — public to the web even though a signed-in member
 *   outside that community still can't open them (isForumAccessibleToMember)
 * - never a member-initiated restricted (`invited`) thread
 * - an event thread only when its event isn't invite-only
 * - a Library discussion thread only when its item is itself publicly
 *   readable (published + public — see PUBLIC_KNOWLEDGE_ITEM_WHERE)
 */
export const PUBLIC_FORUM_THREAD_WHERE = {
  removed: false,
  visibility: ForumThreadVisibility.community,
  forum: { active: true, slug: { not: CLINICAL_DISCUSSIONS_SLUG } },
  AND: [
    { OR: [{ eventId: null }, { event: { is: { visibility: EventVisibility.community } } }] },
    {
      OR: [
        { knowledgeItemId: null },
        { knowledgeItem: { is: { status: KnowledgeStatus.published, visibility: KnowledgeVisibility.public } } },
      ],
    },
  ],
} satisfies Prisma.ForumThreadWhereInput;

export async function isForumThreadPubliclyReadable(threadId: string): Promise<boolean> {
  return (await db.forumThread.count({ where: { id: threadId, ...PUBLIC_FORUM_THREAD_WHERE } })) > 0;
}

/**
 * sitemap.xml's forum entries — every publicly readable thread that's also
 * worth indexing (isIndexableForumThread: an auto-created event/Library
 * discussion thread waits for its first visible reply), most recently
 * active first.
 */
export async function getPublicForumThreadSitemapEntries(): Promise<
  { id: string; forumSlug: string; lastModified: Date }[]
> {
  const threads = await db.forumThread.findMany({
    where: PUBLIC_FORUM_THREAD_WHERE,
    select: {
      id: true,
      lastActivityAt: true,
      eventId: true,
      knowledgeItemId: true,
      externalArticleId: true,
      forum: { select: { slug: true } },
      _count: { select: { posts: { where: { removed: false } } } },
    },
    orderBy: { lastActivityAt: "desc" },
  });
  return threads
    .filter((thread) => isIndexableForumThread({ ...thread, visiblePostCount: thread._count.posts }))
    .map((thread) => ({ id: thread.id, forumSlug: thread.forum.slug, lastModified: thread.lastActivityAt }));
}

const THREAD_LIST_SELECT = {
  id: true,
  title: true,
  pinned: true,
  createdAt: true,
  author: { select: { name: true } },
  posts: { select: { createdAt: true }, orderBy: { createdAt: "desc" } as const, take: 1 },
  _count: { select: { posts: true, views: true } },
  event: EVENT_THREAD_ACCESS_SELECT,
  knowledgeItem: KNOWLEDGE_ITEM_THREAD_ACCESS_SELECT,
  forum: FORUM_COMMUNITY_ACCESS_SELECT,
  categories: { select: { category: { select: { id: true, name: true, slug: true } } } },
  ...OWN_THREAD_ACCESS_SELECT,
} as const;

function toThreadListItem(thread: {
  id: string;
  title: string;
  pinned: boolean;
  createdAt: Date;
  authorId: string;
  author: { name: string | null };
  posts: { createdAt: Date }[];
  _count: { posts: number; views: number };
  visibility: ForumThreadVisibility;
  categories: { category: { id: string; name: string; slug: string } }[];
}): ForumThreadListItem {
  return {
    id: thread.id,
    title: thread.title,
    pinned: thread.pinned,
    authorId: thread.authorId,
    authorName: thread.author.name,
    createdAt: thread.createdAt.toISOString(),
    replyCount: thread._count.posts - 1,
    viewCount: thread._count.views,
    lastActivityAt: (thread.posts[0]?.createdAt ?? thread.createdAt).toISOString(),
    visibility: thread.visibility,
    categories: thread.categories.map((c) => c.category),
  };
}

/**
 * /forums/[category] (§4.13) — a forum's thread list. `q` absent: plain
 * Postgres query, pinned first then newest first (browse view). `q`
 * present: Meilisearch-backed query scoped to this forum (§7.2/§9), same
 * "real query goes to Meilisearch, browse stays on Postgres" split as
 * getPublishedKnowledgeItems — completes PRD §10's section-scoped search
 * across all three Phase 5 content domains. `userId` is optional so a
 * signed-out visitor can't reach this (page-level redirect handles that)
 * but the function itself doesn't require it. `isPrivileged` (Steward/admin)
 * mirrors the blanket bypass every other Library read path gives them —
 * defaults false for a signed-out visitor.
 */
export async function getForumBySlug(
  slug: string,
  userId?: string,
  isPrivileged = false,
): Promise<{ forum: ForumCategory; threads: ForumThreadListItem[]; isFollowing: boolean } | null> {
  const forum = await db.forum.findUnique({
    where: { slug },
    select: {
      id: true,
      name: true,
      slug: true,
      description: true,
      active: true,
      category: { select: { communityId: true } },
    },
  });
  if (!forum || !forum.active) return null;

  // Community-based-categorization initiative, objective 6 — a hard,
  // blanket gate: a non-member of this forum's community can't reach the
  // forum page at all (404 upstream), not just have its threads filtered
  // out one by one below.
  const member = await getMemberCommunityContext(userId ?? null);
  if (!isForumAccessibleToMember(forum, member, isPrivileged)) return null;

  const isFollowing = userId
    ? (await db.forumFollow.findUnique({ where: { forumId_userId: { forumId: forum.id, userId } } })) != null
    : false;

  // Browse view sorts pinned first, then by each thread's latest post
  // (falling back to its own createdAt, same as toThreadListItem) — a
  // thread that just got a new reply surfaces above one that's been
  // dormant since creation, standard forum convention. The /forums/
  // [category] page can re-sort this client-side (newest/most-active)
  // via its sort buttons; this is just the default.
  const threads = await db.forumThread.findMany({
    where: { forumId: forum.id },
    select: THREAD_LIST_SELECT,
  });
  const items = threads
    .filter((thread) => isThreadVisible(thread, userId, isPrivileged, member))
    .map(toThreadListItem)
    .sort((a, b) => {
      if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
      return b.lastActivityAt.localeCompare(a.lastActivityAt);
    });

  // items.length, not a raw db.forumThread.count/forum._count.threads — a
  // Member-Initiated Restricted thread (§4.13/§11.16) this viewer isn't
  // invited to must not inflate this past what the list below actually
  // shows them (same bug/fix as getForumCategories' tile count above).
  const forumCategory: ForumCategory = {
    id: forum.id,
    name: forum.name,
    slug: forum.slug,
    description: forum.description,
    threadCount: items.length,
    communityId: forum.category?.communityId ?? null,
  };

  return { forum: forumCategory, threads: items, isFollowing };
}

/**
 * Old /forums/need-help/<id> links (notifications, emails, shared links) from
 * before the Need help forum was retired: where the thread lives now, or
 * null. Only for a live, public help request in a forum open to every member
 * (where those threads moved), so a guessed id can't reveal that a private
 * or community-only thread exists.
 */
export async function getRetiredHelpThread(forumSlug: string, threadId: string): Promise<{ id: string; forumSlug: string } | null> {
  if (forumSlug !== RETIRED_NEED_HELP_FORUM_SLUG) return null;
  const thread = await db.forumThread.findFirst({
    where: {
      id: threadId,
      isHelpRequest: true,
      removed: false,
      isGroupMessage: false,
      visibility: ForumThreadVisibility.community,
      forum: { active: true, category: { is: null } },
    },
    select: { id: true, forum: { select: { slug: true } } },
  });
  return thread ? { id: thread.id, forumSlug: thread.forum.slug } : null;
}

/**
 * /forums/[category]/[threadId] (§4.13) — fetched flat (cheap at this
 * volume) and assembled into a reply tree by `parentPostId`, same pattern
 * as getPostComments. Returns null if the thread doesn't exist, doesn't
 * belong to the forum the URL claims (so /forums/general/[id-from-another-
 * forum] 404s rather than silently rendering under the wrong category), or
 * belongs to a restricted event `viewerId` isn't the host or an invitee of,
 * or a restricted Library item `viewerId` isn't the contributor, an
 * invitee, or Steward/admin of — same 404-not-403 privacy shape, so a
 * guessed URL can't even confirm the thread exists.
 */
export async function getForumThreadDetail(
  forumSlug: string,
  threadId: string,
  viewerId: string | undefined,
  isPrivileged = false,
): Promise<ForumThreadDetail | null> {
  const thread = await db.forumThread.findUnique({
    where: { id: threadId },
    select: {
      id: true,
      title: true,
      pinned: true,
      authorId: true,
      createdAt: true,
      author: { select: { name: true } },
      forum: {
        select: {
          id: true,
          name: true,
          slug: true,
          category: { select: { communityId: true, community: { select: { name: true } } } },
        },
      },
      event: EVENT_THREAD_ACCESS_SELECT,
      knowledgeItem: KNOWLEDGE_ITEM_THREAD_ACCESS_SELECT,
      eventId: true,
      knowledgeItemId: true,
      externalArticleId: true,
      visibility: true,
      isHelpRequest: true,
      removed: true,
      isGroupMessage: true,
      categories: { select: { category: { select: { id: true, name: true, slug: true } } } },
      skills: { select: { skill: { select: { id: true, name: true } } }, orderBy: { skill: { name: "asc" } } },
      // Set only for a Weekly Reflection thread — drives the hero banner.
      reflectionPost: { select: { imageFile: true, quoteText: true, quoteAttribution: true } },
      invitees: {
        select: { userId: true, user: { select: { name: true, profile: { select: { avatarUrl: true } } } } },
        orderBy: { createdAt: "asc" },
      },
      posts: {
        select: {
          id: true,
          body: true,
          authorId: true,
          author: { select: { name: true } },
          parentPostId: true,
          createdAt: true,
          editedAt: true,
          flagged: true,
          removed: true,
          selfDeleted: true,
        },
        orderBy: { createdAt: "asc" },
      },
      _count: { select: { posts: true, views: true } },
    },
  });
  if (!thread || thread.forum.slug !== forumSlug) return null;
  // An Inbox group message (§4.7) is never rendered as a forum thread — the
  // thread page redirects a participant to /inbox before calling this.
  if (thread.isGroupMessage) return null;
  // A member who passes isThreadVisible participates normally. Anyone else
  // — a signed-out reader, or a member outside a community-gated forum's
  // community (objective 412202d3) — may still read a thread that passes the
  // shared public filter, read-only. That filter covers every restriction
  // isThreadVisible applies beyond the community gate (removed, invited,
  // invite-only event, restricted Library item) plus its own (Clinical
  // Discussions, inactive forums, unpublished items).
  const member = viewerId ? await getMemberCommunityContext(viewerId) : null;
  const canParticipate = !!viewerId && isThreadVisible(thread, viewerId, isPrivileged, member);
  if (!canParticipate && !(await isForumThreadPubliclyReadable(thread.id))) return null;

  const authorProfiles = await getDirectoryMembersByIds(Array.from(new Set(thread.posts.map((post) => post.authorId))));

  const nodes = new Map<string, ForumPostNode>(
    thread.posts.map((post) => [
      post.id,
      {
        id: post.id,
        // A removed post keeps its row (and its replies' threading) but
        // never shows its real body again — same "takedown, not deletion"
        // rule as Post.publishedAt=null for a removed blog post. selfDeleted
        // (deleteForumPost's own-author branch) picks the accurate wording
        // rather than always blaming a moderator.
        body: post.removed ? (post.selfDeleted ? "[Deleted by its author]" : "[Removed by a moderator]") : post.body,
        authorId: post.authorId,
        authorName: post.author.name,
        authorProfile: authorProfiles.get(post.authorId) ?? null,
        createdAt: post.createdAt.toISOString(),
        editedAt: post.editedAt?.toISOString() ?? null,
        flagged: post.flagged,
        removed: post.removed,
        replies: [],
      },
    ]),
  );

  const roots: ForumPostNode[] = [];
  for (const post of thread.posts) {
    const node = nodes.get(post.id)!;
    const parent = post.parentPostId ? nodes.get(post.parentPostId) : undefined;
    if (parent) parent.replies.push(node);
    else roots.push(node);
  }

  const invitees: ForumThreadRosterMember[] = thread.invitees.map((invitee) => ({
    userId: invitee.userId,
    name: invitee.user.name,
    avatarUrl: getProfileAvatarUrl(invitee.user.profile?.avatarUrl ?? null),
  }));

  return {
    id: thread.id,
    title: thread.title,
    pinned: thread.pinned,
    authorId: thread.authorId,
    authorName: thread.author.name,
    createdAt: thread.createdAt.toISOString(),
    replyCount: thread._count.posts - 1,
    viewCount: thread._count.views,
    forum: { id: thread.forum.id, name: thread.forum.name, slug: thread.forum.slug },
    posts: roots,
    visibility: thread.visibility,
    isHelpRequest: thread.isHelpRequest,
    invitees,
    isEditable: !thread.eventId && !thread.knowledgeItemId && !thread.externalArticleId,
    mentionAllowedIds: getThreadMentionAllowedIds(thread),
    categories: thread.categories.map((c) => c.category),
    skills: thread.skills.map((s) => s.skill),
    reflection: thread.reflectionPost?.quoteText
      ? {
          imageUrl: thread.reflectionPost.imageFile ? reflectionImageUrl(thread.reflectionPost.imageFile) : null,
          quote: thread.reflectionPost.quoteText,
          attribution: thread.reflectionPost.quoteAttribution ?? "",
        }
      : null,
    canParticipate,
    communityName: thread.forum.category?.community.name ?? null,
    isIndexable: isIndexableForumThread({
      eventId: thread.eventId,
      knowledgeItemId: thread.knowledgeItemId,
      externalArticleId: thread.externalArticleId,
      visiblePostCount: thread.posts.filter((post) => !post.removed).length,
    }),
  };
}

/**
 * DELETE /api/forums/threads/:threadId — the thread's author, a moderator/
 * admin, or (new) an event-linked thread's event host, removing it.
 * Mirrors deleteForumPost's direct self-serve shape rather than ForumPost's
 * separate flag/resolve moderation queue (no review step needed here since
 * only an already-authorized actor can reach this at all). Rejected for a
 * thread carrying a knowledgeItemId — a Knowledge Library item's thread is
 * hard-deleted as one step of deleteKnowledgeItem's own cascade, never
 * through this route.
 *
 * A standalone thread (no eventId) is soft-deleted (`removed: true`) — the
 * row and its posts are kept (so other members' replies aren't destroyed),
 * but isThreadVisible then hides it from every read path for every viewer,
 * moderators included.
 *
 * An event-linked thread is instead hard-deleted: `ForumThread.eventId` is
 * `@unique`, so a soft-deleted row would permanently occupy that event's one
 * discussion slot and block ever starting a fresh one via "Start a
 * Discussion" — unlike the standalone case, there's no reason to keep a
 * dead husk around once the host chooses to remove it. ForumPost/ThreadView/
 * ForumThreadInvitee/ForumThreadCategory all cascade off ForumThread, so
 * this also permanently destroys every reply, including ones from other
 * members — the caller's confirmation UI must say so explicitly, since this
 * is more destructive than the standalone soft-delete.
 *
 * The AdminActionLog entry recorded in the same transaction is the only
 * surviving trail either way (entityId is a plain, non-FK string column, so
 * it still resolves after a hard delete).
 */
export async function deleteForumThread(
  threadId: string,
  actingUserId: string,
  isPrivileged: boolean,
): Promise<{ id: string }> {
  const thread = await db.forumThread.findUnique({
    where: { id: threadId },
    select: {
      id: true,
      title: true,
      authorId: true,
      eventId: true,
      knowledgeItemId: true,
      externalArticleId: true,
      removed: true,
      event: { select: { hostId: true } },
    },
  });
  if (!thread) throw new ForumError(404, "Thread not found.");
  // A curated article's thread is hidden/shown with its article's approval
  // (curated-articles-server.ts), never deleted on its own.
  if (thread.knowledgeItemId || thread.externalArticleId) {
    throw new ForumError(400, "This thread is managed automatically and can't be deleted here.");
  }
  if (thread.removed) throw new ForumError(400, "This thread has already been removed.");

  const isEventThread = thread.eventId !== null;
  // An event thread's "author" is just whichever member clicked "Start a
  // Discussion" — not a meaningful ownership claim, and deleting it destroys
  // everyone's replies — so only the event's host (or a moderator/admin) may.
  const isAuthor = !isEventThread && actingUserId === thread.authorId;
  const isEventHost = isEventThread && thread.event?.hostId === actingUserId;
  if (!isPrivileged && !isAuthor && !isEventHost) {
    throw new ForumError(
      403,
      isEventThread
        ? "Only the event's organizer or a moderator/admin can delete this discussion."
        : "Only the thread's author or a moderator/admin can delete it.",
    );
  }

  const isSelfDelete = isAuthor;

  await db.$transaction(async (tx) => {
    if (isEventThread) {
      await tx.forumThread.delete({ where: { id: threadId } });
    } else {
      await tx.forumThread.update({ where: { id: threadId }, data: { removed: true } });
    }
    await recordAdminAction(
      {
        actorId: actingUserId,
        action: isSelfDelete ? "content.thread_self_deleted" : "content.thread_deleted",
        entityType: "ForumThread",
        entityId: threadId,
        metadata: { title: thread.title, authorId: thread.authorId, eventId: thread.eventId },
      },
      tx,
    );
  });

  return { id: threadId };
}

/**
 * /members/[memberId]'s Forums section (§4.5) — the distinct threads this
 * member has posted or replied in, newest activity first. Posts are fetched
 * newest-first and deduped by threadId in JS rather than a SQL DISTINCT ON,
 * so each thread's row naturally keeps that member's most recent post time
 * in it (the first occurrence per threadId in createdAt-desc order). `viewerId`
 * (the profile visitor, distinct from `userId` the profile belongs to) hides
 * any thread tied to a restricted event or Library item neither of them can
 * see (`isPrivileged` reflects the viewer's own Steward/admin status) — a
 * profile page is otherwise a side channel for the same leak
 * getForumThreadDetail blocks directly.
 *
 * Also drops a thread whose linked event is cancelled — same "dead event
 * shouldn't clutter the profile" rationale as getEventsHostedByMember's
 * includeCancelled gate on the Events tab. Deliberately not folded into
 * isEventThreadVisible/isThreadVisible (which stay unchanged for the thread's
 * own direct link/view-count path) — someone who already has the thread's
 * URL, e.g. from a cancellation notification, should still be able to open
 * it; only its surfacing on this profile listing is suppressed.
 *
 * `canDelete` mirrors deleteForumThread's own authorization (viewer is the
 * thread's author, or — for an event-linked thread — the event's host;
 * never true for a Library-linked thread) so /my-posts (the only caller
 * that renders a delete action) can decide whether to show one, without
 * re-deriving that logic client-side. Computed against `viewerId`, not
 * `userId` — on /my-posts these are the same signed-in caller, but this
 * keeps the flag correct (always false) on /members/[memberId], where a
 * third party is merely viewing someone else's thread history.
 */
export async function getMemberForumThreads(
  userId: string,
  viewerId: string,
  isPrivileged = false,
): Promise<MemberForumThread[]> {
  const posts = await db.forumPost.findMany({
    select: {
      threadId: true,
      createdAt: true,
      thread: {
        select: {
          title: true,
          forum: { select: { slug: true, name: true, category: { select: { communityId: true } } } },
          event: EVENT_THREAD_ACCESS_SELECT,
          knowledgeItem: KNOWLEDGE_ITEM_THREAD_ACCESS_SELECT,
          ...OWN_THREAD_ACCESS_SELECT,
        },
      },
    },
    // Inbox group messages (§4.7) never show on a profile or /my-posts.
    where: { authorId: userId, thread: { isGroupMessage: false } },
    orderBy: { createdAt: "desc" },
  });

  const member = await getMemberCommunityContext(viewerId);
  const seenThreadIds = new Set<string>();
  const threads: MemberForumThread[] = [];
  for (const post of posts) {
    if (seenThreadIds.has(post.threadId)) continue;
    seenThreadIds.add(post.threadId);
    if (!isThreadVisible(post.thread, viewerId, isPrivileged, member)) continue;
    if (post.thread.event?.cancelledAt) continue;
    const isViewerAuthor = post.thread.event === null && post.thread.authorId === viewerId;
    const isViewerEventHost = post.thread.event?.hostId === viewerId;
    const isLibraryLinked = post.thread.knowledgeItem !== null;
    threads.push({
      id: post.threadId,
      title: post.thread.title,
      forumSlug: post.thread.forum.slug,
      forumName: post.thread.forum.name,
      lastPostAt: post.createdAt.toISOString(),
      startedByMember: post.thread.authorId === userId,
      visibility: post.thread.visibility,
      canDelete: !isLibraryLinked && (isViewerAuthor || isViewerEventHost),
      isEventThread: post.thread.event !== null,
    });
  }
  return threads;
}

export async function getThreadViewCount(threadId: string): Promise<number> {
  return db.threadView.count({ where: { threadId } });
}

/**
 * Records a unique visit to a thread for the eye-icon count, called from
 * POST /api/forums/threads/:threadId/view on every page load. Unlike
 * recordPostView, `userId` is always a real signed-in member (both thread
 * pages redirect a signed-out visitor to /sign-in before this can ever
 * fire), so this dedupes on the `[threadId, userId]` unique constraint
 * directly rather than going through an opaque viewer key. Also enforces
 * the same restricted-event/restricted-Library-item visibility as
 * getForumThreadDetail — a direct POST with a guessed threadId shouldn't be
 * able to confirm a restricted thread exists (or inflate its view count)
 * any more than loading the page itself could.
 */
export async function recordThreadView(threadId: string, userId: string, isPrivileged = false): Promise<number> {
  const thread = await db.forumThread.findUnique({
    where: { id: threadId },
    select: {
      id: true,
      event: EVENT_THREAD_ACCESS_SELECT,
      knowledgeItem: KNOWLEDGE_ITEM_THREAD_ACCESS_SELECT,
      forum: FORUM_COMMUNITY_ACCESS_SELECT,
      ...OWN_THREAD_ACCESS_SELECT,
    },
  });
  const member = await getMemberCommunityContext(userId);
  if (!thread || !isThreadVisible(thread, userId, isPrivileged, member)) throw new ForumError(404, "Thread not found.");

  await db.threadView.createMany({ data: { threadId, userId }, skipDuplicates: true });
  return getThreadViewCount(threadId);
}

/**
 * Bell-notifies invitees that a restricted standalone thread is now
 * reachable to them (Member-Initiated Restricted Forum Threads, §4.13/
 * §11.16) — reused by createForumThread (initial invite list) and
 * updateForumThreadInvitees (a newly-added invitee), same "shared helper,
 * two call sites" precedent as notifyInvitedLibraryUsers in
 * lib/library-server.ts. Unlike the Library/Event equivalents, a forum
 * thread has no draft/pending-review state to gate on — it's visible the
 * instant it's created, so there's no "itemIsVisible" branch to check.
 * Takes a transaction client so callers can post it alongside other writes
 * in the same transaction. No paired email — forums have no existing
 * lifecycle-email precedent to extend.
 */
async function notifyThreadInvitees(
  tx: Prisma.TransactionClient,
  params: { threadId: string; forumSlug: string; title: string; authorName: string; userIds: string[] },
): Promise<void> {
  if (params.userIds.length === 0) return;
  const link = `/forums/${params.forumSlug}/${params.threadId}`;
  const message = `${params.authorName} invited you to a private thread: "${params.title}"`;
  await tx.notification.createMany({
    data: params.userIds.map((userId) => ({
      recipientId: userId,
      type: NotificationType.forum_thread_invited,
      message,
      link,
    })),
  });
}

/**
 * A help request (§4.13/§4.19) reaches helpers through its category — so at
 * least one is required — and is meant to reach as many of them as possible,
 * so it's never invite-only.
 */
function assertHelpRequestRules(input: { categoryIds: string[]; visibility: ForumThreadVisibility }): void {
  if (input.categoryIds.length === 0) {
    throw new ForumError(400, "Choose at least one field (tag) so members who know it can find your request.");
  }
  if (input.visibility === ForumThreadVisibility.invited) {
    throw new ForumError(400, "Help requests are visible to every member. To ask specific members, send them a message.");
  }
}

/**
 * "New Thread" (§4.13) — creates the ForumThread and its opening ForumPost
 * together. The de-identification gate is enforced here rather than in the
 * zod schema, since the schema alone doesn't know which forum a thread is
 * going into — same "type/category decides the gate" shape as
 * createKnowledgeItem's case_study check.
 *
 * Member-Initiated Restricted Forum Threads (§4.13/§11.16): when
 * `visibility` is `invited`, `invitedUserIds` is re-resolved against
 * directory eligibility (ids that aren't eligible, or the author's own id,
 * are silently dropped rather than erroring, same rationale as
 * createEvent/createKnowledgeItem) and must leave at least one real
 * invitee — the zod schema already requires a non-empty list, but a list
 * that resolves to zero eligible members after re-checking still needs to
 * fail here. Every invitee is notified (forum_thread_invited), mirroring
 * event_invited/library_item_shared. `eventId`/`knowledgeItemId` are never
 * set here — only events-server.ts/library-server.ts's own thread-creation
 * paths set those, and neither ever passes a `visibility` — so inherited
 * and member-initiated restriction can never coexist on the same thread.
 */
export async function createForumThread(
  forumId: string,
  authorId: string,
  input: {
    title: string;
    body: string;
    deidentificationConfirmed: boolean;
    visibility: ForumThreadVisibility;
    invitedUserIds: string[];
    /** Optional, multi-select "Topics" (community-based-categorization initiative, objective 6) — no minimum. */
    categoryIds: string[];
    /** "I'm asking for help" (§4.19). */
    isHelpRequest?: boolean;
    /** Skills a help request asks for; ignored unless isHelpRequest. */
    skillIds?: string[];
  },
  isPrivileged = false,
): Promise<{ id: string }> {
  const forum = await db.forum.findUnique({
    where: { id: forumId },
    select: { id: true, slug: true, active: true, category: { select: { communityId: true } } },
  });
  if (!forum || !forum.active) throw new ForumError(404, "Forum not found.");
  // From the Web only ever holds curated articles' own discussion threads.
  if (forum.slug === FROM_THE_WEB_FORUM_SLUG) throw new ForumError(404, "Forum not found.");
  // Community-based-categorization initiative, objective 6 — same
  // "Forum not found" 404 (not 403) as the check above, preserving the
  // privacy convention every other restricted-content check in this
  // codebase already uses: a non-member posting into a guessed forumId
  // can't even confirm the forum exists. isPrivileged (moderator/admin)
  // bypasses, same convention as every other domain's create/read gate.
  const member = await getMemberCommunityContext(authorId);
  if (!isForumAccessibleToMember(forum, member, isPrivileged)) throw new ForumError(404, "Forum not found.");

  const isClinicalDiscussions = forum.slug === CLINICAL_DISCUSSIONS_SLUG;
  if (isClinicalDiscussions && !input.deidentificationConfirmed) {
    throw new ForumError(400, "You must confirm all patient information has been de-identified.");
  }

  // Help requests (§4.13/§4.19): any thread whose author ticked "I'm asking
  // for help" — see assertHelpRequestRules.
  const isHelpRequest = input.isHelpRequest === true;
  if (isHelpRequest) assertHelpRequestRules(input);
  // Only a help request asks for skills.
  const skillIds = isHelpRequest ? await validSkillIds(input.skillIds ?? []) : [];

  if (countPastedImageReferences(input.body, PastedImageOwnerType.forum_post) > MAX_PASTED_IMAGES_PER_BODY) {
    throw new ForumError(400, `A post can reference at most ${MAX_PASTED_IMAGES_PER_BODY} pasted images.`);
  }
  if (countSharedRecordingTargets(input.body) > 1) {
    throw new ForumError(400, "A post can reference at most one shared video.");
  }

  const isRestricted = input.visibility === ForumThreadVisibility.invited;
  const invitees =
    isRestricted && input.invitedUserIds.length > 0
      ? await db.user.findMany({
          where: {
            id: { in: input.invitedUserIds, notIn: [authorId] },
            tier: { in: DIRECTORY_TIERS },
            profile: { listInDirectory: true },
          },
          select: { id: true },
        })
      : [];
  if (isRestricted && invitees.length === 0) {
    throw new ForumError(400, "Select at least one member to invite.");
  }

  const author = isRestricted ? await db.user.findUnique({ where: { id: authorId }, select: { name: true } }) : null;

  const thread = await db.$transaction(async (tx) => {
    const created = await tx.forumThread.create({
      data: {
        forumId,
        authorId,
        title: input.title,
        visibility: isRestricted ? ForumThreadVisibility.invited : ForumThreadVisibility.community,
        isHelpRequest,
        posts: {
          create: {
            authorId,
            body: input.body,
            deidentificationConfirmed: isClinicalDiscussions && input.deidentificationConfirmed,
          },
        },
        ...(invitees.length > 0 ? { invitees: { create: invitees.map((user) => ({ userId: user.id })) } } : {}),
        categories: { create: input.categoryIds.map((categoryId) => ({ categoryId })) },
        ...(skillIds.length > 0 ? { skills: { create: skillIds.map((skillId) => ({ skillId })) } } : {}),
      },
      select: { id: true, title: true, posts: { select: { id: true } } },
    });

    if (invitees.length > 0) {
      await notifyThreadInvitees(tx, {
        threadId: created.id,
        forumSlug: forum.slug,
        title: created.title,
        authorName: author?.name ?? "A member",
        userIds: invitees.map((user) => user.id),
      });
    }

    return created;
  });

  await linkPastedImages({
    ownerType: PastedImageOwnerType.forum_post,
    ownerId: thread.posts[0].id,
    uploaderId: authorId,
    body: input.body,
  });
  await linkSharedRecording({
    ownerType: RecordingOwnerType.forum_post,
    ownerId: thread.posts[0].id,
    uploaderId: authorId,
    body: input.body,
  });

  const forumCommunityId = forum.category?.communityId;
  await ensureCommunityMembership(
    [authorId, ...invitees.map((user) => user.id)],
    forumCommunityId ? [forumCommunityId] : [],
  );

  return { id: thread.id };
}

/**
 * PATCH /api/forums/threads/:threadId — the author or a moderator/admin
 * editing a standalone thread's title, audience, destination forum and/or
 * Topics. Only ever valid for
 * a standalone, member-initiated thread — a thread carrying an
 * eventId/knowledgeItemId has its title fully owned by
 * events-server.ts/library-server.ts (renamed via their own updateMany
 * calls, visibility always `community`, see the ForumThreadVisibility doc
 * comment) and is rejected here with a 400, same rationale as
 * createForumThread never accepting a visibility for those threads.
 *
 * Visibility transitions:
 *   community -> community : no-op on invitees.
 *   invited   -> invited   : `invitedUserIds` is IGNORED — an already-
 *                             restricted thread's roster is only ever
 *                             changed via the existing
 *                             updateForumThreadInvitees/PATCH .../invitees,
 *                             never overwritten here.
 *   community -> invited   : re-resolves invitedUserIds against directory
 *                             eligibility (same rules as createForumThread's
 *                             own resolution block), requires >=1 real
 *                             invitee, creates the ForumThreadInvitee rows
 *                             and notifies them, all inside the same
 *                             transaction as the visibility flip — so there
 *                             is never a persisted state where the thread is
 *                             `invited` with zero invitees.
 *   invited   -> community : rejected (400) — no path back to `community`
 *                             in v1, same rule as the ForumThreadInvitee
 *                             model doc comment and
 *                             updateForumThreadInvitees's own doc comment
 *                             already state.
 *
 * Moving forums ("Post to"/"Category"): the destination goes through the
 * same active + community-access gate as createForumThread (as the acting
 * user, so a moderator can move anywhere), and a move into Clinical
 * Discussions needs the same de-identification confirmation, recorded on
 * the opening post. Topics are replaced wholesale, same as create.
 */
export async function updateForumThread(
  threadId: string,
  actingUserId: string,
  isPrivileged: boolean,
  input: {
    title: string;
    visibility: ForumThreadVisibility;
    invitedUserIds: string[];
    forumId: string;
    categoryIds: string[];
    deidentificationConfirmed: boolean;
    /** Omitted = keep the thread's current flag. */
    isHelpRequest?: boolean;
    /** Omitted = keep the thread's skills; always cleared when it isn't a help request. */
    skillIds?: string[];
  },
): Promise<{ id: string }> {
  const thread = await db.forumThread.findUnique({
    where: { id: threadId },
    select: {
      id: true,
      title: true,
      authorId: true,
      visibility: true,
      eventId: true,
      knowledgeItemId: true,
      externalArticleId: true,
      removed: true,
      isGroupMessage: true,
      isHelpRequest: true,
      forumId: true,
      forum: { select: { slug: true, category: { select: { communityId: true } } } },
      invitees: { select: { userId: true } },
      posts: { select: { id: true }, orderBy: { createdAt: "asc" }, take: 1 },
    },
  });
  if (!thread) throw new ForumError(404, "Thread not found.");
  // A group message (§4.7) is managed from the Inbox — it can never be
  // retitled into, moved out to, or opened up as a forum thread.
  if (thread.isGroupMessage) throw new ForumError(404, "Thread not found.");
  if (thread.eventId || thread.knowledgeItemId || thread.externalArticleId) {
    throw new ForumError(400, "This thread's title and audience are managed automatically and can't be edited here.");
  }
  if (thread.removed) throw new ForumError(400, "This thread has been removed and can't be edited.");
  if (!isPrivileged && actingUserId !== thread.authorId) {
    throw new ForumError(403, "Only the thread's author or a moderator/admin can edit it.");
  }
  if (thread.visibility === ForumThreadVisibility.invited && input.visibility === ForumThreadVisibility.community) {
    throw new ForumError(400, "A restricted thread can't be switched back to Everyone.");
  }

  const isMoving = input.forumId !== thread.forumId;
  let forum = thread.forum;
  if (isMoving) {
    const target = await db.forum.findUnique({
      where: { id: input.forumId },
      select: { slug: true, active: true, category: { select: { communityId: true } } },
    });
    // Same "Forum not found" 404 for an inaccessible forum as
    // createForumThread; the Events/Library forums only ever hold their
    // own linked threads.
    const member = await getMemberCommunityContext(actingUserId);
    if (
      !target ||
      !target.active ||
      target.slug === EVENTS_FORUM_SLUG ||
      target.slug === LIBRARY_FORUM_SLUG ||
      target.slug === FROM_THE_WEB_FORUM_SLUG ||
      !isForumAccessibleToMember(target, member, isPrivileged)
    ) {
      throw new ForumError(404, "Forum not found.");
    }
    if (target.slug === CLINICAL_DISCUSSIONS_SLUG && !input.deidentificationConfirmed) {
      throw new ForumError(400, "You must confirm all patient information has been de-identified.");
    }
    forum = target;
  }

  const isHelpRequest = input.isHelpRequest ?? thread.isHelpRequest;
  if (isHelpRequest) assertHelpRequestRules(input);
  // null = leave the skills as they are. A thread that isn't a help request
  // keeps none.
  const skillIds = !isHelpRequest ? [] : input.skillIds === undefined ? null : await validSkillIds(input.skillIds);

  const isNewlyRestricted =
    thread.visibility === ForumThreadVisibility.community && input.visibility === ForumThreadVisibility.invited;

  let invitees: { id: string }[] = [];
  let authorName = "A member";
  if (isNewlyRestricted) {
    invitees =
      input.invitedUserIds.length > 0
        ? await db.user.findMany({
            where: {
              id: { in: input.invitedUserIds, notIn: [thread.authorId] },
              tier: { in: DIRECTORY_TIERS },
              profile: { listInDirectory: true },
            },
            select: { id: true },
          })
        : [];
    if (invitees.length === 0) throw new ForumError(400, "Select at least one member to invite.");
    const author = await db.user.findUnique({ where: { id: thread.authorId }, select: { name: true } });
    authorName = author?.name ?? "A member";
  }

  await db.$transaction(async (tx) => {
    await tx.forumThread.update({
      where: { id: threadId },
      data: {
        title: input.title,
        isHelpRequest,
        ...(isMoving ? { forumId: input.forumId } : {}),
        categories: { deleteMany: {}, create: input.categoryIds.map((categoryId) => ({ categoryId })) },
        ...(skillIds !== null ? { skills: { deleteMany: {}, create: skillIds.map((skillId) => ({ skillId })) } } : {}),
        ...(isNewlyRestricted
          ? { visibility: ForumThreadVisibility.invited, invitees: { create: invitees.map((u) => ({ userId: u.id })) } }
          : {}),
      },
    });

    if (isMoving && forum.slug === CLINICAL_DISCUSSIONS_SLUG && thread.posts[0]) {
      await tx.forumPost.update({ where: { id: thread.posts[0].id }, data: { deidentificationConfirmed: true } });
    }

    if (isNewlyRestricted) {
      await notifyThreadInvitees(tx, {
        threadId,
        forumSlug: forum.slug,
        title: input.title,
        authorName,
        userIds: invitees.map((u) => u.id),
      });
    }
  });

  // Same auto-join as createForumThread: a newly invited member, or (on a
  // move into a community's forum) the author and every existing invitee,
  // becomes a member of the forum's community.
  const forumCommunityId = forum.category?.communityId;
  if (forumCommunityId && (isNewlyRestricted || isMoving)) {
    await ensureCommunityMembership(
      isMoving
        ? [thread.authorId, ...thread.invitees.map((i) => i.userId), ...invitees.map((u) => u.id)]
        : invitees.map((u) => u.id),
      [forumCommunityId],
    );
  }

  return { id: threadId };
}

/**
 * Posts a reply on a thread and notifies its other participants
 * (`forum_reply_mention`) — every distinct author on the thread plus the
 * thread's own author, plus (for a restricted event's thread) every invitee
 * regardless of whether they've posted yet, so the invited list finds out
 * about updates without having to already be a participant — minus the
 * replier and minus anyone following the forum (followers wait for the
 * future digest instead, §4.10 Phase 6). Same de-identification gate as
 * createForumThread, keyed off the parent thread's forum. Also 404s (rather
 * than 403s) a reply to a restricted event's thread from a non-host,
 * non-invitee, or to a restricted Library item's thread from a non-
 * contributor, non-invitee, non-Steward/admin — same privacy shape as
 * getForumThreadDetail.
 *
 * Also matches `@Full Name` tags (§4.13) against Directory-eligible members
 * and sends each a distinct `mention` notification instead — a tagged
 * participant gets only the mention notification, not both.
 */
export async function createForumPost(
  threadId: string,
  authorId: string,
  input: { body: string; parentId: string | null; deidentificationConfirmed: boolean },
  isPrivileged = false,
): Promise<{ id: string; createdAt: string }> {
  const thread = await db.forumThread.findUnique({
    where: { id: threadId },
    select: {
      id: true,
      title: true,
      forumId: true,
      eventId: true,
      knowledgeItemId: true,
      externalArticleId: true,
      isGroupMessage: true,
      forum: { select: { slug: true, category: { select: { communityId: true } } } },
      event: EVENT_THREAD_ACCESS_SELECT,
      knowledgeItem: KNOWLEDGE_ITEM_THREAD_ACCESS_SELECT,
      ...OWN_THREAD_ACCESS_SELECT,
    },
  });
  if (!thread) throw new ForumError(404, "Thread not found.");
  // A group message (§4.7) accepts posts from its participants only — a
  // moderator/admin's isPrivileged bypass doesn't let them post into a
  // private conversation they aren't part of.
  if (thread.isGroupMessage && !isGroupParticipant(thread, authorId)) throw new ForumError(404, "Thread not found.");
  const member = await getMemberCommunityContext(authorId);
  if (!isThreadVisible(thread, authorId, isPrivileged, member)) throw new ForumError(404, "Thread not found.");

  if (input.parentId) {
    const parent = await db.forumPost.findUnique({ where: { id: input.parentId }, select: { threadId: true } });
    if (!parent || parent.threadId !== threadId) {
      throw new ForumError(400, "That post no longer exists.");
    }
  }

  const isClinicalDiscussions = thread.forum.slug === CLINICAL_DISCUSSIONS_SLUG;
  if (isClinicalDiscussions && !input.deidentificationConfirmed) {
    throw new ForumError(400, "You must confirm all patient information has been de-identified.");
  }

  if (countPastedImageReferences(input.body, PastedImageOwnerType.forum_post) > MAX_PASTED_IMAGES_PER_BODY) {
    throw new ForumError(400, `A post can reference at most ${MAX_PASTED_IMAGES_PER_BODY} pasted images.`);
  }
  if (countSharedRecordingTargets(input.body) > 1) {
    throw new ForumError(400, "A post can reference at most one shared video.");
  }

  const author = await db.user.findUnique({ where: { id: authorId }, select: { name: true } });

  const post = await db.forumPost.create({
    data: {
      threadId,
      authorId,
      body: input.body,
      parentPostId: input.parentId,
      deidentificationConfirmed: isClinicalDiscussions && input.deidentificationConfirmed,
    },
  });
  await linkPastedImages({
    ownerType: PastedImageOwnerType.forum_post,
    ownerId: post.id,
    uploaderId: authorId,
    body: input.body,
  });
  await linkSharedRecording({
    ownerType: RecordingOwnerType.forum_post,
    ownerId: post.id,
    uploaderId: authorId,
    body: input.body,
  });
  // Bump the thread's What's New feed position (lib/feed-server.ts's
  // forum_thread branch sorts on this) so fresh replies resurface it
  // instead of it only ever appearing once at its original creation time.
  await db.forumThread.update({ where: { id: threadId }, data: { lastActivityAt: post.createdAt } });
  // An event's or Library item's discussion thread never gets its own feed
  // row (feed-server.ts excludes it in favor of the parent's row), so bump
  // the parent's feed position instead — otherwise a reply there never
  // resurfaces anything. The feed's visibility filters are unchanged, so a
  // restricted parent still only resurfaces for viewers who can see it.
  if (thread.eventId) {
    await db.event.update({ where: { id: thread.eventId }, data: { lastActivityAt: post.createdAt } });
  } else if (thread.knowledgeItemId) {
    await db.knowledgeItem.update({ where: { id: thread.knowledgeItemId }, data: { lastActivityAt: post.createdAt } });
  } else if (thread.externalArticleId) {
    await db.externalArticle.update({ where: { id: thread.externalArticleId }, data: { lastActivityAt: post.createdAt } });
  }

  // Auto-join rule (community-based-categorization initiative, see
  // ensureCommunityMembership's doc comment): commenting on an item tagged
  // to a community makes the commenter a real member of it too, same as
  // submitting/hosting one. Covers a standalone forum thread's own category
  // community plus, for a thread spawned from an event or Library item, that
  // item's own community tags (a category-less Events/Library forum
  // otherwise wouldn't resolve any community here).
  const [eventCommunities, itemCommunities] = await Promise.all([
    thread.eventId ? db.eventCommunity.findMany({ where: { eventId: thread.eventId }, select: { communityId: true } }) : [],
    thread.knowledgeItemId
      ? db.knowledgeItemCommunity.findMany({ where: { knowledgeItemId: thread.knowledgeItemId }, select: { communityId: true } })
      : [],
  ]);
  const forumCommunityId = thread.forum.category?.communityId;
  await ensureCommunityMembership(
    [authorId],
    [
      ...(forumCommunityId ? [forumCommunityId] : []),
      ...eventCommunities.map((c) => c.communityId),
      ...itemCommunities.map((c) => c.communityId),
    ],
  );

  const participants = await db.forumPost.findMany({
    where: { threadId, authorId: { not: authorId } },
    select: { authorId: true },
    distinct: ["authorId"],
  });
  const otherParticipantIds = new Set(participants.map((participant) => participant.authorId));
  if (thread.authorId !== authorId) otherParticipantIds.add(thread.authorId);
  // A restricted event's invitee should hear about thread activity even
  // before they've posted anything themselves — otherwise the invited list
  // only finds out once someone else happens to reply and tag them.
  if (thread.event?.visibility === EventVisibility.invited) {
    for (const invitee of thread.event.invitees) {
      if (invitee.userId !== authorId) otherParticipantIds.add(invitee.userId);
    }
  }
  // Same rationale for a member-initiated restricted thread's own invitees
  // (§4.13/§11.16) — AC "every invitee gets the normal reply notification
  // for new activity whether or not they've posted."
  if (thread.visibility === ForumThreadVisibility.invited) {
    for (const invitee of thread.invitees) {
      if (invitee.userId !== authorId) otherParticipantIds.add(invitee.userId);
    }
  }

  // A restricted thread's (or invite-only event's) `@`-tag candidates are
  // narrowed to the members who can open it — see getThreadMentionAllowedIds.
  const mentionableMembers = await getMentionableMembers();
  const mentionAllowedIds = getThreadMentionAllowedIds(thread);
  const mentionCandidates = mentionAllowedIds
    ? mentionableMembers.filter((member) => mentionAllowedIds.includes(member.id))
    : mentionableMembers;
  // Organizational accounts (e.g. the Weekly Reflection author, which owns
  // its thread and so is otherwise a "participant" of every reply) have no
  // inbox or deliverable address — never notify them.
  const mentionedCandidates = findMentionedMembers(input.body, mentionCandidates).filter(
    (member) => member.id !== authorId,
  );
  const systemUserIds = await getSystemUserIds(
    Array.from(otherParticipantIds).concat(mentionedCandidates.map((member) => member.id)),
  );
  Array.from(systemUserIds).forEach((id) => otherParticipantIds.delete(id));
  const mentionedMembers = mentionedCandidates.filter((member) => !systemUserIds.has(member.id));
  // A group message's links open it in the Inbox (§4.7), never a forum URL.
  const postLink = thread.isGroupMessage
    ? groupMessageLink(threadId)
    : `/forums/${thread.forum.slug}/${threadId}#post-${post.id}`;

  await Promise.all(
    mentionedMembers.map((member) =>
      createNotification({
        recipientId: member.id,
        type: NotificationType.mention,
        message: `${author?.name ?? "A member"} tagged you in "${thread.title}"`,
        link: postLink,
      }),
    ),
  );

  const mentionedIds = new Set(mentionedMembers.map((member) => member.id));

  // Inbox group message (§4.7): every other participant gets a
  // group_message bell (a tagged one gets only the mention above), and the
  // throttled email goes to all of them, tagged or not. Posting counts as
  // reading — the sender's own read marker moves to this post.
  if (thread.isGroupMessage) {
    const senderName = author?.name ?? "A member";
    const recipientIds = Array.from(otherParticipantIds).filter((id) => !mentionedIds.has(id));
    await db.notification.createMany({
      data: recipientIds.map((recipientId) => ({
        recipientId,
        type: NotificationType.group_message,
        message: `${senderName} sent a message in "${thread.title}"`,
        link: postLink,
      })),
    });
    await markGroupMessageRead(threadId, authorId, post.createdAt);
    await emailGroupParticipantsAboutPost({
      threadId,
      subject: thread.title,
      senderName,
      body: input.body,
      recipientIds: Array.from(new Set([...Array.from(otherParticipantIds), ...Array.from(mentionedIds)])),
    });
    return { id: post.id, createdAt: post.createdAt.toISOString() };
  }

  if (otherParticipantIds.size > 0) {
    const followers = await db.forumFollow.findMany({
      where: { forumId: thread.forumId, userId: { in: Array.from(otherParticipantIds) } },
      select: { userId: true },
    });
    const followerIds = new Set(followers.map((follower) => follower.userId));
    const recipientIds = Array.from(otherParticipantIds).filter(
      (id) => !followerIds.has(id) && !mentionedIds.has(id),
    );

    await Promise.all(
      recipientIds.map((recipientId) =>
        createNotification({
          recipientId,
          type: NotificationType.forum_reply_mention,
          message: `${author?.name ?? "A member"} replied in "${thread.title}"`,
          link: postLink,
        }),
      ),
    );
  }

  return { id: post.id, createdAt: post.createdAt.toISOString() };
}

/**
 * PATCH /api/forums/posts/:postId — the author or a moderator/admin editing
 * an existing post's body, whether it's a thread's opening post or a nested
 * reply (both are ForumPost rows, identical shape). Same
 * isPrivileged-or-isAuthor authorization shape as updateForumThreadInvitees's
 * authorId check below. A removed post (takedown by a moderator) can't be
 * edited — its real body is already hidden from everyone, and editing it
 * could resurrect content a moderator deliberately took down. No separate
 * visibility check is needed here (unlike createForumPost): only the post's
 * own author or a privileged moderator/admin can reach this branch at all,
 * and both already have implicit visibility into the post.
 */
export async function updateForumPost(
  postId: string,
  actingUserId: string,
  isPrivileged: boolean,
  input: { body: string },
): Promise<{ id: string; threadId: string; editedAt: string }> {
  const post = await db.forumPost.findUnique({
    where: { id: postId },
    select: { id: true, authorId: true, threadId: true, removed: true },
  });
  if (!post) throw new ForumError(404, "Post not found.");
  if (post.removed) throw new ForumError(400, "A removed post can't be edited.");
  if (!isPrivileged && actingUserId !== post.authorId) {
    throw new ForumError(403, "Only the post's author or a moderator/admin can edit it.");
  }

  if (countPastedImageReferences(input.body, PastedImageOwnerType.forum_post) > MAX_PASTED_IMAGES_PER_BODY) {
    throw new ForumError(400, `A post can reference at most ${MAX_PASTED_IMAGES_PER_BODY} pasted images.`);
  }
  if (countSharedRecordingTargets(input.body) > 1) {
    throw new ForumError(400, "A post can reference at most one shared video.");
  }

  const updated = await db.forumPost.update({
    where: { id: postId },
    data: { body: input.body, editedAt: new Date() },
    select: { id: true, threadId: true, editedAt: true },
  });
  // The uploader for linking purposes is whoever is editing right now (they
  // pasted it), not necessarily the post's original author — matches who
  // actually just called uploadForumPostImage via the paste handler.
  await linkPastedImages({
    ownerType: PastedImageOwnerType.forum_post,
    ownerId: updated.id,
    uploaderId: actingUserId,
    body: input.body,
  });
  // Reconciles against the edited body the same way createForumPost does on
  // the way in — otherwise a video token removed by editing (or added by
  // editing) never updates MeetingRequestRecording's ownerType/forumPostId,
  // leaving the recording's "shared" status stale.
  await linkSharedRecording({
    ownerType: RecordingOwnerType.forum_post,
    ownerId: updated.id,
    uploaderId: actingUserId,
    body: input.body,
  });

  return { id: updated.id, threadId: updated.threadId, editedAt: updated.editedAt!.toISOString() };
}

/**
 * DELETE /api/forums/posts/:postId — the author (or a moderator/admin)
 * removing a post directly, without going through the
 * flag-then-moderator-resolve queue. Lands in the same state as
 * resolveForumPostFlag's "remove" action (removed: true, row and any
 * threaded replies kept intact, body placeholder'd in getForumThreadDetail)
 * — self-delete and moderator-remove are just two paths to that state, so
 * this also clears a pending flag/flagReason: there's nothing left for a
 * moderator to review once the content is already gone. `selfDeleted` (set
 * only when the acting user is the post's own author, same isSelfDelete
 * check deleteForumThread uses) picks which placeholder wording the removed
 * post's body shows — an admin/moderator deleting *someone else's* post
 * here still correctly reads as moderator-removed.
 */
export async function deleteForumPost(
  postId: string,
  actingUserId: string,
  isPrivileged: boolean,
): Promise<{ id: string; threadId: string }> {
  const post = await db.forumPost.findUnique({
    where: { id: postId },
    select: { id: true, authorId: true, threadId: true, removed: true },
  });
  if (!post) throw new ForumError(404, "Post not found.");
  if (post.removed) throw new ForumError(400, "This post has already been removed.");
  if (!isPrivileged && actingUserId !== post.authorId) {
    throw new ForumError(403, "Only the post's author or a moderator/admin can delete it.");
  }

  const isSelfDelete = actingUserId === post.authorId;

  const removed = await db.$transaction(async (tx) => {
    const updated = await tx.forumPost.update({
      where: { id: postId },
      data: { removed: true, selfDeleted: isSelfDelete, flagged: false, flagReason: null },
      select: { id: true, threadId: true },
    });
    await recordAdminAction(
      {
        actorId: actingUserId,
        action: isSelfDelete ? "content.post_self_deleted" : "content.post_deleted",
        entityType: "ForumPost",
        entityId: postId,
        metadata: { authorId: post.authorId },
      },
      tx,
    );
    return updated;
  });
  // A removed post's body is hidden from everyone, so any video it had
  // shared must stop reporting itself as "shared here" too — same
  // unlink-on-removal shape unlinkSharedRecordings already gives
  // deleteReviewItem, applied to a takedown instead of a hard delete.
  await unlinkSharedRecordings(RecordingOwnerType.forum_post, [removed.id]);
  return removed;
}

/**
 * PATCH /api/forums/threads/:threadId/invitees — adds and/or removes
 * members from a restricted standalone thread's invited list after
 * creation (Member-Initiated Restricted Forum Threads, §4.13/§11.16),
 * mirrors updateKnowledgeItemInvitees. Unlike the Library equivalent, a
 * forum thread has no draft/pending-review state, so every notification
 * fires unconditionally rather than being gated on an "itemIsVisible"
 * check. Removing the thread's last invitee is rejected — a restricted
 * thread always keeps at least one, and there's no path to flip `invited`
 * back to `community` in v1.
 */
export async function updateForumThreadInvitees(
  threadId: string,
  userId: string,
  isPrivileged: boolean,
  input: { addUserIds: string[]; removeUserIds: string[] },
  /** Admin specifically (not moderator) — only consulted for Inbox group messages, see below. */
  isAdmin = false,
): Promise<{ added: number; removed: number }> {
  const thread = await db.forumThread.findUnique({
    where: { id: threadId },
    select: {
      id: true,
      title: true,
      authorId: true,
      visibility: true,
      removed: true,
      isGroupMessage: true,
      forum: { select: { slug: true, category: { select: { communityId: true } } } },
      invitees: { select: { userId: true } },
      _count: { select: { invitees: true } },
    },
  });
  if (!thread) throw new ForumError(404, "Thread not found.");
  if (thread.removed) throw new ForumError(400, "This thread has been removed.");
  if (thread.visibility !== ForumThreadVisibility.invited) {
    throw new ForumError(400, "Only a restricted thread has an invited list.");
  }
  if (thread.isGroupMessage) {
    // Inbox group messages (§4.7): any participant (or an admin) may add
    // people; only the author or an admin may remove. A moderator has no
    // extra power here, and a non-participant can't even confirm it exists.
    const isParticipant = isGroupParticipant(thread, userId);
    if (!isParticipant && !isAdmin) throw new ForumError(404, "Thread not found.");
    if (input.removeUserIds.length > 0 && userId !== thread.authorId && !isAdmin) {
      throw new ForumError(403, "Only the person who started this group or an admin can remove people.");
    }
  } else if (!isPrivileged && userId !== thread.authorId) {
    throw new ForumError(403, "Only the thread's author or a moderator/admin can manage invitees.");
  }

  const author = await db.user.findUnique({ where: { id: thread.authorId }, select: { name: true } });
  const authorName = author?.name ?? "A member";

  // Re-resolved against directory eligibility, same rationale as
  // createForumThread — ids that aren't eligible (or already invited, or
  // the author) are silently dropped rather than erroring.
  const [addCandidates, alreadyInvited, removeCandidates] = await Promise.all([
    input.addUserIds.length > 0
      ? db.user.findMany({
          where: {
            id: { in: input.addUserIds, notIn: [thread.authorId] },
            tier: { in: DIRECTORY_TIERS },
            profile: { listInDirectory: true },
          },
          select: { id: true },
        })
      : Promise.resolve([]),
    input.addUserIds.length > 0
      ? db.forumThreadInvitee.findMany({
          where: { threadId, userId: { in: input.addUserIds } },
          select: { userId: true },
        })
      : Promise.resolve([]),
    input.removeUserIds.length > 0
      ? db.forumThreadInvitee.findMany({
          where: { threadId, userId: { in: input.removeUserIds } },
          select: { userId: true },
        })
      : Promise.resolve([]),
  ]);
  const alreadyInvitedIds = new Set(alreadyInvited.map((row) => row.userId));
  const newInvitees = addCandidates.filter((user) => !alreadyInvitedIds.has(user.id));

  const finalCount = thread._count.invitees + newInvitees.length - removeCandidates.length;
  if (removeCandidates.length > 0 && finalCount < 1) {
    throw new ForumError(
      400,
      thread.isGroupMessage
        ? "A group message must keep at least one other member."
        : "A restricted thread must keep at least one invited member.",
    );
  }
  // Group messages (§4.7) cap at MAX_GROUP_MESSAGE_PARTICIPANTS, author included.
  if (thread.isGroupMessage && finalCount + 1 > MAX_GROUP_MESSAGE_PARTICIPANTS) {
    throw new ForumError(400, `A group message can have at most ${MAX_GROUP_MESSAGE_PARTICIPANTS} people.`);
  }

  await db.$transaction(async (tx) => {
    if (newInvitees.length > 0) {
      await tx.forumThreadInvitee.createMany({
        data: newInvitees.map((user) => ({ threadId, userId: user.id })),
      });
      // A group message's added members are notified (bell + email) after
      // the transaction instead — see notifyAddedToGroup below.
      if (!thread.isGroupMessage) await notifyThreadInvitees(tx, {
        threadId,
        forumSlug: thread.forum.slug,
        title: thread.title,
        authorName,
        userIds: newInvitees.map((user) => user.id),
      });
    }

    if (removeCandidates.length > 0) {
      const removeIds = removeCandidates.map((row) => row.userId);
      await tx.forumThreadInvitee.deleteMany({ where: { threadId, userId: { in: removeIds } } });
      await tx.notification.createMany({
        data: removeIds.map((recipientId) => ({
          recipientId,
          type: NotificationType.forum_thread_removed,
          message: thread.isGroupMessage
            ? `You were removed from a group message: "${thread.title}"`
            : `You no longer have access to a private thread: "${thread.title}"`,
          // No link — a removed invitee's next request for the thread
          // 404s, same rationale as library_item_removed/event_removed.
          link: null,
        })),
      });
    }
  });

  if (thread.isGroupMessage && newInvitees.length > 0) {
    const actor = await db.user.findUnique({ where: { id: userId }, select: { name: true } });
    const actorName = actor?.name ?? "A member";
    await notifyAddedToGroup({
      threadId,
      subject: thread.title,
      actorName,
      userIds: newInvitees.map((user) => user.id),
      kind: "added",
    });
    const removedIds = new Set(removeCandidates.map((row) => row.userId));
    await notifyGroupOfAdditions({
      threadId,
      subject: thread.title,
      actorName,
      addedUserIds: newInvitees.map((user) => user.id),
      recipientIds: [thread.authorId, ...thread.invitees.map((invitee) => invitee.userId)].filter(
        (id) => id !== userId && !removedIds.has(id),
      ),
    });
  }

  const forumCommunityId = thread.forum.category?.communityId;
  await ensureCommunityMembership(
    newInvitees.map((user) => user.id),
    forumCommunityId ? [forumCommunityId] : [],
  );

  return { added: newInvitees.length, removed: removeCandidates.length };
}

/**
 * POST /api/forums/:forumId/follow (§4.13) — toggles a member's follow on
 * a forum; the caller (route handler) reports the new state back to the
 * client. Following doesn't currently do anything beyond suppressing
 * per-post notifications (see createForumPost) — digest delivery is a
 * later Phase 6 objective.
 */
export async function toggleForumFollow(forumId: string, userId: string): Promise<{ following: boolean }> {
  const forum = await db.forum.findUnique({ where: { id: forumId }, select: { id: true } });
  if (!forum) throw new ForumError(404, "Forum not found.");

  const existing = await db.forumFollow.findUnique({ where: { forumId_userId: { forumId, userId } } });
  if (existing) {
    await db.forumFollow.delete({ where: { id: existing.id } });
    return { following: false };
  }

  await db.forumFollow.create({ data: { forumId, userId } });
  return { following: true };
}

/**
 * POST /api/forums/posts/:postId/flag (§4.13) — community flagging, same
 * "routes to the shared moderation model, stays visible" rule as
 * flagKnowledgeItem, but a plain boolean here (not a status enum) since a
 * forum post has no publish workflow to also encode. A post already
 * flagged can't be flagged again.
 */
export async function flagForumPost(id: string, reason: string): Promise<{ id: string; flagged: boolean }> {
  const post = await db.forumPost.findUnique({ where: { id }, select: { id: true, flagged: true } });
  if (!post) throw new ForumError(404, "Post not found.");
  if (post.flagged) throw new ForumError(400, "This post has already been flagged.");

  return db.forumPost.update({
    where: { id },
    data: { flagged: true, flagReason: reason },
    select: { id: true, flagged: true },
  });
}

/**
 * PATCH /api/admin/content (§4.11) — a moderator/admin resolving a flagged
 * post from the shared moderation queue: "dismiss" clears the flag (post
 * stays visible, unchanged), "remove" takes it down (body replaced with a
 * placeholder in getForumThreadDetail) without deleting the row, so any
 * replies threaded under it keep their parentPostId intact.
 */
export async function resolveForumPostFlag(
  id: string,
  action: "dismiss" | "remove",
  adminId: string,
): Promise<{ id: string; flagged: boolean; removed: boolean; threadId: string }> {
  const post = await db.forumPost.findUnique({ where: { id }, select: { id: true, flagged: true } });
  if (!post) throw new ForumError(404, "Post not found.");
  if (!post.flagged) throw new ForumError(400, "This post is not currently flagged.");

  return db.$transaction(async (tx) => {
    const updated = await tx.forumPost.update({
      where: { id },
      data:
        action === "remove"
          ? { flagged: false, flagReason: null, removed: true }
          : { flagged: false, flagReason: null },
      select: { id: true, flagged: true, removed: true, threadId: true },
    });
    await recordAdminAction(
      {
        actorId: adminId,
        action: action === "remove" ? "content.removed" : "content.dismissed",
        entityType: "ForumPost",
        entityId: id,
      },
      tx,
    );
    return updated;
  });
}

const TRENDING_WINDOW_DAYS = 30;

/**
 * Dashboard "What's Trending" — forum threads with the most replies posted
 * in the last 30 days. Mirrors isThreadVisible's four gates (own-thread
 * `invited` visibility, event-inherited restriction, knowledge-item-
 * inherited restriction, and the forum's community gate — see
 * isForumAccessibleToMember) as a per-viewer Prisma filter: each of the
 * first three passes if it isn't restricted, or the viewer is the
 * author/host/contributor/an invitee; the community gate passes for a
 * community-less forum, a member of the forum's community, or a
 * followsAllCommunities member. isPrivileged (admin/moderator) bypasses every
 * gate, including the event-inherited one, which isThreadVisible itself
 * doesn't bypass — for this dashboard-wide surface an admin should always see
 * what's trending.
 */
export async function getTrendingForumThreads(
  userId: string,
  isPrivileged: boolean,
  limit = 3,
): Promise<{ id: string; title: string; forumSlug: string; replyCount: number }[]> {
  const since = new Date(Date.now() - TRENDING_WINDOW_DAYS * 24 * 60 * 60 * 1000);
  const grouped = await db.forumPost.groupBy({
    by: ["threadId"],
    where: { createdAt: { gte: since } },
    _count: { threadId: true },
    orderBy: { _count: { threadId: "desc" } },
    take: limit * 3,
  });
  if (grouped.length === 0) return [];

  const member = isPrivileged ? null : await getMemberCommunityContext(userId);

  const threads = await db.forumThread.findMany({
    where: {
      id: { in: grouped.map((group) => group.threadId) },
      // Unconditional, unlike every other gate below — deleteForumThread's
      // soft-delete hides a thread from isPrivileged too (isThreadVisible's
      // same rule), so this dashboard-wide surface shouldn't surface it
      // just because the viewer is an admin/moderator.
      removed: false,
      // Inbox group messages (§4.7) are private conversations, never trending.
      isGroupMessage: false,
      ...(isPrivileged
        ? {}
        : {
            AND: [
              // Same hard community gate as isForumAccessibleToMember: a
              // category-less forum is universal, otherwise the viewer must
              // belong to the forum's community (or followsAllCommunities).
              ...(member?.followsAllCommunities
                ? []
                : [
                    {
                      forum: {
                        OR: [
                          { categoryId: null },
                          { category: { communityId: { in: member?.communityIds ?? [] } } },
                        ],
                      },
                    },
                  ]),
              {
                OR: [
                  { visibility: ForumThreadVisibility.community },
                  { authorId: userId },
                  { invitees: { some: { userId } } },
                ],
              },
              {
                OR: [
                  { eventId: null },
                  { event: { visibility: { not: EventVisibility.invited } } },
                  { event: { hostId: userId } },
                  { event: { invitees: { some: { userId } } } },
                ],
              },
              {
                OR: [
                  // Same rule as isKnowledgeItemThreadVisible, in SQL.
                  { knowledgeItemId: null },
                  {
                    knowledgeItem: {
                      status: { in: [KnowledgeStatus.published, KnowledgeStatus.flagged] },
                      visibility: { not: KnowledgeVisibility.restricted },
                    },
                  },
                  { knowledgeItem: { contributorId: userId } },
                  {
                    knowledgeItem: {
                      status: { in: [KnowledgeStatus.published, KnowledgeStatus.flagged] },
                      invitees: { some: { userId } },
                    },
                  },
                ],
              },
            ],
          }),
    },
    select: { id: true, title: true, forum: { select: { slug: true } } },
  });
  const byId = new Map(threads.map((thread) => [thread.id, thread]));

  return grouped
    .flatMap((group) => {
      const thread = byId.get(group.threadId);
      return thread
        ? [{ id: thread.id, title: thread.title, forumSlug: thread.forum.slug, replyCount: group._count.threadId }]
        : [];
    })
    .slice(0, limit);
}
