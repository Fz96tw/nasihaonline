// Nasiha Wrap (PRD §4.21): the rules, with no app imports so unit tests load
// this file directly with node --experimental-strip-types. The database
// wiring lives in lib/wrap-server.ts, and the stats queries in
// lib/wrap-stats-server.ts.

export type WrapStatusValue = "draft" | "pilot" | "live" | "ended" | "withdrawn";

/**
 * Where a wrap really is right now. A `live` wrap is "scheduled" before its
 * show window opens and "ended" once it has closed, without anyone having to
 * press End now.
 */
export type WrapPhase = "draft" | "pilot" | "scheduled" | "showing" | "ended" | "withdrawn";

export type WrapWindow = {
  id: string;
  title: string;
  status: WrapStatusValue;
  showStart: Date;
  showEnd: Date;
};

export type WrapViewer = { id: string; role: string; suspended: boolean } | null;

export const WRAP_PHASE_LABELS: Record<WrapPhase, string> = {
  draft: "Draft",
  pilot: "Pilot",
  scheduled: "Scheduled",
  showing: "Live",
  ended: "Ended",
  withdrawn: "Withdrawn",
};

export function wrapPhase(wrap: Pick<WrapWindow, "status" | "showStart" | "showEnd">, now: Date): WrapPhase {
  if (wrap.status !== "live") return wrap.status;
  if (now.getTime() >= wrap.showEnd.getTime()) return "ended";
  if (now.getTime() < wrap.showStart.getTime()) return "scheduled";
  return "showing";
}

// --- Access ---------------------------------------------------------------

const MEMBER_ROLES = new Set(["member", "moderator", "admin"]);

/**
 * The one access check every wrap surface uses (admin pages, /wrap/[id], its
 * image, the dashboard card and What's New row). Admins see any wrap.
 * Members see a Pilot only if they are in it, and a Live wrap once its show
 * window has opened (and after it ends). Nobody but admins sees a Draft, a
 * scheduled wrap or a Withdrawn one; signed-out and suspended viewers see
 * nothing.
 */
export function canViewWrap(
  viewer: WrapViewer,
  wrap: Pick<WrapWindow, "status" | "showStart" | "showEnd">,
  opts: { isPilotMember: boolean },
  now: Date,
): boolean {
  if (!viewer || viewer.suspended || !MEMBER_ROLES.has(viewer.role)) return false;
  if (viewer.role === "admin") return true;
  const phase = wrapPhase(wrap, now);
  if (phase === "pilot") return opts.isPilotMember;
  return phase === "showing" || phase === "ended";
}

/** Whose stats a viewer may see: admins anyone's, members only their own, and only for a wrap they can view. */
export function canViewWrapStats(
  viewer: WrapViewer,
  wrap: Pick<WrapWindow, "status" | "showStart" | "showEnd">,
  targetUserId: string,
  opts: { isPilotMember: boolean },
  now: Date,
): boolean {
  if (!canViewWrap(viewer, wrap, opts, now)) return false;
  return viewer!.role === "admin" || viewer!.id === targetUserId;
}

// --- Lifecycle ------------------------------------------------------------

export class WrapError extends Error {
  readonly status: number;

  constructor(message: string, status = 409) {
    super(message);
    this.status = status;
  }
}

export type WrapAction = "pilot" | "launch" | "end" | "withdraw";

export type WrapTransition = {
  status: WrapStatusValue;
  showStart?: Date;
  showEnd?: Date;
  launchedAt?: Date;
  /** Discard every member's cached stats, so they're recomputed. */
  clearCache: boolean;
};

// Every state can be edited: a live wrap's typo shouldn't need a withdraw first.
const EDITABLE: ReadonlySet<WrapStatusValue> = new Set<WrapStatusValue>(["draft", "pilot", "live", "ended", "withdrawn"]);
const ALLOWED_FROM: Record<WrapAction, ReadonlySet<WrapStatusValue>> = {
  pilot: new Set<WrapStatusValue>(["draft", "pilot"]),
  launch: new Set<WrapStatusValue>(["draft", "pilot", "withdrawn"]),
  end: new Set<WrapStatusValue>(["live"]),
  withdraw: new Set<WrapStatusValue>(["pilot", "live", "ended"]),
};

export function isWrapEditable(status: WrapStatusValue): boolean {
  return EDITABLE.has(status);
}

export function windowsOverlap(a: { showStart: Date; showEnd: Date }, b: { showStart: Date; showEnd: Date }): boolean {
  return a.showStart.getTime() < b.showEnd.getTime() && b.showStart.getTime() < a.showEnd.getTime();
}

const formatDay = (d: Date) => d.toISOString().slice(0, 10);

/**
 * The live or scheduled wrap (other than `wrap`) whose show window overlaps
 * it, if any. Wraps that have ended, pilots, drafts and withdrawn wraps
 * never block: only one wrap may be live at a time.
 */
export function findOverlappingWrap(
  wrap: Pick<WrapWindow, "id" | "showStart" | "showEnd">,
  others: WrapWindow[],
  now: Date,
): WrapWindow | null {
  for (const other of others) {
    if (other.id === wrap.id) continue;
    const phase = wrapPhase(other, now);
    if (phase !== "scheduled" && phase !== "showing") continue;
    if (windowsOverlap(wrap, other)) return other;
  }
  return null;
}

/**
 * Works out a lifecycle action without touching anything: the new state, or
 * a WrapError with the message to show the admin. `others` are the other
 * wraps (only launch looks at them); `pilotMemberCount` is how many members
 * a Start pilot request names.
 */
export function planWrapAction(
  wrap: WrapWindow,
  action: WrapAction,
  ctx: { now: Date; others?: WrapWindow[]; pilotMemberCount?: number },
): WrapTransition {
  const { now } = ctx;
  if (!ALLOWED_FROM[action].has(wrap.status)) {
    throw new WrapError(`A ${WRAP_PHASE_LABELS[wrapPhase(wrap, now)].toLowerCase()} wrap can't be ${ACTION_PAST[action]}.`);
  }

  switch (action) {
    case "pilot":
      if (!ctx.pilotMemberCount || ctx.pilotMemberCount < 1) {
        throw new WrapError("Choose at least one member for the pilot.", 400);
      }
      return { status: "pilot", clearCache: false };

    case "launch": {
      if (wrap.showEnd.getTime() <= now.getTime()) {
        throw new WrapError("This wrap's show window has already ended. Change the show dates before launching.", 400);
      }
      const clash = findOverlappingWrap(wrap, ctx.others ?? [], now);
      if (clash) {
        throw new WrapError(
          `This wrap's show window overlaps "${clash.title}" (${formatDay(clash.showStart)} to ${formatDay(clash.showEnd)}). Only one wrap can be live at a time.`,
        );
      }
      return { status: "live", launchedAt: now, clearCache: true };
    }

    case "end": {
      const showEnd = wrap.showEnd.getTime() > now.getTime() ? now : wrap.showEnd;
      const showStart = wrap.showStart.getTime() > showEnd.getTime() ? showEnd : wrap.showStart;
      return { status: "ended", showStart, showEnd, clearCache: false };
    }

    case "withdraw":
      return { status: "withdrawn", clearCache: false };
  }
}

const ACTION_PAST: Record<WrapAction, string> = {
  pilot: "piloted",
  launch: "launched",
  end: "ended",
  withdraw: "withdrawn",
};

export type WrapFields = {
  title: string;
  activityStart: Date;
  activityEnd: Date;
  showStart: Date;
  showEnd: Date;
  closingMessage: string | null;
  /** The wrap card's text on the dashboard and What's New; blank greeting/body mean the defaults (wrapCardText). */
  cardGreeting?: string | null;
  cardBody?: string | null;
  cardSignoff?: string | null;
};

/** Checks the dates make sense; throws a WrapError (400) otherwise. */
export function assertWrapFields(fields: WrapFields): void {
  if (fields.activityStart.getTime() >= fields.activityEnd.getTime()) {
    throw new WrapError("The activity period must end after it starts.", 400);
  }
  if (fields.showStart.getTime() >= fields.showEnd.getTime()) {
    throw new WrapError("The show window must end after it starts.", 400);
  }
}

/**
 * Any wrap can be edited, live ones included; changing the activity period
 * discards cached stats so every member's numbers are recomputed. A live
 * wrap's new show window must not overlap another live or scheduled wrap
 * (`others`), the same rule as launching.
 */
export function planWrapEdit(
  wrap: WrapWindow & { activityStart: Date; activityEnd: Date },
  fields: WrapFields,
  ctx: { now?: Date; others?: WrapWindow[] } = {},
): { clearCache: boolean } {
  if (!isWrapEditable(wrap.status)) {
    throw new WrapError("This wrap can't be edited.");
  }
  assertWrapFields(fields);
  if (wrap.status === "live") {
    const clash = findOverlappingWrap({ id: wrap.id, showStart: fields.showStart, showEnd: fields.showEnd }, ctx.others ?? [], ctx.now ?? new Date());
    if (clash) {
      throw new WrapError(
        `That show window overlaps "${clash.title}" (${formatDay(clash.showStart)} to ${formatDay(clash.showEnd)}). Only one wrap can be live at a time.`,
      );
    }
  }
  const periodChanged =
    wrap.activityStart.getTime() !== fields.activityStart.getTime() ||
    wrap.activityEnd.getTime() !== fields.activityEnd.getTime();
  return { clearCache: periodChanged };
}

// --- Stats ----------------------------------------------------------------

export type WrapPerson = { id: string; name: string };

/**
 * The stats' shape-and-meaning version. Bump it when the computation changes
 * so cached stats from before are recomputed on their next open instead of
 * being served forever (version 2: the combined people scoring).
 */
export const WRAP_STATS_VERSION = 2;

export type WrapStats = {
  /** WRAP_STATS_VERSION when computed; older cached rows may carry an earlier one. */
  version: number;
  sessionsHosted: number;
  sessionsAttended: number;
  /** Minutes in Nasiha Conference rooms: the union of the member's connections, so overlaps count once. */
  conferenceMinutes: number;
  /** Accepted 1:1 meetings held in the period, as sender or recipient. */
  oneOnOnes: number;
  /** Confirmed Knowledge Hours earned by contributing. */
  hoursEarned: number;
  /** Confirmed Knowledge Hours spent asking other members for something (e.g. requesting a 1:1). */
  hoursSpent: number;
  libraryItems: number;
  forumThreads: number;
  forumReplies: number;
  /** Peer review items the member gave feedback on (not their own). */
  peerReviews: number;
  /** Peer review items the member submitted. */
  reviewItemsSubmitted: number;
  /** Other members' first opens of the member's library items and forum threads. */
  opensOfWork: number;
  newFollowers: number;
  topTopics: string[];
  topPeople: WrapPerson[];
  persona: WrapPersona;
};

export type WrapPersona =
  | "host"
  | "contributor"
  | "reviewer"
  | "conversationalist"
  | "connector"
  | "helper"
  | "learner"
  | "explorer";

export const WRAP_PERSONA_LABELS: Record<WrapPersona, string> = {
  host: "The Host",
  contributor: "The Contributor",
  reviewer: "The Reviewer",
  conversationalist: "The Conversationalist",
  connector: "The Connector",
  helper: "The Helper",
  learner: "The Learner",
  // The key stays "explorer" (it's stored in cached stats); members with no scored activity see this label.
  explorer: "Just Getting Started",
};

/**
 * A simple persona from the member's dominant activity. Each activity has a
 * weight (hosting or sharing a library item counts for more than attending);
 * ties go to the earlier persona in the list. No activity: "explorer", shown
 * as Just Getting Started, with a nudge to make a first contribution.
 */
export function pickPersona(stats: Omit<WrapStats, "persona" | "version" | "topTopics" | "topPeople">): WrapPersona {
  const scores: [WrapPersona, number][] = [
    ["host", stats.sessionsHosted * 3],
    ["contributor", stats.libraryItems * 3],
    ["reviewer", stats.peerReviews * 2],
    ["conversationalist", stats.forumThreads * 2 + stats.forumReplies],
    ["connector", stats.oneOnOnes * 2],
    ["helper", stats.hoursEarned],
    ["learner", stats.sessionsAttended],
  ];
  let best: WrapPersona = "explorer";
  let bestScore = 0;
  for (const [persona, score] of scores) {
    if (score > bestScore) {
      best = persona;
      bestScore = score;
    }
  }
  return best;
}

/** Total minutes covered by `intervals`, clipped to [from, to); overlapping intervals count once. */
export function unionMinutes(intervals: { start: Date; end: Date }[], from: Date, to: Date): number {
  const clipped = intervals
    .map(({ start, end }) => [Math.max(start.getTime(), from.getTime()), Math.min(end.getTime(), to.getTime())] as const)
    .filter(([s, e]) => e > s)
    .sort((a, b) => a[0] - b[0]);
  let total = 0;
  let curStart = -1;
  let curEnd = -1;
  for (const [s, e] of clipped) {
    if (s > curEnd) {
      if (curEnd > curStart) total += curEnd - curStart;
      curStart = s;
      curEnd = e;
    } else if (e > curEnd) {
      curEnd = e;
    }
  }
  if (curEnd > curStart) total += curEnd - curStart;
  return Math.floor(total / 60_000);
}

/** The `limit` most frequent keys, most frequent first; ties keep first-seen order. */
export function topCounts<K>(keys: K[], limit: number): K[] {
  const counts = new Map<K, number>();
  for (const key of keys) counts.set(key, (counts.get(key) ?? 0) + 1);
  return Array.from(counts.entries())
    .sort((a, b) => b[1] - a[1])
    .slice(0, limit)
    .map(([key]) => key);
}

/**
 * Points for each kind of time spent with another member, for the people
 * slide. Kept whole numbers: a thread you both posted in is a weaker signal
 * (maybe no real exchange), so it's worth half the others.
 */
export const WRAP_PEOPLE_POINTS = {
  /** A session you were both at: both in the room, both credited, or one hosting the other. */
  session: 2,
  /** An accepted 1:1 meeting between you. */
  meeting: 2,
  /** A forum reply from one of you to the other's post or thread. */
  reply: 2,
  /** A forum thread you both posted in. */
  sharedThread: 1,
} as const;

/** One piece of time spent with another member. `minutes` is time in a Conference room together; `at` is when. */
export type WrapPersonSignal = { userId: string; points: number; minutes?: number; at: Date };

/**
 * The `limit` members the signals add up highest for, best first. Ties go to
 * more minutes in a room together, then the most recent time together, then
 * the member id, so the order never depends on how rows came back.
 */
export function rankPeople(signals: WrapPersonSignal[], limit: number): string[] {
  const totals = new Map<string, { points: number; minutes: number; last: number }>();
  for (const s of signals) {
    const t = totals.get(s.userId) ?? { points: 0, minutes: 0, last: 0 };
    t.points += s.points;
    t.minutes += s.minutes ?? 0;
    t.last = Math.max(t.last, s.at.getTime());
    totals.set(s.userId, t);
  }
  return Array.from(totals.entries())
    .sort(([idA, a], [idB, b]) => b.points - a.points || b.minutes - a.minutes || b.last - a.last || (idA < idB ? -1 : idA > idB ? 1 : 0))
    .slice(0, limit)
    .map(([id]) => id);
}

export type WrapResult =
  | { status: "ready"; stats: WrapStats; computedAt: Date }
  | { status: "not_ready" }
  | { status: "not_found" };

export type WrapStatsDeps = {
  loadWrap(wrapId: string): Promise<{ id: string; activityStart: Date; activityEnd: Date } | null>;
  readCache(wrapId: string, userId: string): Promise<{ stats: WrapStats; computedAt: Date } | null>;
  /** Stores computed stats, replacing a row from an earlier stats version; keeps a current one another request stored first. */
  writeCache(wrapId: string, userId: string, stats: WrapStats, computedAt: Date): Promise<void>;
  compute(userId: string, period: { start: Date; end: Date }): Promise<WrapStats>;
  now?(): Date;
  logError?(message: string, error: unknown): void;
};

/**
 * A member's stats for a wrap: from the cache if they were computed before,
 * otherwise computed now and cached. If computing fails the result is "not
 * ready" (never an exception) and nothing is cached, so the next request
 * tries again. Access is the caller's job (canViewWrapStats).
 */
export async function getWrapWith(deps: WrapStatsDeps, userId: string, wrapId: string): Promise<WrapResult> {
  const log = deps.logError ?? ((message, error) => console.error(message, error));
  let wrap;
  try {
    wrap = await deps.loadWrap(wrapId);
  } catch (error) {
    log("[wrap] failed to load wrap", error);
    return { status: "not_ready" };
  }
  if (!wrap) return { status: "not_found" };

  try {
    const cached = await deps.readCache(wrapId, userId);
    // Stats from an earlier computation version are stale: recompute and replace them.
    if (cached && cached.stats.version === WRAP_STATS_VERSION) {
      return { status: "ready", stats: cached.stats, computedAt: cached.computedAt };
    }
  } catch (error) {
    log("[wrap] failed to read cached stats", error);
    return { status: "not_ready" };
  }

  let stats: WrapStats;
  try {
    stats = await deps.compute(userId, { start: wrap.activityStart, end: wrap.activityEnd });
  } catch (error) {
    log("[wrap] failed to compute stats", error);
    return { status: "not_ready" };
  }

  const computedAt = deps.now ? deps.now() : new Date();
  try {
    await deps.writeCache(wrapId, userId, stats, computedAt);
  } catch (error) {
    log("[wrap] failed to cache stats", error);
  }
  return { status: "ready", stats, computedAt };
}

// --- Community totals ("Together, we…") -------------------------------------

/**
 * The whole community's totals for a wrap's activity period (PRD §4.21):
 * counts and one topic name only, never people or content.
 */
export type WrapCommunityStats = {
  version: 1;
  sessionsHeld: number;
  hoursExchanged: number;
  libraryItems: number;
  forumPosts: number;
  newMembers: number;
  topTopic: string | null;
};

export type WrapCommunityDeps = {
  loadWrap(wrapId: string): Promise<{
    id: string;
    activityStart: Date;
    activityEnd: Date;
    communityStats: unknown;
    communityComputedAt: Date | null;
  } | null>;
  /** Stores computed totals; keeps totals another request stored first. */
  writeCache(wrapId: string, stats: WrapCommunityStats, computedAt: Date): Promise<void>;
  compute(period: { start: Date; end: Date }): Promise<WrapCommunityStats>;
  now?(): Date;
  logError?(message: string, error: unknown): void;
};

/**
 * A wrap's community totals: cached on the wrap after the first time,
 * computed once for everyone (not per member). Any failure gives null and
 * caches nothing, so the wrap shows without the community slide and the
 * next open tries again.
 */
export async function getCommunityWith(deps: WrapCommunityDeps, wrapId: string): Promise<WrapCommunityStats | null> {
  const log = deps.logError ?? ((message, error) => console.error(message, error));
  let wrap;
  try {
    wrap = await deps.loadWrap(wrapId);
  } catch (error) {
    log("[wrap] failed to load wrap for community totals", error);
    return null;
  }
  if (!wrap) return null;
  if (wrap.communityComputedAt && wrap.communityStats) return wrap.communityStats as WrapCommunityStats;

  let stats: WrapCommunityStats;
  try {
    stats = await deps.compute({ start: wrap.activityStart, end: wrap.activityEnd });
  } catch (error) {
    log("[wrap] failed to compute community totals", error);
    return null;
  }
  try {
    await deps.writeCache(wrapId, stats, deps.now ? deps.now() : new Date());
  } catch (error) {
    log("[wrap] failed to cache community totals", error);
  }
  return stats;
}

// --- Member view ------------------------------------------------------------

export type WrapViewDecision = "signin" | "not_found" | "ok";

/**
 * What /wrap/[id] and its image do for a request. Signed out: go to sign-in
 * (nothing about the wrap is revealed, not even whether it exists). Refused
 * by canViewWrapStats (a draft, a pilot they aren't in, a withdrawn or
 * scheduled wrap, someone else's stats, a suspended account) or a wrap that
 * doesn't exist: not found, the same answer in every case.
 */
export function decideWrapView(
  viewer: WrapViewer,
  wrap: Pick<WrapWindow, "status" | "showStart" | "showEnd"> | null,
  targetUserId: string | undefined,
  opts: { isPilotMember: boolean },
  now: Date,
): WrapViewDecision {
  if (!viewer) return "signin";
  if (!wrap) return "not_found";
  return canViewWrapStats(viewer, wrap, targetUserId ?? viewer.id, opts, now) ? "ok" : "not_found";
}

// --- Discovery: dashboard card, What's New row, All My Activity --------------

/** The EngagementCardState key a member's dismissal of a wrap's card is stored under (one per wrap). */
export function wrapCardKey(wrapId: string): string {
  return `wrap:${wrapId}`;
}

export type WrapCardFields = { cardGreeting?: string | null; cardBody?: string | null; cardSignoff?: string | null };
export type WrapPromptCandidate = WrapWindow & { isPilotMember: boolean } & WrapCardFields;

/**
 * Whether a member's dismissal of a wrap's card still hides it: yes, unless
 * an admin pressed "Show the card again" after it (the wrap's cardResetAt).
 */
export function isDismissalActive(dismissedAt: Date, cardResetAt: Date | null | undefined): boolean {
  return !cardResetAt || dismissedAt.getTime() > cardResetAt.getTime();
}

/** "Show the card again" only makes sense while the card can show: a pilot, or a live wrap that hasn't ended. */
export function assertCardResettable(wrap: Pick<WrapWindow, "status" | "showStart" | "showEnd">, now: Date): void {
  const phase = wrapPhase(wrap, now);
  if (phase !== "pilot" && phase !== "scheduled" && phase !== "showing") {
    throw new WrapError(`A ${WRAP_PHASE_LABELS[phase].toLowerCase()} wrap has no card to show again.`);
  }
}
/** The card's three pieces of text; signoff null means none. */
export type WrapCardText = { greeting: string; body: string; signoff: string | null };
export type WrapPrompt = { wrapId: string; title: string; card: WrapCardText; phase: "pilot" | "live" };

/** Placeholders the card's text can use: the member's first name and the wrap's title. */
export const CARD_NAME_PLACEHOLDER = "{name}";
export const CARD_TITLE_PLACEHOLDER = "{title}";
export const DEFAULT_CARD_GREETING = `Hello ${CARD_NAME_PLACEHOLDER}!`;
export const DEFAULT_CARD_BODY = `${CARD_TITLE_PLACEHOLDER} is ready.`;

/**
 * The card's text templates: the admin's greeting, body and sign-off, with the
 * defaults ("Hello {name}!", "{title} is ready.") for a blank greeting or body.
 * A blank sign-off means none. Placeholders are filled by personalizeCardText.
 */
export function wrapCardText(wrap: WrapCardFields): WrapCardText {
  return {
    greeting: wrap.cardGreeting?.trim() || DEFAULT_CARD_GREETING,
    body: wrap.cardBody?.trim() || DEFAULT_CARD_BODY,
    signoff: wrap.cardSignoff?.trim() || null,
  };
}

/** Fills {name} with the member's first name ("there" when they have none) and {title} with the wrap's title. */
export function personalizeCardText(text: string, memberName: string | null | undefined, title: string): string {
  const first = memberName?.trim().split(/\s+/)[0] || "there";
  return text.split(CARD_NAME_PLACEHOLDER).join(first).split(CARD_TITLE_PLACEHOLDER).join(title);
}

/** personalizeCardText over all three pieces of the card. */
export function personalizeCard(card: WrapCardText, memberName: string | null | undefined, title: string): WrapCardText {
  return {
    greeting: personalizeCardText(card.greeting, memberName, title),
    body: personalizeCardText(card.body, memberName, title),
    signoff: card.signoff === null ? null : personalizeCardText(card.signoff, memberName, title),
  };
}

/**
 * The wrap the dashboard card and the What's New row point a member at, if
 * any: a Live wrap inside its show window first, otherwise a Pilot the member
 * is on the list for. Admins get a pilot's card only if they're on its list
 * too (they preview any wrap from the admin page instead). Never a draft, scheduled, ended or withdrawn
 * wrap, and never one the member dismissed (the dismissal is per wrap, so a
 * pilot dismissal still holds after launch, and the next wrap is fresh).
 */
export function selectWrapPrompt(
  viewer: WrapViewer,
  candidates: WrapPromptCandidate[],
  dismissedKeys: ReadonlySet<string>,
  now: Date,
): WrapPrompt | null {
  const eligible = candidates.filter((wrap) => {
    const phase = wrapPhase(wrap, now);
    if (phase !== "showing" && phase !== "pilot") return false;
    if (dismissedKeys.has(wrapCardKey(wrap.id))) return false;
    // A pilot's card is for its pilot members only, admins included only when they're on the list.
    if (phase === "pilot" && !wrap.isPilotMember) return false;
    return canViewWrap(viewer, wrap, { isPilotMember: wrap.isPilotMember }, now);
  });
  const live = eligible.find((wrap) => wrapPhase(wrap, now) === "showing");
  const pick = live ?? eligible.find((wrap) => wrapPhase(wrap, now) === "pilot");
  if (!pick) return null;
  return { wrapId: pick.id, title: pick.title, card: wrapCardText(pick), phase: pick === live ? "live" : "pilot" };
}

/**
 * The wraps All My Activity lists: ones that have opened to members (showing
 * or ended) and that the viewer can see. Withdrawn wraps are never listed,
 * not even for admins; nor are drafts, pilots or scheduled wraps.
 */
export function wrapsForActivity<W extends WrapWindow>(viewer: WrapViewer, wraps: W[], now: Date): W[] {
  return wraps.filter((wrap) => {
    const phase = wrapPhase(wrap, now);
    return (phase === "showing" || phase === "ended") && canViewWrap(viewer, wrap, { isPilotMember: false }, now);
  });
}

/** Loads the card through `load`; a failure means no card, never a broken dashboard or feed. */
export async function loadWrapPromptOrNone(
  load: () => Promise<WrapPrompt | null>,
  log: (message: string, error: unknown) => void = console.error,
): Promise<WrapPrompt | null> {
  try {
    return await load();
  } catch (error) {
    log("[wrap] loading the wrap card failed; showing none", error);
    return null;
  }
}
