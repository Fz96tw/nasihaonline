// Spotlight (PRD §4.19, docs/community-engagement-revamp.md §3): the pure,
// client-safe half. Card shapes, the inline onboarding/launch nudge and its
// repeat schedule, the Spotlight tab's rails, new counts and summary row. No
// DB access here, so all of it can be unit-tested (spotlight.test.ts).
//
// The Spotlight is discovery content. It never carries anything the bell
// already notifies (meeting requests, Knowledge Hours to confirm, review
// volunteers), and no "event starting soon" card either, since the This week
// strip covers that.

import type { Tier } from "@/lib/generated/prisma/enums";

/**
 * onboarding  — welcome / introduce yourself / add your interests. Repeats on
 *               a spaced schedule; dismissing means "later", not "never".
 * launch      — the "New: Need help / Can help" card. Like onboarding, but
 *               clicking either button ends it.
 * help        — members looking for help in your field (help requests,
 *               open review calls).
 * unanswered  — forum questions in your field with no replies yet.
 * people      — members who share your interests or expertise (mentors are
 *               listed under mentors instead).
 * mentors     — members open to mentoring others, whether or not they share
 *               your interests (2026-12-23).
 * new-members — members who first signed in recently, whether or not they share your interests.
 */
export type SpotlightCardKind = "onboarding" | "launch" | "help" | "unanswered" | "people" | "mentors" | "new-members";

/** Discovery kinds, in rail order. */
export const CONTENT_KIND_ORDER: SpotlightCardKind[] = ["help", "unanswered", "people", "mentors", "new-members"];
/** At most this many items (people or threads) listed on one card. */
export const CARD_MAX_ITEMS = 3;
/** At most this many members to step through on one people card. */
export const CARD_MAX_PEOPLE = 5;
/** At most this many items or members on screen in one Spotlight tab rail (1.13); the unanswered rail can show more on request (1.21). */
export const RAIL_MAX_ITEMS = 12;
/** The unanswered rail sends up to this many questions; the ones past RAIL_MAX_ITEMS appear on "Show N more questions" (1.21). */
export const RAIL_UNANSWERED_MAX_ITEMS = 50;
/** Discovery items stay "recent" for this many days (help and unanswered rails; 14 until 1.21). */
export const DISCOVERY_WINDOW_DAYS = 60;
/** Where "Ask your own question" goes when the unanswered rail has nothing more to show (1.21). */
export const ASK_QUESTION_HREF = "/post/new";
/** A quiet window is topped up with older, still-open items to this many (1.17). */
export const DISCOVERY_MIN_ITEMS = 10;

/**
 * The help and unanswered rails' window (1.17): every item from the last
 * DISCOVERY_WINDOW_DAYS, and when that's fewer than DISCOVERY_MIN_ITEMS, older
 * ones (newest first) until there are that many. `items` must already be
 * filtered to what the member may see and sorted newest first.
 */
export function withinDiscoveryWindow<T extends { at: number }>(items: T[], now: number): T[] {
  const since = now - DISCOVERY_WINDOW_DAYS * 24 * 60 * 60 * 1000;
  const recent = items.filter((item) => item.at >= since).length;
  return items.slice(0, Math.max(recent, DISCOVERY_MIN_ITEMS));
}

/**
 * The help and unanswered rails' order (1.18): items in the member's field
 * first, then every other one, each group newest first and each kept to its
 * own discovery window (withinDiscoveryWindow), so a member with no matching
 * field still sees everything open.
 */
export function fieldFirst<T extends { at: number; inField?: boolean }>(items: T[], now: number): T[] {
  const newest = [...items].sort((a, b) => b.at - a.at);
  return [
    ...withinDiscoveryWindow(newest.filter((item) => item.inField), now),
    ...withinDiscoveryWindow(newest.filter((item) => !item.inField), now),
  ];
}

/** The help rail's line under "Can you help?": only says "in your field" about items that are (1.18). */
export function helpRailTitle(total: number, inField: number): string {
  if (total === 1) {
    return inField === 1
      ? "Someone in your field could use a hand. Do you know the answer?"
      : "Someone could use a hand. Do you know the answer?";
  }
  if (inField === total) return `${total} members in your field could use a hand. Can you help one of them?`;
  if (inField === 0) return `${total} members could use a hand. Can you help one of them?`;
  return `${total} members could use a hand, ${inField} in your field. Can you help one of them?`;
}

/** At most this many people besides the asker may have posted in a "Waiting to hear from you" thread (1.22). */
export const MAX_OTHER_PARTICIPANTS = 2;

/**
 * The "Waiting to hear from you" order (1.22): threads nobody but the asker has
 * posted in first, then those with 1–MAX_OTHER_PARTICIPANTS other people; each
 * group puts the member's field first and keeps its window (fieldFirst).
 */
export function waitingFirst<T extends { at: number; inField?: boolean; others: number }>(items: T[], now: number): T[] {
  return [...fieldFirst(items.filter((item) => item.others === 0), now), ...fieldFirst(items.filter((item) => item.others > 0), now)];
}

/** The unanswered rail's line under "Waiting to hear from you" (1.18; "conversations … waiting for a reply" since 1.22), worded like helpRailTitle. */
export function unansweredRailTitle(total: number, inField: number): string {
  if (total === 1) {
    return inField === 1 ? "This conversation in your field is waiting for a reply." : "This conversation is waiting for a reply.";
  }
  if (inField === total) return `${total} conversations in your field are waiting for a reply.`;
  if (inField === 0) return `${total} conversations are waiting for a reply.`;
  return `${total} conversations are waiting for a reply, ${inField} in your field.`;
}

export type SpotlightItem = {
  id: string;
  title: string;
  subtitle?: string;
  href: string;
  /** The item's own button on a Spotlight tab rail card, e.g. "Offer help", "Volunteer to review", "Reply". */
  actionLabel?: string;
  /** Who asked (help requests, review calls, questions), for the All feed's summary row (1.16) and the row's tier badge. */
  author?: { id?: string; name: string; avatarUrl: string | null; tier?: Tier | null };
  /** In the member's field (help and unanswered rails, 1.18): these come first, and the subtitle names the field. */
  inField?: boolean;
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
  /** Membership level, shown as a badge beside the name. */
  tier?: Tier | null;
  /** "City, Country", either part, or null when neither is set. */
  location: string | null;
  sharedInterests: string[];
  sharedExpertise: string[];
  /** New members only: their interests and expertise the viewer doesn't share, after the shared ones (6 pills at most in all). */
  otherInterests?: string[];
  otherExpertise?: string[];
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
 * length is the maximum number of showings. [0, 3, 7] = first showing, then ≥3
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

/** True while an onboarding card could still show later (not opted out, showings left). */
function hasShowingsLeft(key: string, state: EngagementCardStateLite | undefined): boolean {
  const schedule = ONBOARDING_SCHEDULES[key] ?? [0];
  if (!state) return true;
  return state.outcome !== "opted_out" && state.showCount < schedule.length;
}

/**
 * The onboarding or launch card to show inline at the top of the All feed
 * (1.14), or null: the first one due, in ONBOARDING_ORDER. The launch card
 * waits while a welcome/intro card still has showings left, so a new member
 * never gets those nudges back to back. Discovery cards are never nudges.
 */
export function selectNudge(
  candidates: SpotlightCard[],
  states: Map<string, EngagementCardStateLite>,
  now: Date,
): SpotlightCard | null {
  const onboarding = candidates
    .filter((card) => isRepeatingKind(card.kind))
    .sort((a, b) => ONBOARDING_ORDER.indexOf(a.key) - ONBOARDING_ORDER.indexOf(b.key));
  const welcomePending = onboarding.some(
    (card) =>
      (card.key === "onboarding:profile" || card.key === "onboarding:intro") && hasShowingsLeft(card.key, states.get(card.key)),
  );
  return (
    onboarding.find((card) => {
      if (card.kind === "launch" && welcomePending) return false;
      return isOnboardingDue(card.key, states.get(card.key), now);
    }) ?? null
  );
}

// --- Loading ---------------------------------------------------------------

/** The inline nudge for What's New's All feed, plus the career stage (for analytics only). */
export type SpotlightNudgeData = { card: SpotlightCard | null; careerStage: string | null };

export const NO_NUDGE: SpotlightNudgeData = { card: null, careerStage: null };

/**
 * Runs the nudge load, or returns no card if it throws. The nudge is an extra
 * on top of the feed: a failing query must never take What's New down with
 * it, so the error is logged and the member just sees no card.
 */
export async function loadNudgeOrNone(
  load: () => Promise<SpotlightNudgeData>,
  log: (message: string, error: unknown) => void = console.error,
): Promise<SpotlightNudgeData> {
  try {
    return await load();
  } catch (error) {
    log("[spotlight] loading the onboarding card failed; showing none", error);
    return NO_NUDGE;
  }
}

/** What the member did with a card — see recordEngagementCardAction in lib/spotlight-server.ts. */
export type EngagementCardAction = "shown" | "seen" | "acted" | "opted_out";

// --- Conversation (1.12) -----------------------------------------------------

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
  /** A new member (Greet new members): with nothing shared, a plain welcome instead of a claim about interests. */
  newMember?: boolean;
  /** Mentors available: asking a member open to mentoring about it, shared interests or not. */
  mentoring?: boolean;
}): { subject: string; body: string } {
  const first = input.recipientName.trim().split(/\s+/)[0] || "there";
  const shared = input.shared.slice(0, 3);
  const sender = input.senderName.trim() || "a fellow member";
  if (input.mentoring) {
    const common = shared.length > 0 ? ` and that we share an interest in ${listPhrase(shared)}` : "";
    return {
      subject: "Mentoring",
      body: `Hi ${first}, I'm ${sender}. I saw you're open to mentoring${common}. Would you be up for a chat about it?`,
    };
  }
  if (shared.length === 0 && input.newMember) {
    return {
      subject: "Welcome to NASIHA",
      body: `Hi ${first}, I'm ${sender}. Welcome to NASIHA! Nice to see you in the community.`,
    };
  }
  const what = shared.length > 0 ? `we share an interest in ${listPhrase(shared)}` : "we have similar interest areas";
  return {
    subject: "Hello from a fellow NASIHA member",
    body: `Hi ${first}, I'm ${input.senderName.trim() || "a fellow member"} and ${what}. Nice to see you in the community!`,
  };
}

export const MAX_INTRODUCTIONS_PER_HOUR = 10;

// --- Spotlight tab (1.13) ---------------------------------------------------

/** The Spotlight tab's rails, plus the viewer's career stage (for analytics only). */
export type SpotlightRailsData = {
  rails: SpotlightCard[];
  careerStage: string | null;
  /** The reading member's first name, for headings addressed to them; null when they have no name. */
  firstName: string | null;
};

/** A member's first name, or null when they have none. */
export function firstNameOf(name: string | null | undefined): string | null {
  return name?.trim().split(/\s+/)[0] || null;
}

/**
 * A rail's heading addressed to the member reading it: "Start a conversation,
 * Sara". Help reads "Sara, members need your help" instead of
 * "Can you help, Sara?", which would echo the "Can you help?" in every
 * bubble under it. The plain heading when we don't know their name.
 */
export function personalHeading(kind: SpotlightCardKind, eyebrow: string, firstName: string | null): string {
  if (!firstName) return eyebrow;
  if (kind === "help") return `${firstName}, members need your help`;
  const [, text, end] = eyebrow.match(/^(.*?)([?!.]?)$/)!;
  return `${text}, ${firstName}${end}`;
}

/**
 * What a member on a people rail says in their speech bubble: what they
 * actually share with the reader. One or two things are named (shared
 * interests first, then expertise, as the pills under it are ordered; "like"
 * only when they're all interests, since "we both like Surgery" reads oddly);
 * three or more are counted, since the pills already list them. New members
 * say they just joined first, and mentors that they're happy to mentor. Nothing shared: the section's plain line.
 */
export function personBubbleLine(kind: "people" | "mentors" | "new-members", person: Pick<SpotlightPerson, "sharedInterests" | "sharedExpertise">): string {
  const shared = [...person.sharedInterests, ...person.sharedExpertise];
  const verb = person.sharedExpertise.length === 0 ? "We both like" : "We're both into";
  const inCommon =
    shared.length === 0
      ? null
      : shared.length === 1
        ? `${verb} ${shared[0]}!`
        : shared.length === 2
          ? `${verb} ${shared[0]} and ${shared[1]}!`
          : `We have ${shared.length} things in common!`;
  if (kind === "new-members") return inCommon ? `Hi, I just joined! ${inCommon.replace(/!$/, ".")}` : "Hi, I just joined!";
  if (kind === "mentors") return inCommon ? `I'm happy to mentor! ${inCommon.replace(/!$/, ".")}` : "I'm happy to mentor!";
  return inCommon ?? "We like the same things!";
}

/** The kinds that get a rail on the Spotlight tab, in rail order. */
export const RAIL_KINDS: SpotlightCardKind[] = CONTENT_KIND_ORDER;

/**
 * Each rail's anchor on /whats-new?view=spotlight: #help, #unanswered,
 * #people, #mentors, #new-members scroll to that rail.
 */
export const RAIL_ANCHORS: Record<string, string> = {
  help: "help",
  unanswered: "unanswered",
  people: "people",
  mentors: "mentors",
  "new-members": "new-members",
};

/**
 * A rail as it's on screen (1.21): its first RAIL_MAX_ITEMS items or members,
 * or all of them once the member chose "Show N more questions".
 */
export function railOnScreen(card: SpotlightCard, expanded = false): SpotlightCard {
  if (expanded) return card;
  return {
    ...card,
    items: card.items.slice(0, RAIL_MAX_ITEMS),
    ...(card.people ? { people: card.people.slice(0, RAIL_MAX_ITEMS) } : {}),
  };
}

/** The last row of a rail (1.21): show the rest in place, say it's all there, or the card's own See all link. */
export type RailFooter =
  | { kind: "more"; label: string; count: number }
  | { kind: "done"; label: string; actionLabel: string; href: string }
  | { kind: "link"; label: string; href: string }
  | null;

export function railFooter(card: SpotlightCard, expanded = false): RailFooter {
  if (card.kind === "unanswered") {
    const hidden = expanded ? 0 : Math.max(0, card.items.length - RAIL_MAX_ITEMS);
    if (hidden > 0) return { kind: "more", label: `Show ${hidden} more ${hidden === 1 ? "question" : "questions"}`, count: hidden };
    return { kind: "done", label: "That's all for now", actionLabel: "Ask your own question", href: ASK_QUESTION_HREF };
  }
  return card.seeAll ? { kind: "link", label: card.seeAll.label, href: card.seeAll.href } : null;
}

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

// --- Filter pills (1.19) ------------------------------------------------------

/** The query parameter that keeps the Spotlight filter in the address bar: ?view=spotlight&rail=help. */
export const RAIL_PARAM = "rail";

/** The Spotlight link that opens the pane filtered to one kind, or unfiltered. */
export function spotlightHref(kind?: SpotlightCardKind | null): string {
  return kind ? `/whats-new?view=spotlight&${RAIL_PARAM}=${RAIL_ANCHORS[kind]}` : "/whats-new?view=spotlight";
}

/**
 * The kind a Spotlight URL asks to filter to: ?rail= first, then an older
 * #help-style hash. Null for neither, or for a name that isn't a rail kind.
 */
export function railFromLocation(search: string | null | undefined, hash: string | null | undefined): SpotlightCardKind | null {
  let param: string | null = null;
  try {
    param = new URLSearchParams(search ?? "").get(RAIL_PARAM);
  } catch {
    param = null;
  }
  if (param !== null) return railFromHash(param);
  return railFromHash(hash);
}

/**
 * The filter actually applied: the requested kind if it has a rail on screen,
 * otherwise null (All), so an unknown or empty kind never shows an empty list.
 * With fewer than two rails there are no pills, so there's nothing to filter.
 */
export function activeRailFilter(requested: SpotlightCardKind | null, rails: SpotlightCard[]): SpotlightCardKind | null {
  if (!requested || rails.length < 2) return null;
  return rails.some((card) => card.kind === requested) ? requested : null;
}

/** The rails a filter shows: just that kind's, or all of them for All. */
export function visibleRails(rails: SpotlightCard[], filter: SpotlightCardKind | null): SpotlightCard[] {
  return filter ? rails.filter((card) => card.kind === filter) : rails;
}

export type RailFilterPill = { kind: SpotlightCardKind | null; label: string; hasNew: boolean };

/**
 * The pill row above the Spotlight list: All, then one pill per rail on
 * screen, in rail order, labelled with the rail's heading. A kind's pill has
 * a dot when that kind had new items when the pane opened (`newCounts`) and
 * the member hasn't chosen it since (`cleared`). No row (empty) with fewer
 * than two rails: a single kind needs no filter.
 */
export function railFilterPills(
  rails: SpotlightCard[],
  newCounts: SpotlightNewCounts | null | undefined,
  cleared: ReadonlySet<string> = new Set(),
): RailFilterPill[] {
  if (rails.length < 2) return [];
  return [
    { kind: null, label: "All", hasNew: false },
    ...rails.map((card) => ({
      kind: card.kind,
      label: card.eyebrow,
      hasNew: !cleared.has(card.kind) && (newCounts?.[card.kind as SpotlightRailKind] ?? 0) > 0,
    })),
  ];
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

/** The label on a people rail's hello button: Greet new members says "Welcome them", Mentors available "Ask about mentoring". */
export function helloLabel(kind: SpotlightCardKind): string {
  if (kind === "mentors") return "Ask about mentoring";
  return kind === "new-members" ? "Welcome them" : "Send a hello";
}

// --- New since last visit (1.15) --------------------------------------------

/** The kinds counted for the "new" dot and the All feed's summary row, in rail order. */
export type SpotlightRailKind = "help" | "unanswered" | "people" | "mentors" | "new-members";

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
  // Only what a rail shows before "Show more" counts (1.21): the rest can't be seen without asking for it.
  return railItemRefs(rails.map((card) => railOnScreen(card))).filter((ref) => !seen.has(seenItemKey(ref.kind, ref.id)));
}

export function spotlightNewCounts(rails: SpotlightCard[], seen: ReadonlySet<string>): SpotlightNewCounts {
  const counts: SpotlightNewCounts = { help: 0, unanswered: 0, people: 0, mentors: 0, "new-members": 0, total: 0 };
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

// --- Spotlight summary row in the All feed (1.16, carousel since 1.20) ------

/** One person (or question) a slide can show. */
export type SummaryPick = {
  /** Who: the member (people kinds) or who asked (thread kinds); "A member" when unknown. */
  name: string;
  avatarUrl: string | null;
  /** Thread kinds: the question's title. People kinds: null. */
  title: string | null;
  /** The question, or the member's profile. */
  href: string;
  /** Whether this item is new to the member (not yet on screen in the pane). */
  isNew: boolean;
  /** People kinds: what they say in their speech bubble (personBubbleLine). Thread kinds: unset, the section's line. */
  line?: string;
};

/**
 * One slide of the summary row's carousel (1.20): one Spotlight category,
 * showing one person at a time the way the pane shows them. Its own fields
 * are the first pick; `more` holds the next ones, shown one per loop of the
 * carousel so each pass brings a different face (1.20, 2026-12-16; every
 * item in the rail since 2026-12-17).
 */
export type SummarySlide = SummaryPick & {
  kind: SpotlightRailKind;
  /** The category's heading, as on its rail (e.g. "Can you help?"). */
  eyebrow: string;
  /** The category's next picks after this one, in the same order (new first, then rail order). */
  more: SummaryPick[];
};

/** What the All feed's summary row shows. */
export type SpotlightSummary = {
  /** New items per kind (also lights the Spotlight pill's dot, 1.15). */
  counts: SpotlightNewCounts;
  /** Everything each rail holds, new or not, for the chips when nothing is new. */
  totals: Record<SpotlightRailKind, number>;
  /** One slide per category with anything to show: categories with something new first, each group in rail order. */
  slides: SummarySlide[];
  /** Spotlight has nothing in any category: the row asks the member to add interests instead. */
  empty: boolean;
  /** The dismiss key: it names which items are new, so anything new brings the row back. */
  key: string;
  /** The member dismissed the row in the last SUMMARY_DISMISS_DAYS days and nothing new has arrived since (on any device). */
  dismissed: boolean;
  /** The reading member's first name, for the category label addressed to them (personalHeading); null when they have no name. */
  firstName: string | null;
};

/** The row goes after about this many All feed items (or after the last, if there are fewer). */
export const SUMMARY_AFTER_ITEMS = 5;
/** How long each slide stays on screen before the next fades in. */
export const SUMMARY_SLIDE_MS = 3000;
/** How long the × hides the row (unless something new arrives first). */
export const SUMMARY_DISMISS_DAYS = 3;
/** Every summary-row dismissal's card key starts with this. */
export const SUMMARY_KEY_PREFIX = "spotlight-summary:";
/** Where the row's add-interests slide (empty Spotlight) and the pane's empty state send the member. */
export const ADD_INTERESTS_HREF = "/profile#interest-areas";

/**
 * The summary row's dismiss key, e.g. "spotlight-summary:3-2-4-2-k1x9q", or
 * "spotlight-summary:3-2-4-2-m1-k1x9q" with new mentors: the new counts (help,
 * unanswered, people, new-members, then mentors only when there are any, so
 * keys from before the mentors rail still match) plus a short hash of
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
  const mentors = counts.mentors > 0 ? `m${counts.mentors}-` : "";
  return `${SUMMARY_KEY_PREFIX}${counts.help}-${counts.unanswered}-${counts.people}-${counts["new-members"]}-${mentors}${(hash >>> 0).toString(36)}`;
}

/**
 * Whether the × still hides the row: only dismissals from the last
 * SUMMARY_DISMISS_DAYS count. With something new, only a dismissal of exactly
 * these new items does (anything that arrived since changes the key); with
 * nothing new, any recent dismissal does, so opening the pane after
 * dismissing doesn't bring the row straight back.
 */
export function summaryDismissed(
  key: string,
  newTotal: number,
  dismissals: { cardKey: string; updatedAt: Date | string }[],
  now: Date = new Date(),
): boolean {
  const since = now.getTime() - SUMMARY_DISMISS_DAYS * DAY_MS;
  const recent = dismissals.filter(
    (row) => row.cardKey.startsWith(SUMMARY_KEY_PREFIX) && new Date(row.updatedAt).getTime() >= since,
  );
  return recent.some((row) => row.cardKey === key) || (newTotal === 0 && recent.length > 0);
}

/**
 * The summary row's slides from the member's rails and the new items in
 * them (spotlightNewItems): one per rail with anything in it. Each slide
 * holds all of the rail's items (since 2026-12-17; up to 5 before), its new
 * ones first, then the rest, each group in rail order, and shows the next one
 * each loop (from a random start when nothing in it is new: slideStartOffsets).
 * Categories with something new come first; each group keeps rail order.
 */
export function summaryContent(
  rails: SpotlightCard[],
  newRefs: SpotlightSeenRef[],
): Pick<SpotlightSummary, "slides" | "totals" | "empty"> {
  const isNew = new Set(newRefs.map((ref) => seenItemKey(ref.kind, ref.id)));
  const totals: Record<SpotlightRailKind, number> = { help: 0, unanswered: 0, people: 0, mentors: 0, "new-members": 0 };
  const slides: SummarySlide[] = [];

  for (const kind of RAIL_KINDS as SpotlightRailKind[]) {
    const card = rails.find((candidate) => candidate.kind === kind);
    if (!card) continue;
    const picks: SummaryPick[] = card.people
      ? card.people.map((person) => ({
          name: person.name || "A member",
          avatarUrl: person.avatarUrl,
          title: null,
          href: person.profileHref,
          isNew: isNew.has(seenItemKey(kind, person.id)),
          line: personBubbleLine(kind as "people" | "mentors" | "new-members", person),
        }))
      : card.items.map((item) => ({
          name: item.author?.name || "A member",
          avatarUrl: item.author?.avatarUrl ?? null,
          title: item.title,
          href: item.href,
          isNew: isNew.has(seenItemKey(kind, item.id)),
        }));
    totals[kind] = picks.length;
    const [first, ...more] = [...picks.filter((pick) => pick.isNew), ...picks.filter((pick) => !pick.isNew)];
    if (!first) continue;
    slides.push({ kind, eyebrow: card.eyebrow, ...first, more });
  }

  const ordered = [...slides.filter((slide) => slide.isNew), ...slides.filter((slide) => !slide.isNew)];
  return { slides: ordered, totals, empty: ordered.length === 0 };
}

/**
 * Which loop of the carousel the slide at `slideIndex` last showed (or is
 * showing): the current loop for slides up to the one on screen, the one
 * before for slides still to come. A slide fading out therefore keeps its
 * face; one about to fade in changes its face while it is still hidden.
 */
export function slidePass(slideIndex: number, current: number, pass: number): number {
  return slideIndex <= current ? pass : Math.max(pass - 1, 0);
}

/**
 * Where each slide's rotation starts on this page view (added to the loop
 * number in slidePick): a random pick for a category with nothing new, so
 * every visit shows different faces and, over time, everyone gets a turn; the
 * first pick (its first new item) for a category with something new, so new
 * items still lead.
 */
export function slideStartOffsets(slides: SummarySlide[], random: () => number = Math.random): Partial<Record<SpotlightRailKind, number>> {
  const offsets: Partial<Record<SpotlightRailKind, number>> = {};
  for (const slide of slides) {
    offsets[slide.kind] = slide.isNew ? 0 : Math.floor(random() * (slide.more.length + 1));
  }
  return offsets;
}

/** The person a slide shows on a given loop: its picks in turn, starting again after the last. */
export function slidePick(slide: SummarySlide, pass: number): SummaryPick {
  const picks: SummaryPick[] = [slide, ...slide.more];
  const pick = picks[pass % picks.length];
  return {
    name: pick.name,
    avatarUrl: pick.avatarUrl,
    title: pick.title,
    href: pick.href,
    isNew: pick.isNew,
    ...(pick.line !== undefined ? { line: pick.line } : {}),
  };
}

const CHIP_LABELS: Record<SpotlightRailKind, (count: number) => string> = {
  help: (count) => `${count} need help`,
  unanswered: (count) => `${count} waiting`,
  people: (count) => `${count} share your interests`,
  mentors: (count) => `${count} ${count === 1 ? "mentor" : "mentors"}`,
  "new-members": (count) => `${count} new`,
};

export type SummaryChip = { kind: SpotlightRailKind; label: string; href: string; hasNew: boolean };

/**
 * Where a summary row slide or chip opens the pane: at the top, under All
 * (since 2026-12-16), except Mentors available, which opens on its own
 * section (2026-12-23), since a member tapping a mentor wants the mentors.
 */
export function summaryOpenKind(kind: SpotlightRailKind): SpotlightRailKind | undefined {
  return kind === "mentors" ? "mentors" : undefined;
}

/**
 * One chip per slide, in slide order, so the highlighted chip walks along
 * with the carousel. A kind with something new counts its new items and
 * carries the new dot; otherwise it counts everything in its rail. Each
 * opens the Spotlight pane where its slide does (summaryOpenKind).
 */
export function summaryChips(summary: Pick<SpotlightSummary, "slides" | "counts" | "totals">): SummaryChip[] {
  return summary.slides.map(({ kind }) => {
    const hasNew = summary.counts[kind] > 0;
    return { kind, label: CHIP_LABELS[kind](hasNew ? summary.counts[kind] : summary.totals[kind]), href: spotlightHref(summaryOpenKind(kind)), hasNew };
  });
}

/** The slide after `index`, looping; a single slide (or none) stays put. */
export function nextSlideIndex(index: number, slideCount: number): number {
  return slideCount <= 1 ? 0 : (index + 1) % slideCount;
}

/**
 * Whether the carousel moves on its own: only with two or more slides, never
 * with reduced motion, and not while the member hovers it, has focus inside
 * it, or has scrolled it off screen.
 */
export function carouselRotates(state: {
  slideCount: number;
  reducedMotion: boolean;
  hovered: boolean;
  focused: boolean;
  onScreen: boolean;
}): boolean {
  return state.slideCount > 1 && !state.reducedMotion && !state.hovered && !state.focused && state.onScreen;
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
 * Whether the row shows (1.20): whenever the summary loaded, whether or not
 * anything is new (an empty Spotlight gets the add-interests slide), unless
 * the member dismissed it recently. Null (couldn't load) means no row.
 */
export function showSpotlightSummary(summary: SpotlightSummary | null | undefined): boolean {
  return !!summary && !summary.dismissed && (summary.slides.length > 0 || summary.empty);
}

/** Where the row goes in the feed: after the 5th item, or after the last when there are fewer. */
export function summaryRowIndex(itemCount: number): number {
  return Math.min(SUMMARY_AFTER_ITEMS, itemCount);
}
