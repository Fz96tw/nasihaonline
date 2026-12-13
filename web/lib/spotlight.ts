// Spotlight (PRD §4.19, docs/community-engagement-revamp.md §3): the pure,
// client-safe half. Card shapes, deck assembly, the deck's daily pacing with
// backoff, the onboarding repeat schedule and the swipe rules. No DB access
// here, so all of it can be unit-tested (spotlight.test.ts).
//
// The Spotlight is a discovery deck. It never carries anything the bell
// already notifies (meeting requests, Knowledge Hours to confirm, review
// volunteers), and no "event starting soon" card either, since the This week
// strip covers that.

/**
 * onboarding  — welcome / introduce yourself / add your interests. Repeats on
 *               a spaced schedule; dismissing means "later", not "never".
 * launch      — the "New: Need help / Can help" card. Like onboarding, but
 *               clicking either button ends it.
 * help        — members looking for help in your field (Need help threads,
 *               open review calls).
 * unanswered  — forum questions in your field with no replies yet.
 * people      — members who share your interests or expertise.
 * new-members — members who joined recently and share your interests.
 */
export type SpotlightCardKind = "onboarding" | "launch" | "help" | "unanswered" | "people" | "new-members";

/** Discovery kinds, in the order they fill the deck after any onboarding/launch card. */
export const CONTENT_KIND_ORDER: SpotlightCardKind[] = ["help", "unanswered", "people", "new-members"];

/** At most this many cards in one deck. */
export const DECK_MAX_CARDS = 4;
/** At most this many items (people or threads) listed on one card. */
export const CARD_MAX_ITEMS = 3;

export type SpotlightItem = {
  id: string;
  title: string;
  subtitle?: string;
  href: string;
  /** People cards show an avatar; thread cards don't. */
  avatar?: { name: string; src: string | null };
};

export type SpotlightCard = {
  /**
   * Stable key for seen/acted tracking. Discovery keys carry the newest item's
   * id (or the ISO week for people), so new content makes a new card and a
   * seen card never comes back.
   */
  key: string;
  kind: SpotlightCardKind;
  /** Small label above the title, e.g. "Can you help?". */
  eyebrow: string;
  title: string;
  /** A short line under the title. */
  body?: string;
  /** People or threads (discovery cards). Empty for onboarding/launch. */
  items: SpotlightItem[];
  /** "See all" link to the full list. */
  seeAll?: { label: string; href: string };
  /** Onboarding: the single primary action. */
  action?: { label: string; href: string };
};

export type EngagementCardStateLite = {
  cardKey: string;
  outcome: "dismissed" | "opted_out" | "acted";
  showCount: number;
  lastShownAt: Date | string | null;
};

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Days to wait before each showing of an onboarding/launch card. The array
 * length is the maximum number of showings. [0, 3, 7] = first deck, then ≥3
 * days later, then ≥7 days after that.
 */
export const ONBOARDING_SCHEDULES: Record<string, number[]> = {
  "onboarding:profile": [0, 3, 7],
  "onboarding:intro": [0, 3, 7],
  "onboarding:interests": [0, 14],
  "launch:help-buttons": [0, 7],
};

/** Onboarding keys in the order they're offered; the launch card comes after all of them. */
const ONBOARDING_ORDER = ["onboarding:profile", "onboarding:intro", "onboarding:interests", "launch:help-buttons"];

/** Days the launch card runs after SiteSettings.helpButtonsLaunchedAt. */
export const LAUNCH_WINDOW_DAYS = 60;

/** The launch card's key; clicking Need help? / Can help? anywhere ends it. */
export const LAUNCH_CARD_KEY = "launch:help-buttons";

/** The cardKey's type prefix (everything before the first ":"), the only part sent to analytics. */
export function cardKeyType(key: string): string {
  const index = key.indexOf(":");
  return index === -1 ? key : key.slice(0, index);
}

export function isRepeatingKind(kind: SpotlightCardKind): boolean {
  return kind === "onboarding" || kind === "launch";
}

/** True while an onboarding/launch card still has a showing left and its spacing has elapsed. */
export function isOnboardingDue(key: string, state: EngagementCardStateLite | undefined, now: Date): boolean {
  const schedule = ONBOARDING_SCHEDULES[key] ?? [0];
  if (!state) return true;
  // "acted" (the button was clicked) doesn't stop it: clicking without
  // finishing counts as one showing, and the card stops once its condition
  // is met (the server stops building it).
  if (state.outcome === "opted_out") return false;
  // The launch card is the exception: clicking Need help? / Can help? ends it.
  if (key === LAUNCH_CARD_KEY && state.outcome === "acted") return false;
  if (state.showCount >= schedule.length) return false;
  if (state.showCount === 0 || !state.lastShownAt) return true;
  const last = new Date(state.lastShownAt).getTime();
  return now.getTime() - last >= schedule[state.showCount] * DAY_MS;
}

/** True while an onboarding card could still show in some later deck (not opted out, showings left). */
function hasShowingsLeft(key: string, state: EngagementCardStateLite | undefined): boolean {
  const schedule = ONBOARDING_SCHEDULES[key] ?? [0];
  if (!state) return true;
  return state.outcome !== "opted_out" && state.showCount < schedule.length;
}

/**
 * Builds the deck from every card that currently applies:
 * 1. at most one onboarding/launch card, the first one due. The launch card
 *    waits while a welcome/intro card still has showings left, so a new
 *    member never gets those nudges back to back;
 * 2. then one card per discovery kind, in CONTENT_KIND_ORDER, skipping any
 *    card already seen (any state row at all) or with no items;
 * capped at DECK_MAX_CARDS. An empty result means no deck.
 */
export function selectDeck(
  candidates: SpotlightCard[],
  states: Map<string, EngagementCardStateLite>,
  now: Date,
  { includeSeen = false }: { includeSeen?: boolean } = {},
): SpotlightCard[] {
  const deck: SpotlightCard[] = [];

  const onboarding = candidates
    .filter((card) => isRepeatingKind(card.kind))
    .sort((a, b) => ONBOARDING_ORDER.indexOf(a.key) - ONBOARDING_ORDER.indexOf(b.key));
  const welcomePending = onboarding.some(
    (card) =>
      (card.key === "onboarding:profile" || card.key === "onboarding:intro") && hasShowingsLeft(card.key, states.get(card.key)),
  );
  const nudge = onboarding.find((card) => {
    if (card.kind === "launch" && welcomePending) return false;
    return isOnboardingDue(card.key, states.get(card.key), now);
  });
  if (nudge) deck.push(nudge);

  for (const kind of CONTENT_KIND_ORDER) {
    const card = candidates.find(
      (candidate) => candidate.kind === kind && candidate.items.length > 0 && (includeSeen || !states.has(candidate.key)),
    );
    if (card) deck.push(card);
  }

  return deck.slice(0, DECK_MAX_CARDS);
}

// --- Deck pacing -----------------------------------------------------------

/**
 * Days between decks. Normally one per local day; after 3 decks in a row
 * closed without tapping anything the gap becomes 2 days, after 6 it becomes
 * 4. Tapping anything resets the streak (lib/spotlight-server.ts).
 */
export function deckGapDays(ignoredStreak: number): number {
  if (ignoredStreak >= 6) return 4;
  if (ignoredStreak >= 3) return 2;
  return 1;
}

/** Days since an arbitrary epoch, by the date on the member's own clock. */
export function localDayNumber(date: Date): number {
  return Math.floor(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) / DAY_MS);
}

/**
 * Whether a deck may show now. Compares local calendar dates on the member's
 * device, so "once a day" follows their own day, not the server's UTC one.
 * lastShownAt is stored on the member's row, so this holds across devices.
 */
export function isDeckDue(lastShownAt: Date | string | null, ignoredStreak: number, now: Date): boolean {
  if (!lastShownAt) return true;
  const last = new Date(lastShownAt);
  if (Number.isNaN(last.getTime())) return true;
  return localDayNumber(now) - localDayNumber(last) >= deckGapDays(ignoredStreak);
}

/** The new ignored streak after a deck closes. */
export function nextIgnoredStreak(current: number, engaged: boolean): number {
  return engaged ? 0 : Math.min(current + 1, 1000);
}

// --- Trigger ---------------------------------------------------------------

/** The deck appears once the member has scrolled this many feed rows past the top of the screen... */
export const TRIGGER_ROWS = 8;
/** ...or has spent this long on the feed (while the tab is visible), whichever comes first. */
export const TRIGGER_DWELL_MS = 30_000;

/** sessionStorage flag: a deck was already shown during this visit. */
export const DECK_VISIT_STORAGE_KEY = "spotlight_shown";

/** The deck only appears on What's New's plain browse view: no search, no type filter. */
export function spotlightAllowed(query: string | null | undefined, typeFilter: string | null | undefined): boolean {
  return !query && !typeFilter;
}

/**
 * Whether the member has scrolled far enough: the TRIGGER_ROWS-th feed row's
 * top edge has moved above the top of the viewport.
 */
export function scrolledPastRows(rowTops: number[]): boolean {
  const row = rowTops[TRIGGER_ROWS - 1];
  return row !== undefined && row < 0;
}

// --- Swipe -----------------------------------------------------------------

/** A swipe past this share of the card's width/height, or a fast flick, counts. */
export const SWIPE_DISTANCE_RATIO = 0.25;
/** px per ms. */
export const SWIPE_FLICK_SPEED = 0.5;

/**
 * What a finished touch drag on the deck does. Sideways moves between cards
 * (left = next, right = previous); down closes the deck; anything shorter,
 * or upwards, springs back.
 */
export function deckSwipeOutcome(drag: {
  dx: number;
  dy: number;
  width: number;
  height: number;
  elapsedMs: number;
}): "next" | "prev" | "close" | "spring-back" {
  const { dx, dy, width, height } = drag;
  const speed = Math.hypot(dx, dy) / Math.max(1, drag.elapsedMs);
  const flick = speed > SWIPE_FLICK_SPEED;
  if (Math.abs(dx) >= Math.abs(dy)) {
    if (!(Math.abs(dx) > width * SWIPE_DISTANCE_RATIO || flick)) return "spring-back";
    return dx < 0 ? "next" : "prev";
  }
  if (dy > 0 && (dy > height * SWIPE_DISTANCE_RATIO || flick)) return "close";
  return "spring-back";
}

// --- Loading ---------------------------------------------------------------

/** What the What's New page needs to decide on and show a deck. */
export type SpotlightData = {
  /** The automatic deck: only cards the member hasn't seen yet. */
  cards: SpotlightCard[];
  /** The on-demand deck behind the ✨ button: the same, plus cards already seen. */
  manualCards: SpotlightCard[];
  /** The member's last deck, for the pacing check on their own clock. */
  lastShownAt: string | null;
  ignoredStreak: number;
  careerStage: string | null;
};

export const NO_SPOTLIGHT: SpotlightData = { cards: [], manualCards: [], lastShownAt: null, ignoredStreak: 0, careerStage: null };

/**
 * Runs the deck load, or returns no cards if it throws. The Spotlight is an
 * extra on top of the feed: a failing query must never take What's New down
 * with it, so the error is logged and the member just sees no deck.
 */
export async function loadSpotlightOrNone(
  load: () => Promise<SpotlightData>,
  log: (message: string, error: unknown) => void = console.error,
): Promise<SpotlightData> {
  try {
    return await load();
  } catch (error) {
    log("[spotlight] loading cards failed; showing none", error);
    return NO_SPOTLIGHT;
  }
}

/** What the member did with a card — see recordEngagementCardAction in lib/spotlight-server.ts. */
export type EngagementCardAction = "shown" | "seen" | "acted" | "opted_out";

// --- On demand (the ✨ button) ----------------------------------------------

/** The automatic deck minus anything already viewed this visit (e.g. from the ✨ button). */
export function autoDeckCards(cards: SpotlightCard[], viewed: ReadonlySet<string>): SpotlightCard[] {
  return cards.filter((card) => !viewed.has(card.key));
}

/** The ✨ button glows while the automatic deck still holds a card not viewed this visit. */
export function hasUnseenCard(cards: SpotlightCard[], viewed: ReadonlySet<string>): boolean {
  return autoDeckCards(cards, viewed).length > 0;
}

/** Whether there is anything to render at all: no cards in either deck means no button and no deck. */
export function hasSpotlight(data: SpotlightData): boolean {
  return data.cards.length > 0 || data.manualCards.length > 0;
}
