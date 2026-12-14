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
 * help        — members looking for help in your field (help requests,
 *               open review calls).
 * unanswered  — forum questions in your field with no replies yet.
 * people      — members who share your interests or expertise.
 * new-members — members who joined recently and share your interests.
 */
import { reminderStateOf, type ReminderSession } from "./session-reminders.ts";

export type SpotlightCardKind = "onboarding" | "launch" | "help" | "unanswered" | "people" | "new-members";

/** Discovery kinds, in the order they fill the deck after any onboarding/launch card. */
export const CONTENT_KIND_ORDER: SpotlightCardKind[] = ["help", "unanswered", "people", "new-members"];

/** At most this many cards in one deck. */
export const DECK_MAX_CARDS = 4;
/** At most this many items (people or threads) listed on one card. */
export const CARD_MAX_ITEMS = 3;
/** At most this many members to step through on one people card. */
export const CARD_MAX_PEOPLE = 5;
/** At most this many items or members on one Spotlight tab rail (1.13). */
export const RAIL_MAX_ITEMS = 12;

export type SpotlightItem = {
  id: string;
  title: string;
  subtitle?: string;
  href: string;
  /** The item's own button on a Spotlight tab rail card, e.g. "Offer help", "Volunteer to review", "Reply". */
  actionLabel?: string;
  /** Who asked (help requests, review calls, questions), for the All feed's summary row (1.16). */
  author?: { name: string; avatarUrl: string | null };
};

/**
 * One member on a people or new-members card, shown one at a time: avatar,
 * name, location and what they share with the viewer.
 */
export type SpotlightPerson = {
  id: string;
  name: string;
  /** Profile photo URL, or null for the initials fallback. */
  avatarUrl: string | null;
  /** "City, Country", either part, or null when neither is set. */
  location: string | null;
  sharedInterests: string[];
  sharedExpertise: string[];
  /**
   * Everything the member is open to (Profile.openTo, profile wording), the one that matches
   * the viewer first with `match` set (mentoring others for non-experts, being mentored for experts).
   */
  openTo: { label: string; match: boolean }[];
  /**
   * Set when the viewer already has an Inbox conversation with this member:
   * the card offers "See last message" (this link) instead of "Send a
   * hello".
   */
  conversationHref?: string;
  /** Their member profile page. */
  profileHref: string;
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
  /** People and new-members cards: the members to step through, one at a time. */
  people?: SpotlightPerson[];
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

// --- Conversation (1.12) -----------------------------------------------------


/** Where the deck is: which card, and which member on a people card. */
/**
 * One step forward or back between cards (members of a people card are
 * browsed in their own carousel). "done" past the last card; null before the first.
 */
export function deckStep(count: number, index: number, step: 1 | -1): number | "done" | null {
  const next = index + step;
  if (next < 0) return null;
  if (next >= count) return "done";
  return next;
}

/** "a", "a and b", "a, b and c". */
export function listPhrase(items: string[]): string {
  if (items.length <= 1) return items[0] ?? "";
  return `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`;
}

/**
 * The one-tap "Send a hello" Inbox message. Names the sender and up to
 * three things the two members share.
 */
export function introductionMessage(input: {
  senderName: string;
  recipientName: string;
  shared: string[];
}): { subject: string; body: string } {
  const first = input.recipientName.trim().split(/\s+/)[0] || "there";
  const shared = input.shared.slice(0, 3);
  const what = shared.length > 0 ? `we share an interest in ${listPhrase(shared)}` : "we have similar interest areas";
  return {
    subject: "Hello from a fellow NASIHA member",
    body: `Hi ${first}, I'm ${input.senderName.trim() || "a fellow member"} and ${what}. Nice to see you in the community!`,
  };
}

export const MAX_INTRODUCTIONS_PER_HOUR = 10;

/**
 * Whether an event or meeting the member's reminders cover is live right now
 * (host started it, or its scheduled start has passed and it hasn't ended).
 * The automatic Spotlight holds while one is, so it never covers a "Join now"
 * notice; the ✨ button still opens it on demand (§4.19).
 */
export function eventIsLive(sessions: readonly ReminderSession[], now: number): boolean {
  return sessions.some((session) => reminderStateOf(session, now) === "live");
}

// --- Spotlight tab (1.13) ---------------------------------------------------

/** The Spotlight tab's rails, plus the viewer's career stage (for analytics only). */
export type SpotlightRailsData = { rails: SpotlightCard[]; careerStage: string | null };

/** The kinds that get a rail on the Spotlight tab, in rail order. */
export const RAIL_KINDS: SpotlightCardKind[] = CONTENT_KIND_ORDER;

/**
 * Each rail's anchor on /whats-new?view=spotlight: #help, #unanswered,
 * #people, #new-members scroll to that rail.
 */
export const RAIL_ANCHORS: Record<string, string> = {
  help: "help",
  unanswered: "unanswered",
  people: "people",
  "new-members": "new-members",
};

/**
 * The rails to show: discovery cards only (never onboarding or launch), only
 * those with at least one item or member, at most one per kind, in rail order.
 */
export function spotlightRails(cards: SpotlightCard[]): SpotlightCard[] {
  return RAIL_KINDS.flatMap((kind) => {
    const card = cards.find((candidate) => candidate.kind === kind);
    if (!card) return [];
    const count = card.people?.length ?? card.items.length;
    return count > 0 ? [card] : [];
  });
}

/** The rail kind a URL hash names (#help, #people…), or null. */
export function railFromHash(hash: string | null | undefined): SpotlightCardKind | null {
  const id = (hash ?? "").replace(/^#/, "");
  const kind = RAIL_KINDS.find((candidate) => RAIL_ANCHORS[candidate] === id);
  return kind ?? null;
}

/** What's New's panes: All, Following (only for members who follow someone), Spotlight. */
export type WhatsNewPaneId = "all" | "following" | "spotlight";

export function whatsNewPaneIds(followsSomeone: boolean): WhatsNewPaneId[] {
  return followsSomeone ? ["all", "following", "spotlight"] : ["all", "spotlight"];
}

/** The pane What's New opens on: ?view=spotlight or ?view=following (when shown), else All. */
export function whatsNewInitialPane(view: string | null | undefined, followsSomeone: boolean): WhatsNewPaneId {
  const panes = whatsNewPaneIds(followsSomeone);
  return panes.find((pane) => pane === view && pane !== "all") ?? "all";
}

/** The label on a people rail's hello button: New here says "Welcome them". */
export function helloLabel(kind: SpotlightCardKind): string {
  return kind === "new-members" ? "Welcome them" : "Send a hello";
}

// --- New since last visit (1.15) --------------------------------------------

/** The kinds counted for the "new" dot and the All feed's summary row, in rail order. */
export type SpotlightRailKind = "help" | "unanswered" | "people" | "new-members";

/** New items per rail kind, plus their total. */
export type SpotlightNewCounts = Record<SpotlightRailKind, number> & { total: number };

/** One item on screen in a rail, as stored in the member's seen list. */
export type SpotlightSeenRef = { kind: SpotlightRailKind; id: string };

/** A rail item's key in the member's seen set. */
export function seenItemKey(kind: string, id: string): string {
  return `${kind}:${id}`;
}

/**
 * Everything a rail shows that can be "new": its threads, or for people
 * rails its members, leaving out anyone the viewer is already talking to
 * (there's nothing new to do there).
 */
export function railItemRefs(rails: SpotlightCard[]): SpotlightSeenRef[] {
  return rails.flatMap((card) => {
    if (!(RAIL_KINDS as string[]).includes(card.kind)) return [];
    const kind = card.kind as SpotlightRailKind;
    if (card.people) return card.people.filter((person) => !person.conversationHref).map((person) => ({ kind, id: person.id }));
    return card.items.map((item) => ({ kind, id: item.id }));
  });
}

/**
 * The rail items the member hasn't had on screen yet, per kind, in rail
 * order. Built from the rails, so it only ever holds what the member may see.
 */
export function spotlightNewItems(rails: SpotlightCard[], seen: ReadonlySet<string>): SpotlightSeenRef[] {
  return railItemRefs(rails).filter((ref) => !seen.has(seenItemKey(ref.kind, ref.id)));
}

export function spotlightNewCounts(rails: SpotlightCard[], seen: ReadonlySet<string>): SpotlightNewCounts {
  const counts: SpotlightNewCounts = { help: 0, unanswered: 0, people: 0, "new-members": 0, total: 0 };
  for (const ref of spotlightNewItems(rails, seen)) {
    counts[ref.kind] += 1;
    counts.total += 1;
  }
  return counts;
}

/** The pill's dot: on only when something is new. Null (couldn't load) means no dot. */
export function showSpotlightDot(counts: Pick<SpotlightNewCounts, "total"> | null | undefined): boolean {
  return !!counts && counts.total > 0;
}

/** How long a seen row lasts without being on screen again before it's pruned. */
export const SEEN_ITEM_TTL_DAYS = 90;

// --- Spotlight summary row in the All feed (1.16) ---------------------------

/** One face in the summary row's avatar stack. */
export type SummaryAvatar = { name: string; avatarUrl: string | null };

/** What the All feed's summary row shows: new counts, the most relevant new item, a few faces. */
export type SpotlightSummary = {
  counts: SpotlightNewCounts;
  /** The single most relevant new item, in words. Null when nothing is new. */
  top: { kind: SpotlightRailKind; title: string; byline: string | null; href: string } | null;
  /** Up to SUMMARY_MAX_AVATARS faces: new members first, then who asked the new items. */
  avatars: SummaryAvatar[];
  /** The dismiss key: it names the counts and which items are new, so anything new brings the row back. */
  key: string;
  /** The member dismissed the row for exactly these counts (on any device). */
  dismissed: boolean;
};

export const SUMMARY_MAX_AVATARS = 3;
/** The row goes after about this many All feed items (or after the last, if there are fewer). */
export const SUMMARY_AFTER_ITEMS = 5;

/**
 * The summary row's dismiss key, e.g. "spotlight-summary:3-2-4-2-k1x9q":
 * the counts (help, unanswered, people, new-members) plus a short hash of
 * which items are new. Rails are capped, so a new item can replace an old one
 * without changing a count; the hash still changes, and the row comes back.
 */
export function summaryKey(counts: SpotlightNewCounts, newRefs: SpotlightSeenRef[]): string {
  let hash = 2166136261;
  for (const key of newRefs.map((ref) => seenItemKey(ref.kind, ref.id)).sort()) {
    for (const char of `${key}|`) {
      hash ^= char.charCodeAt(0);
      hash = Math.imul(hash, 16777619);
    }
  }
  return `spotlight-summary:${counts.help}-${counts.unanswered}-${counts.people}-${counts["new-members"]}-${(hash >>> 0).toString(36)}`;
}

/** Which new item the row names first: someone asking for help, then an unanswered question, then new members, then shared interests. */
const SUMMARY_TOP_ORDER: SpotlightRailKind[] = ["help", "unanswered", "new-members", "people"];

/**
 * The summary row's content from the member's rails and the new items in
 * them (spotlightNewItems): the most relevant new item and a few faces.
 */
export function summaryContent(
  rails: SpotlightCard[],
  newRefs: SpotlightSeenRef[],
): Pick<SpotlightSummary, "top" | "avatars"> {
  const isNew = new Set(newRefs.map((ref) => seenItemKey(ref.kind, ref.id)));
  const railOf = (kind: SpotlightRailKind) => rails.find((card) => card.kind === kind);

  let top: SpotlightSummary["top"] = null;
  for (const kind of SUMMARY_TOP_ORDER) {
    const card = railOf(kind);
    if (!card) continue;
    if (card.people) {
      const person = card.people.find((candidate) => isNew.has(seenItemKey(kind, candidate.id)));
      if (person) {
        top = {
          kind,
          title: person.name,
          byline: kind === "new-members" ? "just joined and shares your interests" : "shares your interests",
          href: person.profileHref,
        };
        break;
      }
      continue;
    }
    const item = card.items.find((candidate) => isNew.has(seenItemKey(kind, candidate.id)));
    if (item) {
      top = {
        kind,
        title: item.title,
        byline: item.author ? (kind === "help" ? `${item.author.name} is asking for help` : `asked by ${item.author.name}`) : null,
        href: item.href,
      };
      break;
    }
  }

  const avatars: SummaryAvatar[] = [];
  const seenNames = new Set<string>();
  const add = (face: SummaryAvatar) => {
    if (avatars.length >= SUMMARY_MAX_AVATARS || seenNames.has(face.name)) return;
    seenNames.add(face.name);
    avatars.push(face);
  };
  for (const kind of ["new-members", "people"] as const) {
    for (const person of railOf(kind)?.people ?? []) {
      if (isNew.has(seenItemKey(kind, person.id))) add({ name: person.name, avatarUrl: person.avatarUrl });
    }
  }
  for (const kind of ["help", "unanswered"] as const) {
    for (const item of railOf(kind)?.items ?? []) {
      if (item.author && isNew.has(seenItemKey(kind, item.id))) add(item.author);
    }
  }
  return { top, avatars };
}

const CHIP_LABELS: Record<SpotlightRailKind, (count: number) => string> = {
  help: (count) => `${count} need help`,
  unanswered: (count) => `${count} unanswered`,
  people: (count) => `${count} share your interests`,
  "new-members": (count) => `${count} new`,
};

/** One chip per kind with new items, in rail order; each opens the Spotlight pane at its rail. */
export function summaryChips(counts: SpotlightNewCounts): { kind: SpotlightRailKind; label: string; href: string }[] {
  return (RAIL_KINDS as SpotlightRailKind[])
    .filter((kind) => counts[kind] > 0)
    .map((kind) => ({ kind, label: CHIP_LABELS[kind](counts[kind]), href: `/whats-new?view=spotlight#${RAIL_ANCHORS[kind]}` }));
}

/**
 * Whether the All feed has a place for the summary row: only the plain
 * browse view, never during a search or with a type filter on (the same rule
 * as the This-week strip).
 */
export function summaryRowAllowed(q: string | null | undefined, activeType: string | null | undefined): boolean {
  return !q && !activeType;
}

/**
 * Whether the row shows: only with something new, and not after the member
 * dismissed these counts. Null (couldn't load) means no row.
 */
export function showSpotlightSummary(summary: SpotlightSummary | null | undefined): boolean {
  return !!summary && summary.counts.total > 0 && !summary.dismissed;
}

/** Where the row goes in the feed: after the 5th item, or after the last when there are fewer. */
export function summaryRowIndex(itemCount: number): number {
  return Math.min(SUMMARY_AFTER_ITEMS, itemCount);
}
