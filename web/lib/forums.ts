// Shared Forums types (§4.13) — mirrors lib/blog.ts's split between plain
// data shapes (this file) and DB-touching queries (lib/forums-server.ts).

import { ForumThreadVisibility } from "@/lib/generated/prisma/enums";
import type { DirectoryMember } from "@/lib/members";

// Seeded forum slug (see prisma/seed.ts's slugify("Clinical Discussions"))
// that gates the de-identification confirmation, same rule as
// KnowledgeItem's case_study contentType and Event's case_discussion type.
export const CLINICAL_DISCUSSIONS_SLUG = "clinical-discussions";

// Seeded forum slug (the "Events Discussion" forum in prisma/seed.ts, slug
// unchanged from its original "Events" name) that holds the auto-created
// discussion thread behind an Event's optional "create a discussion thread"
// checkbox (§4.6) — createEvent links new threads here.
export const EVENTS_FORUM_SLUG = "events";

// Seeded forum slug (the "Library Discussions" forum in prisma/seed.ts)
// that holds the on-demand discussion thread behind a Knowledge Library
// item's "Start a Discussion" button (§4.9) — unlike EVENTS_FORUM_SLUG's
// opt-in-at-creation checkbox, the thread is only created lazily, the
// first time any member actually wants to discuss the resource.
export const LIBRARY_FORUM_SLUG = "library-discussions";

// Seeded forum slug (the "Weekly Reflection" forum in prisma/seed.ts —
// slugify("Weekly Reflection")) that holds the weekly quote thread the
// Weekly Reflection job posts (lib/weekly-reflection-post.ts).
export const WEEKLY_REFLECTION_FORUM_SLUG = "weekly-reflection";

// Seeded forum slug (the "From the Web" forum in prisma/seed.ts) that holds
// the on-demand discussion thread behind an approved curated article's
// "Discuss" button (lib/curated-articles-server.ts) — same lazy, one thread
// per article shape as LIBRARY_FORUM_SLUG, and likewise hidden from /forums.
export const FROM_THE_WEB_FORUM_SLUG = "from-the-web";

// Hidden forum holding Inbox group messages (§4.7) — created on demand
// (inactive, so it never lists on /forums or accepts forum-composer
// threads) by lib/inbox-groups-server.ts. ForumThread.isGroupMessage, not
// this slug, is what every exclusion filter keys off.
// Seeded forum slug (the "Need help" forum in prisma/seed.ts) — the public
// way to ask the community for help (§4.13/§4.19). categoryId is null, so
// it's open to every member regardless of "only my communities"; a thread
// here must carry at least one Topic (ForumThreadCategory), used only to
// match it to members with relevant interests. Feed rows and the Help
// wanted pill key off this slug — there's no separate field.
export const NEED_HELP_FORUM_SLUG = "need-help";

export const GROUP_MESSAGES_FORUM_SLUG = "group-messages";
export const GROUP_MESSAGES_FORUM_NAME = "Group Messages";

export type ForumCategory = {
  id: string;
  name: string;
  slug: string;
  description: string | null;
  threadCount: number;
  /** Only populated by getForumCategories, for the /forums sort buttons. */
  postCount?: number;
  lastActivityAt?: string | null;
  /** Community-based-categorization initiative, objective 6 — null for every pre-existing (untouched) forum; set only on the new, seeded-one-per-Community forums. */
  communityId: string | null;
};

/**
 * Splits accessible forums into the "General Topics" group (no community)
 * plus one group per community, communities ordered by name and empty ones
 * dropped — the same sectioning /forums uses, shared with the new-thread
 * destination picker and forum selector.
 */
export function groupForumsByCommunity<F extends { communityId: string | null }>(
  forums: F[],
  communities: { id: string; name: string }[],
): { general: F[]; groups: { community: { id: string; name: string }; forums: F[] }[] } {
  return {
    general: forums.filter((forum) => forum.communityId === null),
    groups: communities
      .slice()
      .sort((a, b) => a.name.localeCompare(b.name))
      .map((community) => ({ community, forums: forums.filter((forum) => forum.communityId === community.id) }))
      .filter((group) => group.forums.length > 0),
  };
}

export type ForumThreadListItem = {
  id: string;
  title: string;
  pinned: boolean;
  authorId: string;
  authorName: string | null;
  createdAt: string;
  replyCount: number;
  viewCount: number;
  lastActivityAt: string;
  /** Member-Initiated Restricted Forum Threads (§4.13/§11.16) — only ever `invited` for a standalone thread its author, an invitee, or a moderator/admin can see; every other viewer never receives this row at all. */
  visibility: ForumThreadVisibility;
  /** Optional "Topics" (community-based-categorization initiative, objective 6) — empty for most threads. */
  categories: { id: string; name: string; slug: string }[];
};

/** Member-Initiated Restricted Forum Threads (§4.13/§11.16) — one row per invited member, shown on the thread detail page's invite-management panel. No RSVP-equivalent status, same rationale as KnowledgeItemRosterMember. */
export type ForumThreadRosterMember = {
  userId: string;
  name: string | null;
  avatarUrl: string | null;
};

// Shared "Everyone" / "Invited only" audience badge for a ForumThread —
// mirrors getEventAudienceBadge (lib/events.ts), minus the "Open" case
// (forums have no public/anonymous audience).
export function getForumThreadAudienceBadge(thread: {
  visibility: ForumThreadVisibility;
}): { label: string; variant: "info" | "warning" } {
  if (thread.visibility === ForumThreadVisibility.invited) return { label: "Invited Only", variant: "warning" };
  return { label: "Everyone", variant: "info" };
}

/** A post/reply on a ForumThread (§4.13), nested by `parentPostId` into a reply tree. */
export type ForumPostNode = {
  id: string;
  body: string;
  authorId: string;
  authorName: string | null;
  /** Author's Directory profile, if they're directory-listed and tier-eligible (§4.3/§9) — null otherwise, in which case the author's avatar isn't clickable. */
  authorProfile: DirectoryMember | null;
  createdAt: string;
  /** Set once the author (or a moderator/admin) edits this post's body after posting — null until the first edit. */
  editedAt: string | null;
  flagged: boolean;
  removed: boolean;
  replies: ForumPostNode[];
};

/**
 * /members/[memberId]'s Forums section (§4.5) — one row per distinct thread
 * this member has posted or replied in (deduped, not one row per post),
 * ordered by their most recent activity in that thread.
 */
export type MemberForumThread = {
  id: string;
  title: string;
  forumSlug: string;
  forumName: string;
  lastPostAt: string;
  /** True when this member (userId, not viewerId) authored the thread itself, not just a reply in it — used by /my-posts to label "Started" vs "Replied". */
  startedByMember: boolean;
  visibility: ForumThreadVisibility;
  /** Whether the signed-in viewer can delete this thread from here — see getMemberForumThreads' doc comment. */
  canDelete: boolean;
  /** Whether this thread is linked to an Event — deleting one destroys other members' replies too (deleteForumThread hard-deletes it), so the UI needs a stronger confirmation than a standalone thread's soft delete. */
  isEventThread: boolean;
};

export type ForumThreadDetail = {
  id: string;
  title: string;
  pinned: boolean;
  authorId: string;
  authorName: string | null;
  createdAt: string;
  replyCount: number;
  viewCount: number;
  forum: { id: string; name: string; slug: string };
  posts: ForumPostNode[];
  /** Member-Initiated Restricted Forum Threads (§4.13/§11.16). */
  visibility: ForumThreadVisibility;
  /** "I'm asking for help" (§4.19) — always true in the Need help forum. */
  isHelpRequest: boolean;
  /** Populated only when visibility is `invited` — empty for a `community` thread. */
  invitees: ForumThreadRosterMember[];
  /** False for a thread linked to an Event or Knowledge Library item (inherited visibility) — its title/audience are managed automatically and can't be edited via /forums/[category]/[threadId]/edit. */
  isEditable: boolean;
  /** The member ids this thread's `@`-tags may resolve to (author/host + invitees) for a restricted thread or an invite-only event's thread — null when anyone can be tagged. */
  mentionAllowedIds: string[] | null;
  /** Optional "Topics" (community-based-categorization initiative, objective 6) — empty for most threads. */
  categories: { id: string; name: string; slug: string }[];
  /** Only a Weekly Reflection thread: the hero banner's image (null = gradient) and the quote snapshot taken when it was posted. */
  reflection: { imageUrl: string | null; quote: string; attribution: string } | null;
  /**
   * False when the viewer can only read this thread because it's publicly
   * readable — a signed-out visitor, or a signed-in member outside a
   * community-gated forum's community. The page renders it read-only; the
   * reply/flag/edit routes still enforce isThreadVisible on their own.
   */
  canParticipate: boolean;
  /** The forum's community name, for a community-gated forum; null otherwise. */
  communityName: string | null;
  /** isIndexableForumThread's verdict — false sends robots noindex (and it's left out of sitemap.xml). */
  isIndexable: boolean;
};

/** Every post body in a reply tree, depth-first — e.g. for mentionCandidatesUsedIn. */
export function flattenForumPostBodies(posts: ForumPostNode[]): string[] {
  return posts.flatMap((post) => [post.body, ...flattenForumPostBodies(post.replies)]);
}
