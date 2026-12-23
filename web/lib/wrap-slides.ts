// Nasiha Wrap slides (PRD §4.21): which slides a member gets, the summary
// card's numbers, what the shareable image may show, and the deck's
// navigation rules. Pure, with only a relative import, so unit tests load it
// with node --experimental-strip-types.
import { WRAP_PERSONA_LABELS, type WrapCommunityStats, type WrapPerson, type WrapStats } from "./wrap.ts";

export type WrapStat = { label: string; value: number; unit?: string };

export type WrapSlidePerson = WrapPerson & { avatarUrl: string | null };

export type WrapSlide =
  | { kind: "cover"; title: string; memberName: string; memberAvatarUrl: string | null }
  | { kind: "sessions"; stats: WrapStat[] }
  | { kind: "hours"; stats: WrapStat[] }
  | { kind: "topics"; topics: string[] }
  | { kind: "shared"; stats: WrapStat[] }
  | { kind: "people"; people: WrapSlidePerson[] }
  | {
      kind: "summary";
      title: string;
      persona: string;
      reason: string;
      numbers: WrapStat[];
      /** Just Getting Started (no scored activity): the card invites a first contribution, with links to make one. */
      getStarted: boolean;
    }
  | { kind: "together"; stats: WrapStat[]; topTopic: string | null }
  | {
      kind: "thanks";
      title: string;
      closingMessage: string;
      /** Share and download the summary image; not for Just Getting Started, whose image would have nothing on it. */
      shareable: boolean;
    };

/** The thank-you slide's message when the admin leaves the closing message empty. */
export const DEFAULT_CLOSING_MESSAGE =
  "Thank you for being part of NASIHA. Every idea, article and comment you share helps someone else grow.\n\n" +
  "No post is too small here. We strive to be an open, friendly and helpful community, so whatever you share will be welcomed.\n\n" +
  "We can't wait to hear more from you.";

/** Keeps only the non-zero stats. */
const nonZero = (stats: WrapStat[]) => stats.filter((s) => s.value > 0);

type CommunityKey = Exclude<keyof WrapCommunityStats, "version" | "topTopic">;

/**
 * The "Together, we…" slide's figures, in order, each with the smallest value
 * worth showing: a figure below its minimum is left out, so thin data (a
 * pilot, a quiet period) never shows "3 sessions".
 */
export const COMMUNITY_FIGURES: { key: CommunityKey; label: string; min: number }[] = [
  { key: "sessionsHeld", label: "Sessions held", min: 5 },
  { key: "hoursExchanged", label: "Knowledge Hours exchanged", min: 10 },
  { key: "libraryItems", label: "Library items shared", min: 5 },
  { key: "forumPosts", label: "Forum posts", min: 10 },
  { key: "newMembers", label: "New members", min: 5 },
];
/** The slide needs at least this many figures at or above their minimums. */
export const COMMUNITY_MIN_FIGURES = 2;
export const COMMUNITY_MAX_FIGURES = 4;

/** The community figures that meet their minimums, in order, at most 4. */
export function communityFigures(community: WrapCommunityStats): WrapStat[] {
  return COMMUNITY_FIGURES.filter((f) => community[f.key] >= f.min)
    .slice(0, COMMUNITY_MAX_FIGURES)
    .map((f) => ({ label: f.label, value: community[f.key] }));
}

/** The "Together, we…" slide, or null when there are no totals or fewer than 2 figures qualify. */
export function communitySlide(community: WrapCommunityStats | null | undefined): Extract<WrapSlide, { kind: "together" }> | null {
  if (!community) return null;
  const stats = communityFigures(community);
  if (stats.length < COMMUNITY_MIN_FIGURES) return null;
  return { kind: "together", stats, topTopic: community.topTopic };
}

/**
 * The headline numbers on the summary card and the shareable image: the
 * biggest few of the member's non-zero numbers, in a fixed order. Counts only,
 * never names or titles.
 */
export function summaryNumbers(stats: WrapStats, limit = 4): WrapStat[] {
  return nonZero([
    { label: "Sessions", value: stats.sessionsHosted + stats.sessionsAttended },
    { label: "Minutes live", value: stats.conferenceMinutes },
    { label: "Knowledge Hours", value: stats.hoursEarned },
    { label: "Things shared", value: stats.libraryItems + stats.forumThreads + stats.reviewItemsSubmitted },
    { label: "Replies & reviews", value: stats.forumReplies + stats.peerReviews },
    { label: "1:1 meetings", value: stats.oneOnOnes },
    { label: "Opens of your work", value: stats.opensOfWork },
    { label: "New followers", value: stats.newFollowers },
  ]).slice(0, limit);
}

/**
 * The member's slides, in order. A slide with nothing to show is left out;
 * the cover, summary and thank-you are always there, so a member with no
 * activity still gets three slides.
 */
export function buildWrapSlides(
  stats: WrapStats,
  wrap: {
    title: string;
    closingMessage: string | null;
    memberName: string;
    /** The member's photo for the cover (null shows their initials). */
    memberAvatarUrl?: string | null;
    /** Current photos of the people on the people slide, by member id (looked up when the wrap opens, not cached). */
    avatars?: Record<string, string | null>;
    /** The wrap's community totals (null when they couldn't be computed): the "Together, we…" slide, if they qualify. */
    community?: WrapCommunityStats | null;
  },
): WrapSlide[] {
  const slides: WrapSlide[] = [
    { kind: "cover", title: wrap.title, memberName: wrap.memberName, memberAvatarUrl: wrap.memberAvatarUrl ?? null },
  ];

  const sessions = nonZero([
    { label: "Sessions hosted", value: stats.sessionsHosted },
    { label: "Sessions attended", value: stats.sessionsAttended },
    { label: "Minutes in Nasiha Conference", value: stats.conferenceMinutes },
    { label: "1:1 meetings", value: stats.oneOnOnes },
  ]);
  if (sessions.length) slides.push({ kind: "sessions", stats: sessions });

  const hours = nonZero([
    { label: "Knowledge Hours earned", value: stats.hoursEarned },
    { label: "Knowledge Hours spent", value: stats.hoursSpent },
  ]);
  if (hours.length) slides.push({ kind: "hours", stats: hours });

  if (stats.topTopics.length) slides.push({ kind: "topics", topics: stats.topTopics });

  const shared = nonZero([
    { label: "Library items shared", value: stats.libraryItems },
    { label: "Forum threads started", value: stats.forumThreads },
    { label: "Forum replies", value: stats.forumReplies },
    { label: "Peer reviews given", value: stats.peerReviews },
    { label: "Items put up for peer review", value: stats.reviewItemsSubmitted },
    { label: "Times others opened your work", value: stats.opensOfWork },
  ]);
  if (shared.length) slides.push({ kind: "shared", stats: shared });

  if (stats.topPeople.length) {
    slides.push({
      kind: "people",
      people: stats.topPeople.map((person) => ({ ...person, avatarUrl: wrap.avatars?.[person.id] ?? null })),
    });
  }

  slides.push({
    kind: "summary",
    title: wrap.title,
    persona: WRAP_PERSONA_LABELS[stats.persona],
    reason: personaReason(stats),
    numbers: summaryNumbers(stats),
    getStarted: stats.persona === "explorer",
  });
  const together = communitySlide(wrap.community);
  if (together) slides.push(together);
  slides.push({
    kind: "thanks",
    title: wrap.title,
    closingMessage: wrap.closingMessage?.trim() || DEFAULT_CLOSING_MESSAGE,
    shareable: stats.persona !== "explorer",
  });
  return slides;
}

const plural = (n: number, one: string, many: string) => `${n.toLocaleString("en-US")} ${n === 1 ? one : many}`;

/**
 * One line under the persona on the summary card saying why the member got
 * it, from the same numbers pickPersona weighed (PRD §4.21), e.g. "You
 * started 20 forum threads and posted 44 replies, your biggest activity this
 * period." Counts only: no names or titles.
 */
export function personaReason(stats: WrapStats): string {
  const top = (what: string) => `${what}, your biggest activity this period.`;
  switch (stats.persona) {
    case "host":
      return top(`You hosted ${plural(stats.sessionsHosted, "session", "sessions")}`);
    case "contributor":
      return top(`You shared ${plural(stats.libraryItems, "Library item", "Library items")}`);
    case "reviewer":
      return top(`You gave feedback on ${plural(stats.peerReviews, "peer review", "peer reviews")}`);
    case "conversationalist": {
      const parts = [
        stats.forumThreads > 0 ? `started ${plural(stats.forumThreads, "forum thread", "forum threads")}` : null,
        stats.forumReplies > 0 ? `posted ${plural(stats.forumReplies, "forum reply", "forum replies")}` : null,
      ].filter(Boolean);
      return top(`You ${parts.join(" and ")}`);
    }
    case "connector":
      return top(`You had ${plural(stats.oneOnOnes, "1:1 meeting", "1:1 meetings")}`);
    case "helper":
      return top(`You earned ${plural(stats.hoursEarned, "Knowledge Hour", "Knowledge Hours")} by contributing`);
    case "learner":
      return top(`You attended ${plural(stats.sessionsAttended, "session", "sessions")}`);
    case "explorer":
      return "Your NASIHA story starts with your first contribution. Every question, answer and article helps someone grow, so share something and your next wrap will tell your story.";
  }
}

/**
 * Everything the shareable PNG may show: the wrap's title, the persona and
 * the headline numbers. Deliberately no names (the member's or anyone
 * else's), no topics and no content titles: the image leaves NASIHA.
 */
export function wrapImageModel(stats: WrapStats, title: string): { title: string; persona: string; numbers: WrapStat[] } {
  return { title, persona: WRAP_PERSONA_LABELS[stats.persona], numbers: summaryNumbers(stats) };
}

// --- Where the wrap was opened from -------------------------------------------

/** The places that link to a wrap, passed as `?from=` so × goes back there. */
export const WRAP_SOURCES = ["dashboard", "feed", "activity", "admin"] as const;
export type WrapSource = (typeof WRAP_SOURCES)[number];

/** `/wrap/{id}?from={source}`, optionally previewing another member (admins only, enforced by the page). */
export function wrapHref(wrapId: string, from: WrapSource, member?: string): string {
  const params = new URLSearchParams({ from });
  if (member) params.set("member", member);
  return `/wrap/${encodeURIComponent(wrapId)}?${params.toString()}`;
}

/**
 * Where × takes the member: back to where they opened the wrap. `from` is
 * only ever matched against the known places (never followed as a URL), so
 * it can't send anyone off-site; anything else, or nothing, means the dashboard.
 */
export function wrapCloseHref(from: string | null | undefined, wrapId: string): string {
  switch (from) {
    case "feed":
      return "/whats-new";
    case "activity":
      return "/my-posts";
    case "admin":
      return `/admin/wraps/${encodeURIComponent(wrapId)}`;
    default:
      return "/dashboard";
  }
}

// --- Slide colours ------------------------------------------------------------

/**
 * Each slide's own background (Tailwind gradient stops), so moving between
 * slides is a visible change of colour, not just new text. All dark enough
 * for white text. Kept here (Tailwind scans lib/) so tests can check every
 * kind has one and neighbours differ.
 */
export const SLIDE_BACKGROUNDS: Record<WrapSlide["kind"], string> = {
  cover: "from-blue-950 via-indigo-900 to-violet-900",
  sessions: "from-teal-950 via-emerald-800 to-cyan-800",
  hours: "from-amber-800 via-orange-700 to-rose-700",
  topics: "from-fuchsia-950 via-purple-800 to-indigo-800",
  shared: "from-sky-950 via-blue-800 to-indigo-700",
  people: "from-rose-950 via-pink-800 to-orange-700",
  summary: "from-indigo-950 via-violet-900 to-fuchsia-800",
  together: "from-yellow-950 via-amber-800 to-orange-600",
  thanks: "from-emerald-950 via-teal-800 to-sky-800",
};

/** +1 when moving forward (the new slide comes in from the right), -1 when going back (from the left). */
export function slideDirection(previousIndex: number, index: number): 1 | -1 {
  return index < previousIndex ? -1 : 1;
}

// --- Deck navigation --------------------------------------------------------

/** How long a slide stays up before the deck moves on. */
export const SLIDE_MS = 5500;
/** How often the topics slide swaps its word. */
export const TOPIC_CYCLE_MS = 1600;

/** Auto-advance delay, or null when the member prefers reduced motion (no auto-advance). */
export function autoAdvanceMs(reducedMotion: boolean): number | null {
  return reducedMotion ? null : SLIDE_MS;
}

export type DeckState = { index: number; paused: boolean };
export type DeckAction = { type: "next" } | { type: "prev" } | { type: "tick" } | { type: "togglePause" } | { type: "goto"; index: number };

/**
 * The deck's state machine. Moving by hand (next/prev/goto) works whether or
 * not the deck is paused; the timer's tick only moves an unpaused deck, and
 * stops on the last slide instead of wrapping round.
 */
export function deckReducer(state: DeckState, action: DeckAction, count: number): DeckState {
  const clamp = (i: number) => Math.max(0, Math.min(count - 1, i));
  switch (action.type) {
    case "next":
      return { ...state, index: clamp(state.index + 1) };
    case "prev":
      return { ...state, index: clamp(state.index - 1) };
    case "goto":
      return { ...state, index: clamp(action.index) };
    case "tick":
      return state.paused || state.index >= count - 1 ? state : { ...state, index: state.index + 1 };
    case "togglePause":
      return { ...state, paused: !state.paused };
  }
}

/**
 * Whether the first slide's "tap or swipe to continue" hint shows: only on
 * the cover, and only until the member has left it once (by hand or by the
 * timer). It never comes back after that, even on returning to the cover.
 */
export function showStartHint(index: number, leftCover: boolean): boolean {
  return index === 0 && !leftCover;
}

/** A finished touch movement counts as a swipe once it has moved this far, mostly sideways. */
export const SWIPE_MIN_PX = 40;

/** "next" for a leftward swipe, "prev" for a rightward one, null for a tap or a vertical drag. */
export function swipeIntent(dx: number, dy: number): "next" | "prev" | null {
  if (Math.abs(dx) < SWIPE_MIN_PX || Math.abs(dx) < Math.abs(dy) * 1.5) return null;
  return dx < 0 ? "next" : "prev";
}

/** A tap on the left third goes back; anywhere else goes forward (like stories). */
export function tapDirection(x: number, width: number): "next" | "prev" {
  return x < width / 3 ? "prev" : "next";
}

/** Arrow keys (and space for pause) as deck actions. */
export function keyAction(key: string): DeckAction | null {
  if (key === "ArrowRight") return { type: "next" };
  if (key === "ArrowLeft") return { type: "prev" };
  if (key === " " || key === "k") return { type: "togglePause" };
  return null;
}
