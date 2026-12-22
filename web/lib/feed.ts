// Client-safe "What's New" feed types (unifies Events/Blog/Knowledge
// Library/Forums/Announcements into one chronological list) — mirrors
// lib/blog.ts's split between plain data shapes (this file) and DB-touching
// queries (lib/feed-server.ts).

import type { ReviewVolunteerStatus, Tier } from "@/lib/generated/prisma/enums";

export type FeedItemType = "event" | "library" | "forum_thread" | "announcement" | "survey" | "peer_review" | "article" | "inbox";

export const FEED_TYPE_LABELS: Record<FeedItemType, string> = {
  event: "Event",
  library: "Library",
  forum_thread: "Forum",
  announcement: "Announcement",
  survey: "Survey",
  peer_review: "Peer Review",
  article: "From the Web",
  inbox: "Messages",
};

export const FEED_TYPES = Object.keys(FEED_TYPE_LABELS) as FeedItemType[];

export function isFeedItemType(value: string | null | undefined): value is FeedItemType {
  return value != null && (FEED_TYPES as string[]).includes(value);
}

/**
 * The "Help wanted" pill (§4.13/§4.19) — a pseudo-type, not a FeedItemType:
 * `?type=help` narrows the feed to forum_thread rows flagged as help requests
 * (and, in Phase 2, help_request rows). Those threads still show under the
 * Forum pill and in the unfiltered feed.
 */
export const HELP_FEED_FILTER = "help";
export const HELP_FEED_FILTER_LABEL = "Help wanted";

/** A What's New type filter: a real feed type, or the Help wanted pseudo-type. */
export type FeedFilter = FeedItemType | typeof HELP_FEED_FILTER;

export function isFeedFilter(value: string | null | undefined): value is FeedFilter {
  return value === HELP_FEED_FILTER || isFeedItemType(value);
}

/** The getFeedPage arguments a filter maps to. */
export function feedFilterQuery(filter: FeedFilter | undefined): { types?: FeedItemType[]; helpOnly?: boolean } {
  if (!filter) return {};
  if (filter === HELP_FEED_FILTER) return { types: ["forum_thread"], helpOnly: true };
  return { types: [filter] };
}

/** One slide of a FeedItem's carousel: an image, or a YouTube video shown as a click-to-play facade (autoplaying muted only when it is the first slide). */
export type FeedGallerySlide =
  | { kind: "image"; url: string; /** The item's hero/cover image — rendered as a fixed cropped banner (16:9 mobile, 2:1 sm+) rather than fit-to-frame. */ banner?: boolean }
  | { kind: "video"; thumbnailUrl: string; embedUrl: string };

/** One article in the "From the Web" carousel row (FeedItem.articleBundle). */
export type ArticleBundleSlide = {
  articleId: string;
  title: string;
  excerpt: string;
  /** NASIHA's open link (counts the open, then forwards to the publisher). */
  url: string;
  sourceName: string;
  imageUrl: string;
  /** ISO approval/release time. */
  timestamp: string;
  viewCount: number;
  threadHref: string | null;
  replyCount: number;
  /** Members who've posted in its discussion (not counting the automatic opening post), shown over the banner. */
  participants?: FeedBannerParticipants;
  communities?: string[];
};

/** A From the Web article's discussion participants, shown over its image (the carousel and the pill's rows). */
export type FeedBannerParticipants = { people: FeedThreadParticipant[]; total: number };

/** id prefix of the "From the Web" carousel row — never a real article id. */
export const ARTICLE_BUNDLE_ID_PREFIX = "from-the-web:";

/** One avatar in a forum row's participant stack (FeedItem.participants). */
export type FeedThreadParticipant = { id: string; name: string | null; avatarUrl: string | null };

/** Most participant avatars a forum feed row stacks (on wide screens; FeedRow shows fewer on mobile). */
export const FEED_THREAD_PARTICIPANT_LIMIT = 8;

/**
 * A thread's participants in stack order: members the viewer follows first,
 * then everyone else, each group most recently active first.
 */
export function rankThreadParticipants(
  people: (FeedThreadParticipant & { lastPostAt: Date })[],
  followedIds: ReadonlySet<string>,
): FeedThreadParticipant[] {
  return [...people]
    .sort(
      (a, b) =>
        Number(followedIds.has(b.id)) - Number(followedIds.has(a.id)) ||
        b.lastPostAt.getTime() - a.lastPostAt.getTime(),
    )
    .map(({ id, name, avatarUrl }) => ({ id, name, avatarUrl }));
}

/**
 * One feed row's participant stack: the ranked list minus the row's own
 * author (already shown as the row's main avatar), capped at
 * FEED_THREAD_PARTICIPANT_LIMIT. Undefined when nobody else is left.
 */
export function threadParticipantsForRow(
  ranked: FeedThreadParticipant[] | undefined,
  rowAuthorId: string | null,
): FeedItem["participants"] {
  const others = (ranked ?? []).filter((person) => person.id !== rowAuthorId);
  return others.length ? { people: others.slice(0, FEED_THREAD_PARTICIPANT_LIMIT), total: others.length } : undefined;
}

export type FeedItem = {
  type: FeedItemType;
  id: string;
  /** Forum threads flagged as help requests (§4.19): the row reads "{name} is asking for help", with a Help wanted badge and an Offer help action (same label as Spotlight). */
  helpRequest?: boolean;
  title: string;
  excerpt: string;
  href: string;
  /** ISO timestamp this item was published/created — or, for a forum thread, event, or library item, its latest discussion activity — the feed's sort key. */
  timestamp: string;
  /** `id` is null for the anonymous NASIHA Board sender (announcements/surveys) — never followable. */
  author: { id: string | null; name: string | null; avatarUrl: string | null; titleSpecialty: string | null; countryRegion: string | null };
  /** Events, blog posts, announcements, and surveys carry a hero image; library items get one only for recorded lectures (YouTube thumbnail) — null otherwise. Forum threads always carry the same static default (/images/forum-thread.jpg), rendered by FeedRow as a small left-side thumbnail rather than the full-width image used by other types. */
  imageUrl: string | null;
  /** Library items with a YouTube link and no uploaded hero image carry this — FeedRow renders imageUrl (the video's thumbnail) as a click-to-play facade that swaps in this embed. Forum threads carry it when the previewed post links a YouTube video — FeedRow shows it as its own player, or as the first carousel slide ahead of any bodyImageUrls. Undefined for every other row. */
  youtubeEmbedUrl?: string;
  /** Paired with youtubeEmbedUrl — the poster image FeedRow shows until the player autoplays. Only set alongside it. */
  youtubeThumbnailUrl?: string;
  /** Only "library" items carry this — when true, FeedRow overlays the title in white on a dark gradient directly on imageUrl instead of rendering the full-width image below the title block. Undefined for every other type; always false/undefined when imageUrl is null. */
  showTitleOverlay?: boolean;
  /** Only forum threads carry the combined eye/reply count shown on their detail page — undefined for every other type. Library items (including blog_post) carry libraryViewCount + forumReplyCount separately instead. */
  stats?: { views: number; comments: number };
  /**
   * Only forum threads carry this: the thread's other participants (everyone
   * with a live post in it except this row's own author), members the viewer
   * follows first, then most recently active. Capped at
   * FEED_THREAD_PARTICIPANT_LIMIT; `total` counts them all for the "+N" chip.
   * FeedRow stacks them beside the reply count. Undefined when there are none.
   */
  participants?: { people: FeedThreadParticipant[]; total: number };
  /** Only events carry a registered/RSVP'd count — undefined for every other type. */
  attendeeCount?: number;
  /** Only events carry a start time (§4.5/§4.6 calendar) — undefined for every other type. */
  eventStartsAt?: string;
  /** Paired with eventStartsAt when the event has a scheduled end — drives FeedEventDateBadge's "Live now"/"Ended" states. For a recurring series both are the current-or-next occurrence's, not the series' first. */
  eventEndsAt?: string;
  /** Events only: the event's optional subtitle (Event.subtitle), shown under the title. */
  eventSubtitle?: string;
  /** Events only: true when an upcoming event was rescheduled — its row sits at the reschedule time and the date badge shows a "NEW DATE" strip. */
  eventRescheduled?: boolean;
  /** Events only, and only when the viewer may RSVP/join at all (restricted events: host, co-host, invitee, or admin) — drives FeedEventFooter's RSVP / You're going / Join now button. `isHost` is the event's own host (never RSVPs); `isCoHost` is a designated co-host, who may still RSVP like any member — both join without an RSVP. */
  eventActions?: { eventId: string; rsvped: boolean; isHost: boolean; isCoHost: boolean; hasMeeting: boolean };
  /** Events with a linked Events-forum thread (§4.6) or library items with a started on-demand discussion thread (§4.9) carry this — undefined when there's no thread yet. */
  forumReplyCount?: number;
  /** Only events carry a detail-page unique-visitor count (§4.6) — undefined for every other type. */
  eventViewCount?: number;
  /** Only library items carry a detail-page unique-visitor count (§4.9) — undefined for every other type. */
  libraryViewCount?: number;
  /** Only "article" items (From the Web) carry this: members who opened the article through its link (§4.18). */
  articleViewCount?: number;
  /** Only the welcome-new-member Announcement carries this — the member's tier, rendered as a badge after their name in the title. Null/undefined for every other Announcement and every other type. */
  titleTier?: Tier | null;
  /** Only "peer_review" items with an open call (seekingReviewers) carry this — a short status label ("Open for reviewer volunteers") shown next to a Hand icon on every viewer's feed row, including the submitter's own. Null for an invite-only item; undefined for every other type. Whether an inline ReviewOfferButton also renders next to it is driven separately by canOfferToReview. */
  reviewOfferPrompt?: string | null;
  /** Only "peer_review" items carry this — true when the viewer can click "Offer to Review" straight from the feed row (open call, and not their own submission). Undefined for every other type; false (not undefined) for the submitter's own open-call entry or an invite-only item, so reviewOfferPrompt can still render as a label-only row. */
  canOfferToReview?: boolean;
  /** Only "peer_review" items carry this — the viewer's own volunteer offer status, driving the inline ReviewOfferButton's initial state. Undefined when canOfferToReview is false. */
  myOfferStatus?: ReviewVolunteerStatus | null;
  /** Only "peer_review" items carry this — the submitter's optional note on what kind of feedback they're after, shown to prospective volunteers. Undefined for every other type; null when the submitter left it blank. */
  volunteerNote?: string | null;
  /** "forum_thread" items carry this — a truncated snippet of the previewed post's body (the opening post for a fresh thread, the newest reply for a bumped one, the matched post in search), so the feed row shows what was actually written rather than just the "new activity" label. "event" and "library" items carry it only when their row was bumped by a reply in their discussion thread (browse mode), quoting that newest reply. Pasted-image markdown tokens are stripped first; undefined when nothing prose is left, and otherwise. */
  replyExcerpt?: string;
  /** Only "forum_thread" items whose previewed post body embeds one of our own pasted images (a `![](/api/forums/post-image/…)` token) carry this — the first such image's proxied URL, rendered inline in the feed row the way other feed types render their hero image. Undefined when the post has no pasted image, and for every other type. */
  bodyImageUrl?: string;
  /** Every pasted image in that same post (document order, includes bodyImageUrl as the first). FeedRow shows a swipeable carousel with dots when there are 2+. Undefined when the post has none. */
  bodyImageUrls?: string[];
  /** Only "library" items with 2+ slides carry this — the full slide list in page order (hero/cover image, then the YouTube video, then article-body images; capped), rendered by FeedRow as a swipeable carousel. imageUrl stays the first slide's image. Undefined otherwise. */
  gallery?: FeedGallerySlide[];
  /** True when imageUrl is NOT a hero/cover banner — a "library" item with no hero image whose imageUrl fell back to its first article-body image. FeedRow then fits the image instead of cropping it to the banner frame every other imageUrl gets. */
  imageIsBodyImage?: boolean;
  /** "event", "forum_thread" and "library" items carry this — true when the underlying Event/ForumThread's visibility is `invited`, or the KnowledgeItem's is `restricted`, driving FeedRow's lock-icon title prefix. Undefined for every other type. */
  isRestricted?: boolean;
  /**
   * Only "article" items (curated "From the Web" links) carry this. The row
   * links out to `url` in a new tab rather than to an in-app page; the
   * discussion lives in its own thread, started on demand (`threadHref` null
   * until someone does).
   */
  article?: { articleId: string; url: string; sourceName: string; threadHref: string | null; replyCount: number };
  /**
   * Only the mixed browse feed's single "From the Web" row carries this: the
   * newest curated articles (newest first, capped) shown as an auto-advancing
   * carousel, ending in a "See all" slide linking to `seeAllHref` (the
   * per-article "From the Web" pill view). The row's own timestamp is the
   * newest slide's, so a new release lifts it back to the top (§4.18).
   */
  articleBundle?: { slides: ArticleBundleSlide[]; seeAllHref: string };
  /** A From the Web article's own row: who's in its discussion (not counting the automatic opening post), over its image. */
  bannerParticipants?: FeedBannerParticipants;
  /** Only a weekly-digest "announcement" item carries this — true when the row is the community's weekly digest, so FeedRow prefixes the title with a digest icon. */
  isDigest?: boolean;
  /**
   * Only the opening row of a Weekly Reflection thread carries this: FeedRow
   * then renders the whole panel with `imageUrl` as its background (a brand
   * gradient when null) and the quote overlaid. Snapshotted when the thread
   * was posted, so editing the pool quote later never changes it. Never set
   * on reply rows or any other thread.
   */
  reflectionCard?: { imageUrl: string | null; quote: string; attribution: string };
  /** Only "forum_thread" items carry this — true when the row is a reply/bump row rather than the thread's own opening row. FeedRow keeps a reply row's title at the smaller size. */
  isReply?: boolean;
  /** The community/communities the underlying item belongs to, rendered by FeedRow as badges beside the type badge: an Event's/KnowledgeItem's/ExternalArticle's own community tags, or a forum thread's forum's category community. Undefined for types with no community (announcements, surveys, peer reviews, messages) and for untagged items / general forums. */
  communities?: string[];
};

// Marks a feed row's href so the page it lands on (blog post, forum thread,
// calendar, library — all reachable from elsewhere too) can show a "back to
// the feed" link only when the visit actually came from there.
export const FEED_REF_PARAM = "ref";
export const FEED_REF_VALUE = "whats-new";

/**
 * `q` optionally carries the active search query along too, so the detail
 * page reached from a search result can highlight every match on the page
 * (see components/highlight-text.tsx) — not just show the "back to feed"
 * link `ref` alone provides.
 */
export function withFeedRef(href: string, q?: string | null): string {
  const separator = href.includes("?") ? "&" : "?";
  const withRef = `${href}${separator}${FEED_REF_PARAM}=${FEED_REF_VALUE}`;
  return q ? `${withRef}&q=${encodeURIComponent(q)}` : withRef;
}

export function isFromFeed(searchParams?: Record<string, string | string[] | undefined>): boolean {
  return searchParams?.[FEED_REF_PARAM] === FEED_REF_VALUE;
}

export type FeedCursor = {
  ts: string;
  id: string;
  /** Rows (`type:id`) already shown at exactly `ts`, so a page can end mid-tie without skipping the rest (getFeedPage). */
  seen?: string[];
};

/** Upper bound on a decoded cursor's `seen` list; a tie is one bulk release, nowhere near this. */
const MAX_CURSOR_SEEN = 500;

// A plain JSON+encodeURIComponent cursor (not base64) — it only ever needs
// to round-trip through a URL query param, and this avoids relying on
// Buffer/btoa, which differ between server and browser environments.
export function encodeFeedCursor(cursor: FeedCursor): string {
  return encodeURIComponent(JSON.stringify(cursor));
}

export function decodeFeedCursor(value: string | null | undefined): FeedCursor | null {
  if (!value) return null;
  try {
    const parsed = JSON.parse(decodeURIComponent(value));
    if (parsed && typeof parsed.ts === "string" && typeof parsed.id === "string") {
      const seen =
        Array.isArray(parsed.seen) && parsed.seen.every((key: unknown) => typeof key === "string")
          ? (parsed.seen as string[]).slice(0, MAX_CURSOR_SEEN)
          : undefined;
      return seen?.length ? { ts: parsed.ts, id: parsed.id, seen } : { ts: parsed.ts, id: parsed.id };
    }
    return null;
  } catch {
    return null;
  }
}
