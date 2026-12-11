// Your Nasiha tiles (PRD §4.19, docs/community-engagement-revamp.md §3) —
// the pure, client-safe half: card shapes, the onboarding repeat schedule,
// and the rules that pick the one pop-up tile and the Your Nasiha list from
// the cards lib/engagement-cards-server.ts builds. No DB access here, so the
// selection rules can be unit-tested (engagement-cards.test.ts).

/**
 * waiting    — something is waiting on the member (hours to confirm, a meeting
 *              request, review volunteers). Stays in the list after it's been
 *              acted on, until the underlying item is resolved.
 * info       — an informational card (next event, someone could use your
 *              help, people to meet). Drops out of the list once acted on.
 * onboarding — welcome / introduce yourself / add your interests. Repeats on a
 *              spaced schedule; dismissing means "later", not "never".
 * launch     — the "New: Need help / Can help" tile. Like onboarding, but
 *              clicking either button ends it.
 */
export type EngagementCardKind = "waiting" | "info" | "onboarding" | "launch";

export type EngagementCard = {
  /** Stable key for dismiss/acted tracking, e.g. "meeting-request:{id}:{messageId}". */
  key: string;
  kind: EngagementCardKind;
  /** Lower wins. Ties break by sortAt, newest first. */
  priority: number;
  /** ISO time of the underlying item, for tie-breaking. */
  sortAt: string;
  /** Whether this card may pop up as the centered tile (else list only). */
  popup: boolean;
  title: string;
  /** At most three short lines of detail. */
  lines: string[];
  /** ISO instants shown under the lines, formatted in the viewer's own time zone. */
  times?: string[];
  timesLabel?: string;
  /** The single primary action. Null only for the launch tile, which shows the Need help? / Can help? buttons instead. */
  action: { label: string; href: string } | null;
};

export type EngagementCardStateLite = {
  cardKey: string;
  outcome: "dismissed" | "opted_out" | "acted";
  hiddenFromList: boolean;
  showCount: number;
  lastShownAt: Date | string | null;
};

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Days to wait before each showing of an onboarding/launch tile — the array
 * length is the maximum number of showings. [0, 3, 7] = first visit, then ≥3
 * days later, then ≥7 days after that (§3.3).
 */
export const ONBOARDING_SCHEDULES: Record<string, number[]> = {
  "onboarding:profile": [0, 3, 7],
  "onboarding:intro": [0, 3, 7],
  "onboarding:interests": [0, 14],
  "launch:help-buttons": [0, 7],
};

/** Days the launch tile runs after SiteSettings.helpButtonsLaunchedAt. */
export const LAUNCH_WINDOW_DAYS = 60;

/** The cardKey's type prefix (everything before the first ":"), the only part sent to analytics. */
export function cardKeyType(key: string): string {
  const index = key.indexOf(":");
  return index === -1 ? key : key.slice(0, index);
}

function isRepeating(card: EngagementCard): boolean {
  return card.kind === "onboarding" || card.kind === "launch";
}

/** True while an onboarding/launch tile still has a showing left and its spacing has elapsed. */
export function isOnboardingDue(key: string, state: EngagementCardStateLite | undefined, now: Date): boolean {
  const schedule = ONBOARDING_SCHEDULES[key] ?? [0];
  if (!state) return true;
  if (state.outcome === "opted_out") return false;
  if (state.showCount >= schedule.length) return false;
  if (state.showCount === 0 || !state.lastShownAt) return true;
  const last = new Date(state.lastShownAt).getTime();
  return now.getTime() - last >= schedule[state.showCount] * DAY_MS;
}

/** True while an onboarding tile could still pop up at some later visit (not opted out, showings left). */
function hasShowingsLeft(key: string, state: EngagementCardStateLite | undefined): boolean {
  const schedule = ONBOARDING_SCHEDULES[key] ?? [0];
  if (!state) return true;
  return state.outcome !== "opted_out" && state.showCount < schedule.length;
}

function compareCards(a: EngagementCard, b: EngagementCard): number {
  if (a.priority !== b.priority) return a.priority - b.priority;
  return b.sortAt.localeCompare(a.sortAt);
}

/**
 * Every card the Your Nasiha list shows, in order: pending onboarding tiles
 * first (§3.3, "new members see their pending onboarding tile at the top"),
 * then everything else by priority. Excludes cards hidden from the list,
 * opted out of, acted-on informational cards, and a launch tile whose button
 * was already clicked.
 */
export function selectListCards(
  cards: EngagementCard[],
  states: Map<string, EngagementCardStateLite>,
): EngagementCard[] {
  const visible = cards.filter((card) => {
    const state = states.get(card.key);
    if (!state) return true;
    if (state.hiddenFromList || state.outcome === "opted_out") return false;
    if (state.outcome === "acted" && (card.kind === "info" || card.kind === "launch")) return false;
    return true;
  });
  const onboarding = visible.filter((card) => card.kind === "onboarding").sort(compareCards);
  const rest = visible.filter((card) => card.kind !== "onboarding").sort(compareCards);
  return [...onboarding, ...rest];
}

/**
 * The one card allowed to pop up this visit, or null. Event cards pop up only
 * if they've never been dismissed or acted on (any row at all blocks them);
 * onboarding/launch tiles follow their spaced schedule. The launch tile waits
 * while a welcome/intro tile still has showings left, so a new member never
 * gets onboarding tiles back to back.
 */
export function selectPopupCard(
  listCards: EngagementCard[],
  states: Map<string, EngagementCardStateLite>,
  now: Date,
): EngagementCard | null {
  const onboardingPending = listCards.some(
    (card) => card.kind === "onboarding" && card.popup && hasShowingsLeft(card.key, states.get(card.key)),
  );
  const candidates = listCards.filter((card) => {
    if (!card.popup) return false;
    const state = states.get(card.key);
    if (!isRepeating(card)) return !state;
    if (card.kind === "launch" && onboardingPending) return false;
    return isOnboardingDue(card.key, state, now);
  });
  return candidates.sort(compareCards)[0] ?? null;
}

/** What the member did with a card — see recordEngagementCardAction in lib/engagement-cards-server.ts. */
export type EngagementCardAction = "shown" | "dismissed" | "hidden" | "acted" | "opted_out";

/** The launch tile's key; clicking Need help? / Can help? anywhere ends it. */
export const LAUNCH_CARD_KEY = "launch:help-buttons";

// --- Device-side limits (client) -------------------------------------------

/** sessionStorage flag: a tile was already shown during this visit. */
export const TILE_VISIT_STORAGE_KEY = "your_nasiha_tile_shown";
/** Cookie holding "<YYYY-MM-DD>:<n>" — tiles shown today, by the member's local date. */
export const TILE_DAILY_COOKIE = "your_nasiha_shown";
export const TILE_DAILY_CAP = 3;

export function localDateStamp(now: Date): string {
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, "0");
  const d = String(now.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

/**
 * The per-device limits (one tile per visit, at most TILE_DAILY_CAP a day by
 * local date): whether a tile may show now and, if so, the cookie value that
 * records it.
 */
export function claimTileSlotDecision(
  alreadyShownThisVisit: boolean,
  dailyCookie: string | null | undefined,
  today: string,
): { show: false } | { show: true; cookieValue: string } {
  if (alreadyShownThisVisit) return { show: false };
  const shownToday = parseDailyCount(dailyCookie, today);
  if (shownToday >= TILE_DAILY_CAP) return { show: false };
  return { show: true, cookieValue: `${today}:${shownToday + 1}` };
}

/** The tile pops up only on What's New's plain browse view: no search, no type filter. */
export function yourNasihaTileAllowed(query: string | null | undefined, typeFilter: string | null | undefined): boolean {
  return !query && !typeFilter;
}

/** A swipe past this share of the tile's width/height, or a fast flick, dismisses it. */
export const SWIPE_DISTANCE_RATIO = 0.3;
/** px per ms. */
export const SWIPE_FLICK_SPEED = 0.6;

/** What a finished touch drag on the tile does: fly off and dismiss, or spring back. Works in any direction. */
export function swipeOutcome(drag: { dx: number; dy: number; width: number; height: number; elapsedMs: number }): "dismiss" | "spring-back" {
  const { dx, dy, width, height } = drag;
  const speed = Math.hypot(dx, dy) / Math.max(1, drag.elapsedMs);
  const farEnough = Math.abs(dx) > width * SWIPE_DISTANCE_RATIO || Math.abs(dy) > height * SWIPE_DISTANCE_RATIO;
  return farEnough || speed > SWIPE_FLICK_SPEED ? "dismiss" : "spring-back";
}

/** How many tiles the cookie says were shown today (0 when the cookie is from another day or malformed). */
export function parseDailyCount(cookieValue: string | undefined | null, today: string): number {
  if (!cookieValue) return 0;
  const [date, count] = cookieValue.split(":");
  if (date !== today) return 0;
  const n = Number.parseInt(count ?? "", 10);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

// --- Need help? / Can help? ------------------------------------------------

export type HelpMode = "need" | "can";

export type HelpChoice = { label: string; description: string; href: string };

/**
 * Phase 1 destinations (§3.4) — existing routes, so the buttons work before
 * Knowledge Exchange exists. Phase 2 retargets these to /exchange.
 */
export function helpChoices(mode: HelpMode, interestAreas: string[]): HelpChoice[] {
  const interest = interestAreas.length > 0 ? `&interest=${encodeURIComponent(interestAreas.join(","))}` : "";
  if (mode === "need") {
    return [
      { label: "Find a mentor", description: "Members in your fields who are open to mentoring", href: `/members?openTo=mentoring${interest}` },
      { label: "Request a peer review", description: "Get feedback on a draft, talk or project", href: "/review-feedback/new" },
      { label: "Request a 1-1 meeting", description: "Ask a specific member for time", href: "/inbox/new?mode=meeting" },
      { label: "Ask the community", description: "Post in the Need help forum", href: "/post/new?forum=need-help" },
    ];
  }
  return [
    { label: "Open review calls", description: "Members asking for reviewers", href: "/review-feedback?tab=seeking" },
    { label: "Members looking for guidance", description: "Members open to being mentored", href: `/members?openTo=being_mentored${interest}` },
    { label: "Let members know you can help", description: "Mark yourself open to mentoring on your profile", href: "/profile#open-to" },
  ];
}

/** Which of Need help? / Can help? is styled as primary, by career stage (null counts as early career). */
export function primaryHelpMode(careerStage: string | null | undefined): HelpMode {
  return careerStage === "expert" ? "can" : "need";
}

/** What the What's New page needs from the card engine. */
export type YourNasihaCardsResult = { listCards: EngagementCard[]; popupCard: EngagementCard | null };

/**
 * Runs the card load, or returns no cards if it throws. Your Nasiha is an
 * extra on top of the feed: a failing card query (or visit stamp) must never
 * take What's New down with it, so the error is logged and the member just
 * sees no tile and an empty list.
 */
export async function loadCardsOrNone(
  load: () => Promise<YourNasihaCardsResult>,
  log: (message: string, error: unknown) => void = console.error,
): Promise<YourNasihaCardsResult> {
  try {
    return await load();
  } catch (error) {
    log("[your-nasiha] loading cards failed; showing none", error);
    return { listCards: [], popupCard: null };
  }
}
