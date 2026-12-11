import "server-only";
import { db } from "@/lib/db";
import {
  EngagementCardOutcome,
  ForumThreadVisibility,
  MeetingRequestOrigin,
  MeetingRequestStatus,
  ReviewItemStatus,
  ReviewVolunteerStatus,
} from "@/lib/generated/prisma/enums";
import type { UserModel } from "@/lib/generated/prisma/models/User";
import type { InterestArea, OpenToTag } from "@/lib/generated/prisma/enums";
import { getPendingConfirmationsForCounterpart } from "@/lib/contributions-server";
import { getDashboardUpcomingEvents } from "@/lib/events-server";
import { NEED_HELP_FORUM_SLUG } from "@/lib/forums";
import { INTEREST_AREA_LABELS } from "@/lib/interest-areas";
import { DIRECTORY_TIERS } from "@/lib/members";
import { getOrCreateProfile, isProfileComplete } from "@/lib/profile-server";
import {
  LAUNCH_WINDOW_DAYS,
  selectListCards,
  selectPopupCard,
  type EngagementCard,
  type EngagementCardAction,
  type EngagementCardStateLite,
} from "@/lib/engagement-cards";

// Your Nasiha tiles (PRD §4.19, docs/community-engagement-revamp.md §3) — the
// server half: builds every card that currently applies to a member from the
// existing dashboard/inbox/review/forum queries, then hands them to the pure
// selection rules in lib/engagement-cards.ts.

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;
/** lastWhatsNewVisitAt is written at most this often. */
const VISIT_BUMP_THROTTLE_MS = 30 * 60 * 1000;
/** "New since your last visit" for a member with no recorded visit yet. */
const FIRST_VISIT_LOOKBACK_MS = 7 * DAY_MS;
/** How far back "Someone could use your help" cards stay in the list (pop-ups use the last visit instead). */
const HELP_LIST_WINDOW_MS = 14 * DAY_MS;
/** At most this many "Someone could use your help" cards in the list, newest first. */
const HELP_CARD_LIMIT = 3;
const NEXT_EVENT_WINDOW_MS = 24 * HOUR_MS;
const INTRO_WINDOW_DAYS = 30;
const PEOPLE_NAMES_SHOWN = 3;

export type YourNasihaData = {
  /** Every card for the Your Nasiha list, in display order. */
  listCards: EngagementCard[];
  /** The one card allowed to pop up this visit, or null. */
  popupCard: EngagementCard | null;
  careerStage: string | null;
  interestAreas: InterestArea[];
};

function displayName(name: string | null | undefined): string {
  return name?.trim() || "A member";
}

/** ISO year-week, e.g. "2026-W50" — "People to meet" gets a fresh key each week. */
export function isoWeek(date: Date): string {
  const d = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
  const day = d.getUTCDay() || 7;
  d.setUTCDate(d.getUTCDate() + 4 - day);
  const yearStart = new Date(Date.UTC(d.getUTCFullYear(), 0, 1));
  const week = Math.ceil(((d.getTime() - yearStart.getTime()) / DAY_MS + 1) / 7);
  return `${d.getUTCFullYear()}-W${String(week).padStart(2, "0")}`;
}

/** Lower-cased names a category must match for "Someone could use your help": interest labels, free-text expertise, tagged skills. */
function memberMatchTerms(profile: { interestAreas: InterestArea[]; expertiseAreas: string[]; skills: { skill: { name: string } }[] }): Set<string> {
  return new Set(
    [
      ...profile.interestAreas.map((area) => INTEREST_AREA_LABELS[area]),
      ...profile.expertiseAreas,
      ...profile.skills.map(({ skill }) => skill.name),
    ]
      .map((term) => term.trim().toLowerCase())
      .filter(Boolean),
  );
}

function turnHolderId(meeting: { status: MeetingRequestStatus; senderId: string; recipientId: string }): string | null {
  switch (meeting.status) {
    case MeetingRequestStatus.pending:
    case MeetingRequestStatus.reschedule_by_sender:
      return meeting.recipientId;
    case MeetingRequestStatus.rescheduled:
    case MeetingRequestStatus.reschedule_by_recipient:
      return meeting.senderId;
    default:
      return null;
  }
}

async function waitingCards(userId: string): Promise<EngagementCard[]> {
  const now = new Date();
  const [confirmations, meetings, reviewItems] = await Promise.all([
    getPendingConfirmationsForCounterpart(userId),
    db.meetingRequest.findMany({
      where: {
        origin: MeetingRequestOrigin.directory,
        OR: [
          { recipientId: userId, status: { in: [MeetingRequestStatus.pending, MeetingRequestStatus.reschedule_by_sender] } },
          { senderId: userId, status: { in: [MeetingRequestStatus.rescheduled, MeetingRequestStatus.reschedule_by_recipient] } },
        ],
      },
      select: {
        id: true,
        topic: true,
        status: true,
        senderId: true,
        recipientId: true,
        proposedTimes: true,
        updatedAt: true,
        sender: { select: { name: true } },
        recipient: { select: { name: true } },
        messages: { orderBy: { createdAt: "desc" }, take: 1, select: { id: true } },
      },
    }),
    db.reviewItem.findMany({
      where: {
        submitterId: userId,
        status: ReviewItemStatus.open,
        volunteerOffers: { some: { status: ReviewVolunteerStatus.pending } },
      },
      select: {
        id: true,
        title: true,
        volunteerOffers: {
          where: { status: ReviewVolunteerStatus.pending },
          orderBy: { createdAt: "desc" },
          select: { id: true, createdAt: true, user: { select: { name: true } } },
        },
      },
    }),
  ]);

  const cards: EngagementCard[] = [];

  if (confirmations.length > 0) {
    // getPendingConfirmationsForCounterpart is oldest-first; the newest entry keys the card.
    const newest = confirmations[confirmations.length - 1];
    const first = confirmations[0];
    const hours = (h: number) => `${h} ${h === 1 ? "hour" : "hours"}`;
    cards.push({
      key: `pending-confirmations:${newest.id}`,
      kind: "waiting",
      priority: 1,
      sortAt: newest.date,
      popup: true,
      title: confirmations.length === 1 ? "Knowledge Hours to confirm" : `${confirmations.length} Knowledge Hours entries to confirm`,
      lines: [
        `${first.actorName} logged ${hours(first.hours)} for ${first.activity}`,
        ...(confirmations.length > 1 ? [`and ${confirmations.length - 1} more waiting on you`] : []),
      ],
      action: { label: "Review hours", href: "/contributions" },
    });
  }

  for (const meeting of meetings) {
    if (turnHolderId(meeting) !== userId) continue;
    const other = meeting.senderId === userId ? meeting.recipient.name : meeting.sender.name;
    const title =
      meeting.status === MeetingRequestStatus.pending
        ? `${displayName(other)} asked to meet with you`
        : meeting.status === MeetingRequestStatus.rescheduled
          ? `${displayName(other)} suggested other times`
          : `${displayName(other)} proposed a new time`;
    const upcoming = meeting.proposedTimes
      .filter((time) => time.getTime() > now.getTime())
      .sort((a, b) => a.getTime() - b.getTime())
      .slice(0, 3)
      .map((time) => time.toISOString());
    cards.push({
      // The latest negotiation step is part of the key, so a counter-proposal
      // after a dismissed tile is a new event and can pop up once.
      key: `meeting-request:${meeting.id}:${meeting.messages[0]?.id ?? "0"}`,
      kind: "waiting",
      priority: 1,
      sortAt: meeting.updatedAt.toISOString(),
      popup: true,
      title,
      lines: [`“${meeting.topic}”`],
      times: upcoming.length > 0 ? upcoming : undefined,
      timesLabel: "Proposed",
      action: { label: "Respond", href: `/inbox?item=${meeting.id}` },
    });
  }

  for (const item of reviewItems) {
    const newest = item.volunteerOffers[0];
    if (!newest) continue;
    const count = item.volunteerOffers.length;
    cards.push({
      key: `review-offers:${item.id}:${newest.id}`,
      kind: "waiting",
      priority: 1,
      sortAt: newest.createdAt.toISOString(),
      popup: true,
      title: count === 1 ? `${displayName(newest.user.name)} offered to review` : `${count} members offered to review`,
      lines: [`“${item.title}”`],
      action: { label: "Answer offers", href: `/review-feedback/${item.id}` },
    });
  }

  return cards;
}

async function nextEventCard(userId: string): Promise<EngagementCard | null> {
  const now = Date.now();
  const events = await getDashboardUpcomingEvents(userId, 10);
  const next = events.find((event) => {
    const start = new Date(event.startsAt).getTime();
    return (event.rsvped || event.isHost) && start > now && start - now <= NEXT_EVENT_WINDOW_MS;
  });
  if (!next) return null;
  const href = next.isRecurring
    ? `/calendar/${next.seriesId}?occurrence=${encodeURIComponent(next.startsAt)}`
    : `/calendar/${next.seriesId}`;
  return {
    // Series id plus the occurrence start, so each session of a recurring event is its own tile.
    key: `next-event:${next.seriesId}:${next.startsAt}`,
    kind: "info",
    priority: 2,
    sortAt: next.startsAt,
    popup: true,
    title: next.isHost ? "Your event starts soon" : "An event you're going to starts soon",
    lines: [next.title],
    times: [next.startsAt],
    timesLabel: "Starts",
    action: { label: "View event", href },
  };
}

async function helpCards(
  userId: string,
  terms: Set<string>,
  previousVisitAt: Date,
  priority: number,
): Promise<EngagementCard[]> {
  if (terms.size === 0) return [];
  const listSince = new Date(Date.now() - HELP_LIST_WINDOW_MS);
  const [reviewCalls, threads] = await Promise.all([
    db.reviewItem.findMany({
      where: {
        seekingReviewers: true,
        status: ReviewItemStatus.open,
        submitterId: { not: userId },
        lastActivityAt: { gte: listSince },
        volunteerOffers: { none: { userId } },
        invitees: { none: { userId } },
      },
      orderBy: { lastActivityAt: "desc" },
      take: 30,
      select: {
        id: true,
        title: true,
        lastActivityAt: true,
        submitter: { select: { name: true } },
        categories: { select: { category: { select: { name: true } } } },
      },
    }),
    db.forumThread.findMany({
      where: {
        forum: { slug: NEED_HELP_FORUM_SLUG, active: true },
        removed: false,
        isGroupMessage: false,
        visibility: ForumThreadVisibility.community,
        authorId: { not: userId },
        createdAt: { gte: listSince },
        // "Hasn't already offered": hasn't replied in the thread.
        posts: { none: { authorId: userId } },
      },
      orderBy: { createdAt: "desc" },
      take: 30,
      select: {
        id: true,
        title: true,
        createdAt: true,
        forum: { select: { slug: true } },
        author: { select: { name: true } },
        categories: { select: { category: { select: { name: true } } } },
      },
    }),
  ]);

  const matching = (categories: { category: { name: string } }[]) =>
    categories.map(({ category }) => category.name).filter((name) => terms.has(name.toLowerCase()));

  const cards: (EngagementCard & { isNew: boolean })[] = [];
  for (const item of reviewCalls) {
    const fields = matching(item.categories);
    if (fields.length === 0) continue;
    cards.push({
      key: `review-call:${item.id}`,
      kind: "info",
      priority,
      sortAt: item.lastActivityAt.toISOString(),
      popup: true,
      isNew: item.lastActivityAt > previousVisitAt,
      title: "Someone could use your help",
      lines: [`${displayName(item.submitter.name)} is looking for reviewers in ${fields[0]}`, `“${item.title}”`],
      action: { label: "Take a look", href: `/review-feedback/${item.id}` },
    });
  }
  for (const thread of threads) {
    const fields = matching(thread.categories);
    if (fields.length === 0) continue;
    cards.push({
      key: `help-thread:${thread.id}`,
      kind: "info",
      priority,
      sortAt: thread.createdAt.toISOString(),
      popup: true,
      isNew: thread.createdAt > previousVisitAt,
      title: "Someone could use your help",
      lines: [`${displayName(thread.author.name)} is asking for help in ${fields[0]}`, `“${thread.title}”`],
      action: { label: "Help out", href: `/forums/${thread.forum.slug}/${thread.id}` },
    });
  }

  // Only items new since the last visit may pop up; older ones are list-only.
  return cards
    .sort((a, b) => b.sortAt.localeCompare(a.sortAt))
    .slice(0, HELP_CARD_LIMIT)
    .map(({ isNew, ...card }) => ({ ...card, popup: isNew }));
}

async function peopleToMeetCard(
  userId: string,
  careerStage: string | null,
  interestAreas: InterestArea[],
): Promise<EngagementCard | null> {
  if (interestAreas.length === 0) return null;
  const isExpert = careerStage === "expert";
  const openTo: OpenToTag = isExpert ? "being_mentored" : "mentoring";
  const profiles = await db.profile.findMany({
    where: {
      userId: { not: userId },
      listInDirectory: true,
      user: { tier: { in: DIRECTORY_TIERS }, suspended: false },
      openTo: { has: openTo },
      interestAreas: { hasSome: interestAreas },
    },
    select: { userId: true, interestAreas: true, user: { select: { name: true } } },
    take: 100,
  });
  if (profiles.length === 0) return null;

  // The member's interest with the most matches (ties: the member's own order).
  let best: InterestArea = interestAreas[0];
  let bestCount = -1;
  for (const area of interestAreas) {
    const count = profiles.filter((profile) => profile.interestAreas.includes(area)).length;
    if (count > bestCount) {
      best = area;
      bestCount = count;
    }
  }
  const people = profiles.filter((profile) => profile.interestAreas.includes(best));
  const label = INTEREST_AREA_LABELS[best];
  const names = people.slice(0, PEOPLE_NAMES_SHOWN).map((person) => displayName(person.user.name));
  const extra = people.length - names.length;
  const week = isoWeek(new Date());
  return {
    key: `people:${best}:${week}`,
    kind: "info",
    priority: 4,
    sortAt: new Date().toISOString(),
    popup: false,
    title: isExpert ? `Members looking for guidance in ${label}` : `Possible mentors in ${label}`,
    lines: [`${names.join(", ")}${extra > 0 ? ` and ${extra} more` : ""}`],
    action: {
      label: isExpert ? "See who's asking" : "Meet them",
      href: `/members?openTo=${openTo}&interest=${best}`,
    },
  };
}

function onboardingCards(input: {
  user: UserModel;
  profileComplete: boolean;
  interestAreas: InterestArea[];
  hasPosted: boolean;
  helpButtonsLaunchedAt: Date | null;
}): EngagementCard[] {
  const { user, profileComplete, interestAreas, hasPosted, helpButtonsLaunchedAt } = input;
  const now = Date.now();
  const createdAt = user.createdAt.toISOString();
  const cards: EngagementCard[] = [];

  if (user.requiresProfileOnboarding && !profileComplete) {
    cards.push({
      key: "onboarding:profile",
      kind: "onboarding",
      priority: 6,
      sortAt: createdAt,
      popup: true,
      title: "Welcome to NASIHA",
      lines: [
        "Add your interests and expertise so members can find you, and so we can suggest mentors and people in your field.",
      ],
      action: { label: "Finish my profile", href: "/profile" },
    });
  }

  const accountAgeDays = (now - user.createdAt.getTime()) / DAY_MS;
  if (profileComplete && accountAgeDays < INTRO_WINDOW_DAYS && !hasPosted) {
    cards.push({
      key: "onboarding:intro",
      kind: "onboarding",
      priority: 6,
      sortAt: createdAt,
      popup: true,
      title: "Introduce yourself",
      lines: ["We welcomed you on the feed. Say hello and tell members what you work on and what you'd like to learn."],
      action: { label: "Write an intro", href: "/post/new?intro=1" },
    });
  }

  if (!user.requiresProfileOnboarding && interestAreas.length === 0) {
    cards.push({
      key: "onboarding:interests",
      kind: "onboarding",
      priority: 6,
      sortAt: createdAt,
      popup: true,
      title: "Add your interests",
      lines: ["Add your interests to get matched with mentors, members and review requests in your field."],
      action: { label: "Add interests", href: "/profile#interest-areas" },
    });
  }

  if (helpButtonsLaunchedAt && now - helpButtonsLaunchedAt.getTime() < LAUNCH_WINDOW_DAYS * DAY_MS) {
    cards.push({
      key: "launch:help-buttons",
      kind: "launch",
      priority: 7,
      sortAt: helpButtonsLaunchedAt.toISOString(),
      popup: true,
      title: "New on NASIHA: ask for help or offer it",
      lines: [
        "Find a mentor or a reviewer, or let members know what you can help with.",
        "You'll always find these under Your Nasiha and the + button.",
      ],
      action: null,
    });
  }

  return cards;
}

/**
 * Every card that applies to this member right now, plus the pop-up pick.
 * `previousVisitAt` is the member's lastWhatsNewVisitAt *before* this visit's
 * bump — "new since your last visit" is measured against it.
 */
export async function getYourNasiha(user: UserModel, previousVisitAt: Date | null): Promise<YourNasihaData> {
  const since = previousVisitAt ?? new Date(Date.now() - FIRST_VISIT_LOOKBACK_MS);
  const [profile, settings, postCount, threadCount, stateRows] = await Promise.all([
    getOrCreateProfile(user.id),
    db.siteSettings.findUnique({ where: { id: 1 }, select: { helpButtonsLaunchedAt: true } }),
    db.forumPost.count({ where: { authorId: user.id } }),
    db.forumThread.count({ where: { authorId: user.id, isGroupMessage: false } }),
    db.engagementCardState.findMany({
      where: { userId: user.id },
      select: { cardKey: true, outcome: true, hiddenFromList: true, showCount: true, lastShownAt: true },
    }),
  ]);
  const careerStage = profile.careerStage;
  const isExpert = careerStage === "expert";
  const profileComplete = isProfileComplete(profile);
  // The §4.3 banner is showing — matching needs profile data, so no "People to meet".
  const bannerShowing = user.requiresProfileOnboarding && !profileComplete;
  const canUseDirectory = !!user.tier && DIRECTORY_TIERS.includes(user.tier);

  const [waiting, nextEvent, help, people] = await Promise.all([
    waitingCards(user.id),
    nextEventCard(user.id),
    helpCards(user.id, memberMatchTerms(profile), since, isExpert ? 2 : 3),
    bannerShowing || !canUseDirectory ? Promise.resolve(null) : peopleToMeetCard(user.id, careerStage, profile.interestAreas),
  ]);
  const onboarding = onboardingCards({
    user,
    profileComplete,
    interestAreas: profile.interestAreas,
    hasPosted: postCount + threadCount > 0,
    helpButtonsLaunchedAt: settings?.helpButtonsLaunchedAt ?? null,
  });

  const cards = [...waiting, ...(nextEvent ? [nextEvent] : []), ...help, ...(people ? [people] : []), ...onboarding];
  const states = new Map<string, EngagementCardStateLite>(stateRows.map((row) => [row.cardKey, row]));
  const listCards = selectListCards(cards, states);
  return {
    listCards,
    popupCard: selectPopupCard(listCards, states, new Date()),
    careerStage,
    interestAreas: profile.interestAreas,
  };
}

/**
 * Stamps this What's New visit, at most once per 30 minutes, and returns the
 * previous value so the caller can measure "new since your last visit".
 */
export async function recordWhatsNewVisit(user: UserModel): Promise<Date | null> {
  const previous = user.lastWhatsNewVisitAt ?? null;
  const now = new Date();
  if (!previous || now.getTime() - previous.getTime() >= VISIT_BUMP_THROTTLE_MS) {
    await db.user.update({ where: { id: user.id }, data: { lastWhatsNewVisitAt: now } });
  }
  return previous;
}

/** Onboarding/launch keys — the only ones whose showings are counted. */
function isRepeatingKey(cardKey: string): boolean {
  return cardKey.startsWith("onboarding:") || cardKey.startsWith("launch:");
}

/**
 * Two writes for the same card can race (a retry, two tabs): both miss the
 * row, both insert, and the loser hits the (userId, cardKey) unique index.
 * The row exists by then, so running the same upsert again just updates it.
 */
async function upsertCardState(args: Parameters<typeof db.engagementCardState.upsert>[0]): Promise<void> {
  try {
    await db.engagementCardState.upsert(args);
  } catch (error) {
    if (typeof error !== "object" || error === null || (error as { code?: string }).code !== "P2002") throw error;
    await db.engagementCardState.upsert(args);
  }
}

/**
 * Records what the member did with a card (§3.5). One row per (member, key):
 * - shown: onboarding/launch only — counts a showing for the spaced schedule;
 * - dismissed: never pops up again (onboarding: waits for its next showing);
 * - hidden: × in the list — dismissed and removed from the list;
 * - acted: the primary button; overrides an earlier dismissal;
 * - opted_out: "Don't remind me".
 * A dismissal never downgrades an earlier acted/opted_out.
 */
export async function recordEngagementCardAction(userId: string, cardKey: string, action: EngagementCardAction): Promise<void> {
  const where = { userId_cardKey: { userId, cardKey } };
  if (action === "shown") {
    if (!isRepeatingKey(cardKey)) return;
    const now = new Date();
    await upsertCardState({
      where,
      create: { userId, cardKey, outcome: EngagementCardOutcome.dismissed, showCount: 1, lastShownAt: now },
      update: { showCount: { increment: 1 }, lastShownAt: now },
    });
    return;
  }
  if (action === "acted" || action === "opted_out") {
    const outcome = action === "acted" ? EngagementCardOutcome.acted : EngagementCardOutcome.opted_out;
    await upsertCardState({ where, create: { userId, cardKey, outcome }, update: { outcome } });
    return;
  }
  const hiddenFromList = action === "hidden";
  // update never touches outcome, so a dismissal can't downgrade acted/opted_out.
  await upsertCardState({
    where,
    create: { userId, cardKey, outcome: EngagementCardOutcome.dismissed, hiddenFromList },
    update: hiddenFromList ? { hiddenFromList: true } : {},
  });
}
