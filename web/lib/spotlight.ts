// Spotlight (PRD §4.19, docs/community-engagement-revamp.md §3): the pure,
// client-safe half. Card shapes, the inline onboarding/launch nudge and its
// repeat schedule, the Spotlight tab's rails, new counts and summary row. No
// DB access here, so all of it can be unit-tested (spotlight.test.ts).
//
// The Spotlight is discovery content. It never carries anything the bell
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
 * new-members — members who first signed in recently, whether or not they share your interests.
 */
export type SpotlightCardKind = "onboarding" | "launch" | "help" | "unanswered" | "people" | "new-members";

/** Discovery kinds, in rail order. */
export const CONTENT_KIND_ORDER: SpotlightCardKind[] = ["help", "unanswered", "people", "new-members"];
/** At most this many items (people or threads) listed on one card. */
export const CARD_MAX_ITEMS = 3;
/** At most this many members to step through on one people card. */
export const CARD_MAX_PEOPLE = 5;
/** At most this many items or members on one Spotlight tab rail (1.13). */
export const RAIL_MAX_ITEMS = 12;
/** Discovery items stay "recent" for this many days (help and unanswered rails). */
export const DISCOVERY_WINDOW_DAYS = 14;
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

/** The unanswered rail's line under "Waiting to hear from you" (1.18), worded like helpRailTitle. */
export function unansweredRailTitle(total: number, inField: number): string {
  if (total === 1) {
    return inField === 1 ? "This question in your field hasn't had a reply yet." : "This question hasn't had a reply yet.";
  }
  if (inField === total) return `${total} questions in your field haven't had a reply yet.`;
  if (inField === 0) return `${total} questions haven't had a reply yet.`;
  return `${total} questions haven't had a reply yet, ${inField} in your field.`;
}

export type SpotlightItem = {
  id: string;
  title: string;
  subtitle?: string;
  href: string;
  /** The item's own button on a Spotlight tab rail card, e.g. "Offer help", "Volunteer to review", "Reply". */
  actionLabel?: string;
  /** Who asked (help requests, review calls, questions), for the All feed's summary row (1.16). */
  author?: { name: string; avatarUrl: string | null };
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
          byline: kind === "new-members" ? "just joined" : "shares your interests",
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

/** One chip per kind with new items, in rail order; each opens the Spotlight pane filtered to its kind (1.19). */
export function summaryChips(counts: SpotlightNewCounts): { kind: SpotlightRailKind; label: string; href: string }[] {
  return (RAIL_KINDS as SpotlightRailKind[])
    .filter((kind) => counts[kind] > 0)
    .map((kind) => ({ kind, label: CHIP_LABELS[kind](counts[kind]), href: spotlightHref(kind) }));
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
