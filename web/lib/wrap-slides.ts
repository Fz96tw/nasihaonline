// Nasiha Wrap slides (PRD §4.21): which slides a member gets, the summary
// card's numbers, what the shareable image may show, and the deck's
// navigation rules. Pure, with only a relative import, so unit tests load it
// with node --experimental-strip-types.
import { WRAP_PERSONA_LABELS, type WrapPerson, type WrapStats } from "./wrap.ts";

export type WrapStat = { label: string; value: number; unit?: string };

export type WrapSlide =
  | { kind: "cover"; title: string; memberName: string }
  | { kind: "sessions"; stats: WrapStat[] }
  | { kind: "hours"; stats: WrapStat[] }
  | { kind: "topics"; topics: string[] }
  | { kind: "shared"; stats: WrapStat[] }
  | { kind: "people"; people: WrapPerson[] }
  | { kind: "summary"; title: string; persona: string; numbers: WrapStat[] }
  | { kind: "thanks"; title: string; closingMessage: string };

export const DEFAULT_CLOSING_MESSAGE = "Thank you for being part of NASIHA. We can't wait to see what you share next.";

/** Keeps only the non-zero stats. */
const nonZero = (stats: WrapStat[]) => stats.filter((s) => s.value > 0);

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
  wrap: { title: string; closingMessage: string | null; memberName: string },
): WrapSlide[] {
  const slides: WrapSlide[] = [{ kind: "cover", title: wrap.title, memberName: wrap.memberName }];

  const sessions = nonZero([
    { label: "Sessions hosted", value: stats.sessionsHosted },
    { label: "Sessions attended", value: stats.sessionsAttended },
    { label: "Minutes in Nasiha Conference", value: stats.conferenceMinutes },
    { label: "1:1 meetings", value: stats.oneOnOnes },
  ]);
  if (sessions.length) slides.push({ kind: "sessions", stats: sessions });

  // Hours earned by contributing only: hours spent on getting help aren't something to celebrate here.
  const hours = nonZero([{ label: "Knowledge Hours earned", value: stats.hoursEarned }]);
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

  if (stats.topPeople.length) slides.push({ kind: "people", people: stats.topPeople });

  slides.push({ kind: "summary", title: wrap.title, persona: WRAP_PERSONA_LABELS[stats.persona], numbers: summaryNumbers(stats) });
  slides.push({ kind: "thanks", title: wrap.title, closingMessage: wrap.closingMessage?.trim() || DEFAULT_CLOSING_MESSAGE });
  return slides;
}

/**
 * Everything the shareable PNG may show: the wrap's title, the persona and
 * the headline numbers. Deliberately no names (the member's or anyone
 * else's), no topics and no content titles: the image leaves NASIHA.
 */
export function wrapImageModel(stats: WrapStats, title: string): { title: string; persona: string; numbers: WrapStat[] } {
  return { title, persona: WRAP_PERSONA_LABELS[stats.persona], numbers: summaryNumbers(stats) };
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
