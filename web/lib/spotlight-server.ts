import "server-only";
import { db } from "@/lib/db";
import { EngagementCardOutcome, ForumThreadVisibility, OpenToTag, ReviewItemStatus, Role, type Tier } from "@/lib/generated/prisma/enums";
import type { UserModel } from "@/lib/generated/prisma/models/User";
import type { InterestArea } from "@/lib/generated/prisma/enums";
import { isForumAccessibleToMember } from "@/lib/forums-server";
import { WEEKLY_REFLECTION_FORUM_SLUG } from "@/lib/forums";
import { INTEREST_AREA_LABELS } from "@/lib/interest-areas";
import { OPEN_TO_LABELS, OPEN_TO_OPTIONS } from "@/lib/open-to";
import { DIRECTORY_TIERS, NEW_MEMBER_WINDOW_DAYS } from "@/lib/members";
import { getProfileAvatarUrl } from "@/lib/storage";
import { getMemberCommunityContext, getOrCreateProfile, isProfileComplete } from "@/lib/profile-server";
import {
  CARD_MAX_ITEMS,
  CARD_MAX_PEOPLE,
  LAUNCH_CARD_KEY,
  RAIL_MAX_ITEMS,
  RAIL_UNANSWERED_MAX_ITEMS,
  LAUNCH_WINDOW_DAYS,
  fieldFirst,
  helpRailTitle,
  unansweredRailTitle,
  waitingFirst,
  MAX_OTHER_PARTICIPANTS,
  SEEN_ITEM_TTL_DAYS,
  seenItemKey,
  spotlightNewCounts,
  spotlightNewItems,
  SUMMARY_DISMISS_DAYS,
  SUMMARY_KEY_PREFIX,
  summaryContent,
  summaryDismissed,
  summaryKey,
  selectNudge,
  spotlightRails,
  type EngagementCardAction,
  type EngagementCardStateLite,
  type SpotlightCard,
  type SpotlightNudgeData,
  type SpotlightItem,
  type SpotlightPerson,
  type SpotlightNewCounts,
  type SpotlightRailsData,
  type SpotlightSeenRef,
  type SpotlightSummary,
  firstNameOf,
} from "@/lib/spotlight";

// Spotlight (PRD §4.19, docs/community-engagement-revamp.md §3), the server
// half: builds every discovery and onboarding card that applies to a member,
// then hands them to the pure rules in lib/spotlight.ts. Nothing here
// duplicates the bell: there are no meeting-request, Knowledge Hours or
// review-volunteer cards.

const DAY_MS = 24 * 60 * 60 * 1000;
const INTRO_WINDOW_DAYS = 30;

function displayName(name: string | null | undefined): string {
  return name?.trim() || "A member";
}

/** ISO year-week, e.g. "2026-W50" — the people card gets a fresh key each week. */
export function isoWeek(date: Date): string {
  const d = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
  const day = d.getUTCDay() || 7;
  d.setUTCDate(d.getUTCDate() + 4 - day);
  const yearStart = new Date(Date.UTC(d.getUTCFullYear(), 0, 1));
  const week = Math.ceil(((d.getTime() - yearStart.getTime()) / DAY_MS + 1) / 7);
  return `${d.getUTCFullYear()}-W${String(week).padStart(2, "0")}`;
}

/** A small, stable hash, so each week's people card rotates who comes first among equal matches. */
function weeklyRank(id: string, week: string): number {
  let hash = 2166136261;
  for (const char of `${week}:${id}`) {
    hash ^= char.charCodeAt(0);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

type MemberProfile = Awaited<ReturnType<typeof getOrCreateProfile>>;

/** Who asked a help request, review call or question: their id (for Follow), name and photo. */
function authorOf(user: { id: string; name: string | null; tier?: Tier | null; profile: { avatarUrl: string | null } | null }): SpotlightItem["author"] {
  return { id: user.id, name: displayName(user.name), avatarUrl: getProfileAvatarUrl(user.profile?.avatarUrl ?? null), tier: user.tier ?? null };
}

/** Lower-cased names a category must match: interest labels, free-text expertise, tagged skills. */
function memberMatchTerms(profile: MemberProfile): Set<string> {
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

function matchingFields(names: string[], terms: Set<string>): string[] {
  return names.filter((name) => terms.has(name.toLowerCase()));
}

/** A rail item without its sort time, which stays on the server. */
function withoutAt({ id, title, subtitle, href, actionLabel, author, inField }: SpotlightItem & { at: number }): SpotlightItem {
  return { id, title, subtitle, href, actionLabel, author, inField };
}

/** "Who is asking · Field" for an item in the member's field; just who is asking otherwise (1.18). */
function withField(line: string, fields: string[]): string {
  return fields.length > 0 ? `${line} · ${fields[0]}` : line;
}

/**
 * Members looking for help: help requests and open review calls. Those whose
 * categories (or the skills they ask for, which are matched first) match the
 * member's interests, expertise or skills come first, naming the field; then
 * every other one (1.18). Each group keeps the last DISCOVERY_WINDOW_DAYS (60 since 1.21), topped up with
 * older still-open ones to 10 (fieldFirst, 1.17). Looks back through HELP_CANDIDATES of each kind (1.21). Never the member's own,
 * never one they already replied to, offered on or were invited to.
 */
async function helpCard(user: UserModel, terms: Set<string>, limit = CARD_MAX_ITEMS): Promise<SpotlightCard | null> {
  const userId = user.id;
  // No date filter in the queries: withinDiscoveryWindow keeps the last DISCOVERY_WINDOW_DAYS,
  // reaching back further only to fill a quiet rail (1.17).
  const [reviewCalls, threads, member] = await Promise.all([
    db.reviewItem.findMany({
      where: {
        seekingReviewers: true,
        status: ReviewItemStatus.open,
        submitterId: { not: userId },
        submitter: { suspended: false },
        volunteerOffers: { none: { userId } },
        invitees: { none: { userId } },
      },
      orderBy: { lastActivityAt: "desc" },
      take: HELP_CANDIDATES,
      select: {
        id: true,
        title: true,
        lastActivityAt: true,
        submitter: { select: { id: true, name: true, tier: true, profile: { select: { avatarUrl: true } } } },
        categories: { select: { category: { select: { name: true } } } },
        skills: { select: { skill: { select: { name: true } } } },
      },
    }),
    db.forumThread.findMany({
      where: {
        // Help requests, in any forum.
        isHelpRequest: true,
        // Never the Weekly Reflection forum's quote threads: they're prompts, not members asking.
        forum: { active: true, slug: { not: WEEKLY_REFLECTION_FORUM_SLUG } },
        removed: false,
        isGroupMessage: false,
        // Help requests can't be invite-only, but never rely on that here.
        visibility: ForumThreadVisibility.community,
        authorId: { not: userId },
        author: { suspended: false },
        posts: { none: { authorId: userId } },
      },
      orderBy: { createdAt: "desc" },
      take: HELP_CANDIDATES,
      select: {
        id: true,
        title: true,
        createdAt: true,
        author: { select: { id: true, name: true, tier: true, profile: { select: { avatarUrl: true } } } },
        forum: { select: { slug: true, category: { select: { communityId: true } } } },
        categories: { select: { category: { select: { name: true } } } },
        skills: { select: { skill: { select: { name: true } } } },
      },
    }),
    getMemberCommunityContext(userId),
  ]);
  const isPrivileged = user.role === Role.admin || user.role === Role.moderator;

  const items: (SpotlightItem & { at: number })[] = [];
  for (const item of reviewCalls) {
    // The expertise the submitter asked for comes first, so a skill match is the one the subtitle names.
    const fields = matchingFields(
      [...item.skills.map(({ skill }) => skill.name), ...item.categories.map(({ category }) => category.name)],
      terms,
    );
    items.push({
      id: item.id,
      title: item.title,
      subtitle: withField(`${displayName(item.submitter.name)} wants reviewers`, fields),
      inField: fields.length > 0,
      href: `/review-feedback/${item.id}`,
      actionLabel: "Volunteer to review",
      author: authorOf(item.submitter),
      at: item.lastActivityAt.getTime(),
    });
  }
  for (const thread of threads) {
    // A help request in a community forum only reaches members who can open it.
    if (!isForumAccessibleToMember(thread.forum, member, isPrivileged)) continue;
    // The skills the author asked for come first, so a skill match is the one the subtitle names.
    const fields = matchingFields(
      [...thread.skills.map(({ skill }) => skill.name), ...thread.categories.map(({ category }) => category.name)],
      terms,
    );
    items.push({
      id: thread.id,
      title: thread.title,
      subtitle: withField(`${displayName(thread.author.name)} is asking for help`, fields),
      inField: fields.length > 0,
      href: `/forums/${thread.forum.slug}/${thread.id}`,
      actionLabel: "Offer help",
      author: authorOf(thread.author),
      at: thread.createdAt.getTime(),
    });
  }
  const ordered = fieldFirst(items, Date.now());
  if (ordered.length === 0) return null;
  const shown: SpotlightItem[] = ordered.slice(0, limit).map(withoutAt);
  return {
    // The first item keys the card: a new request makes a new card.
    key: `help:${shown[0].id}`,
    kind: "help",
    eyebrow: "Can you help?",
    title: helpRailTitle(ordered.length, ordered.filter((item) => item.inField).length),
    items: shown,
    seeAll: { label: "See all help requests", href: "/whats-new?type=help" },
  };
}

/** How many help requests and open review calls the help rail looks back through, each (1.21; was 100). */
const HELP_CANDIDATES = 500;
/** How many waiting threads the unanswered rail looks back through (1.21). */
const UNANSWERED_CANDIDATES = 500;

/**
 * The newest threads still waiting for replies (1.22): at most
 * MAX_OTHER_PARTICIPANTS people other than the author have a live post in them
 * (1.21 allowed none), and the viewer has no live post in them. Found in the
 * database itself rather than by checking a batch of recent threads, so newer
 * threads never push an older one out. `others` is how many other people have
 * posted, for the ordering. A From the Web article's thread needs a live post
 * besides its automatic opening one (clicking Discuss alone isn't a
 * conversation). Only the cheap exclusions are here; unansweredCard applies
 * the rest.
 */
async function waitingThreads(userId: string): Promise<Map<string, number>> {
  const rows = await db.$queryRaw<{ id: string; others: number }[]>`
    SELECT t."id", (
      SELECT COUNT(DISTINCT p."authorId")::int FROM "forum_posts" p
      WHERE p."threadId" = t."id" AND p."removed" = false AND p."authorId" <> t."authorId"
    ) AS "others"
    FROM "forum_threads" t
    WHERE t."removed" = false
      AND t."isHelpRequest" = false
      AND t."isGroupMessage" = false
      AND t."authorId" <> ${userId}
      AND (
        SELECT COUNT(DISTINCT p."authorId") FROM "forum_posts" p
        WHERE p."threadId" = t."id" AND p."removed" = false AND p."authorId" <> t."authorId"
      ) <= ${MAX_OTHER_PARTICIPANTS}
      AND NOT EXISTS (
        SELECT 1 FROM "forum_posts" mine
        WHERE mine."threadId" = t."id" AND mine."removed" = false AND mine."authorId" = ${userId}
      )
      -- A From the Web article's thread opens with an automatic "share your thoughts" post from whoever clicked
      -- Discuss: it only counts once someone (the starter included) has posted something real after that.
      AND (
        t."externalArticleId" IS NULL
        OR EXISTS (
          SELECT 1 FROM "forum_posts" reply
          WHERE reply."threadId" = t."id" AND reply."removed" = false
            AND reply."id" <> (
              SELECT opening."id" FROM "forum_posts" opening
              WHERE opening."threadId" = t."id"
              ORDER BY opening."createdAt" ASC, opening."id" ASC
              LIMIT 1
            )
        )
      )
    ORDER BY t."createdAt" DESC
    LIMIT ${UNANSWERED_CANDIDATES}
  `;
  return new Map(rows.map((row) => [row.id, Number(row.others)]));
}

/**
 * Waiting to hear from you: forum threads at most MAX_OTHER_PARTICIPANTS people
 * besides their author have posted in, and the member hasn't (waitingThreads,
 * 1.22; before it, only threads nobody else had posted in). Threads nobody else
 * has posted in come first (waitingFirst). Those whose categories (or forum's category) match the member
 * come first, naming the field, then every other one (1.18); each group keeps
 * the last DISCOVERY_WINDOW_DAYS (60 since 1.21), topped up with older ones to 10 (fieldFirst, 1.17). Never help requests (the help card has
 * those), never removed, invite-only or group-message threads, never one in a
 * community forum the member can't open, never the member's own, and never an
 * event's or library item's discussion (From the Web article discussions do count, since 2026-12-17). No See all
 * link: the rail sends up to RAIL_UNANSWERED_MAX_ITEMS and shows the rest in place (railFooter, 1.21).
 */
async function unansweredCard(user: UserModel, terms: Set<string>, limit = CARD_MAX_ITEMS): Promise<SpotlightCard | null> {
  const waiting = await waitingThreads(user.id);
  if (waiting.size === 0) return null;
  const ids = Array.from(waiting.keys());
  const [threads, member] = await Promise.all([
    db.forumThread.findMany({
      where: {
        id: { in: ids },
        // Never the Weekly Reflection forum's quote threads: they're prompts, not members asking.
        forum: { active: true, slug: { not: WEEKLY_REFLECTION_FORUM_SLUG } },
        // Help requests are on the help card instead.
        isHelpRequest: false,
        removed: false,
        isGroupMessage: false,
        visibility: ForumThreadVisibility.community,
        eventId: null,
        knowledgeItemId: null,
        // A From the Web article's discussion counts (2026-12-17): a quiet one is waiting for thoughts like any
        // thread. Hiding the article marks its thread removed, so a hidden article's thread never shows.
        authorId: { not: user.id },
        author: { suspended: false },
      },
      orderBy: { createdAt: "desc" },
      select: {
        id: true,
        title: true,
        authorId: true,
        createdAt: true,
        author: { select: { id: true, name: true, tier: true, profile: { select: { avatarUrl: true } } } },
        forum: { select: { slug: true, name: true, category: { select: { communityId: true, name: true } } } },
        categories: { select: { category: { select: { name: true } } } },
      },
    }),
    getMemberCommunityContext(user.id),
  ]);
  const isPrivileged = user.role === Role.admin || user.role === Role.moderator;

  const items: (SpotlightItem & { at: number; others: number })[] = [];
  for (const thread of threads) {
    if (!isForumAccessibleToMember(thread.forum, member, isPrivileged)) continue;
    const names = [...thread.categories.map(({ category }) => category.name), ...(thread.forum.category ? [thread.forum.category.name] : [])];
    const fields = matchingFields(names, terms);
    items.push({
      id: thread.id,
      title: thread.title,
      subtitle: withField(`${displayName(thread.author.name)} in ${thread.forum.name}`, fields),
      inField: fields.length > 0,
      href: `/forums/${thread.forum.slug}/${thread.id}`,
      actionLabel: "Reply",
      author: authorOf(thread.author),
      at: thread.createdAt.getTime(),
      others: waiting.get(thread.id) ?? 0,
    });
  }
  const ordered = waitingFirst(items, Date.now());
  if (ordered.length === 0) return null;
  // withoutAt keeps only the item fields, so `others` stays on the server.
  const shown: SpotlightItem[] = ordered.slice(0, limit).map(withoutAt);
  return {
    key: `unanswered:${shown[0].id}`,
    kind: "unanswered",
    eyebrow: "Waiting to hear from you",
    title: unansweredRailTitle(ordered.length, ordered.filter((item) => item.inField).length),
    // Some of these already have a reply or two (1.22), so not "Yours could be the first."
    body: "Your reply could be the one that helps.",
    items: shown,
  };
}

type DirectoryMatch = {
  userId: string;
  name: string | null;
  avatarUrl: string | null;
  tier: Tier | null;
  location: string | null;
  /** First signed in (the welcome shout-out's stamp, lib/auth.ts), or null if they never have. */
  firstSignedInAt: Date | null;
  sharedInterests: string[];
  sharedExpertise: string[];
  shared: string[];
  /** Their interest areas and tagged skills the viewer doesn't share (New members shows these after the shared ones). */
  otherInterests: string[];
  otherExpertise: string[];
  openTo: string[];
  /** The viewer's latest Inbox thread with this member, if they're already in touch. */
  threadId: string | null;
};

/**
 * Members the viewer already has an Inbox conversation with, either way,
 * mapped to their most recent thread's id. People cards still show them,
 * with "See last message" in place of "Send a hello", and a second
 * introduction to them is refused (§4.19).
 */
export async function inboxThreadsByMember(userId: string): Promise<Map<string, string>> {
  const rows = await db.inboxMessage.findMany({
    where: { OR: [{ senderId: userId }, { recipientId: userId }] },
    select: { id: true, parentId: true, senderId: true, recipientId: true },
    orderBy: { createdAt: "desc" },
  });
  const threads = new Map<string, string>();
  for (const row of rows) {
    const other = row.senderId === userId ? row.recipientId : row.senderId;
    if (!threads.has(other)) threads.set(other, row.parentId ?? row.id);
  }
  return threads;
}

/**
 * Directory-listed members (not suspended, Directory tier, not the member)
 * who share at least one interest area or tagged skill with the member, with
 * what they share. Members who opted out of the Directory are never returned.
 * With `firstSignedInSince`, only members who first signed in since then; with
 * `anyone`, those members whether or not they share anything (New members), newest first.
 * With `openTo`, only members open to that, whether or not they share anything (Mentors available).
 */
async function directoryMatches(
  userId: string,
  profile: MemberProfile,
  opts: { firstSignedInSince?: Date; anyone?: boolean; openTo?: OpenToTag } = {},
): Promise<DirectoryMatch[]> {
  const { firstSignedInSince, openTo } = opts;
  const anyone = opts.anyone ?? !!openTo;
  const skillIds = profile.skills.map(({ skill }) => skill.id);
  const overlap = [
    ...(profile.interestAreas.length > 0 ? [{ interestAreas: { hasSome: profile.interestAreas } }] : []),
    ...(skillIds.length > 0 ? [{ skills: { some: { skillId: { in: skillIds } } } }] : []),
  ];
  if (!anyone && overlap.length === 0) return [];
  const threads = await inboxThreadsByMember(userId);
  const rows = await db.profile.findMany({
    where: {
      userId: { not: userId },
      listInDirectory: true,
      user: {
        tier: { in: DIRECTORY_TIERS },
        suspended: false,
        ...(firstSignedInSince ? { welcomeAnnouncementSentAt: { gte: firstSignedInSince } } : {}),
      },
      ...(anyone ? {} : { OR: overlap }),
      ...(openTo ? { openTo: { has: openTo } } : {}),
    },
    ...(anyone && !openTo ? { orderBy: { user: { welcomeAnnouncementSentAt: "desc" as const } } } : {}),
    take: 200,
    select: {
      userId: true,
      avatarUrl: true,
      city: true,
      countryRegion: true,
      interestAreas: true,
      openTo: true,
      skills: { select: { skillId: true, skill: { select: { name: true } } } },
      user: { select: { name: true, tier: true, welcomeAnnouncementSentAt: true } },
    },
  });
  const myAreas = new Set<InterestArea>(profile.interestAreas);
  const mySkills = new Set(skillIds);
  return rows
    .map((row) => {
      const sharedInterests = row.interestAreas.filter((area) => myAreas.has(area)).map((area) => INTEREST_AREA_LABELS[area]);
      const sharedExpertise = row.skills.filter(({ skillId }) => mySkills.has(skillId)).map(({ skill }) => skill.name);
      const otherInterests = row.interestAreas.filter((area) => !myAreas.has(area)).map((area) => INTEREST_AREA_LABELS[area]);
      const otherExpertise = row.skills.filter(({ skillId }) => !mySkills.has(skillId)).map(({ skill }) => skill.name);
      return {
        userId: row.userId,
        name: row.user.name,
        avatarUrl: getProfileAvatarUrl(row.avatarUrl),
        tier: row.user.tier,
        location: [row.city?.trim(), row.countryRegion?.trim()].filter(Boolean).join(", ") || null,
        firstSignedInAt: row.user.welcomeAnnouncementSentAt,
        openTo: row.openTo,
        sharedInterests,
        sharedExpertise,
        shared: [...sharedInterests, ...sharedExpertise],
        otherInterests,
        otherExpertise,
        threadId: threads.get(row.userId) ?? null,
      };
    });
}

/**
 * "See all" for the people rails: the Directory's matching tab, with no filter on (2026-12-16). Shared interests
 * matches interests or expertise, like this rail; the old `?interest=` filter dropped members who share only expertise.
 */
function directorySeeAll(pane: "sharedInterests" | "newMembers" | "mentors"): { label: string; href: string } {
  if (pane === "mentors") return { label: "See all in the Directory", href: `/members?openTo=${OpenToTag.mentoring}` };
  return { label: "See all in the Directory", href: `/members?pane=${pane}` };
}

function personItem(match: DirectoryMatch, extra?: string): SpotlightItem {
  const shared = match.shared.slice(0, 2).join(", ");
  return {
    id: match.userId,
    title: displayName(match.name),
    subtitle: [shared ? `Shares ${shared}` : null, extra].filter(Boolean).join(" · ") || undefined,
    href: `/members/${match.userId}`,
  };
}

/** More shared interest areas and tagged skills first. */
function mostInCommon(a: DirectoryMatch, b: DirectoryMatch): number {
  return b.shared.length - a.shared.length;
}

/** Members the viewer hasn't talked to yet come first; ones already in an Inbox conversation after them. */
function inTouchLast(a: DirectoryMatch, b: DirectoryMatch): number {
  return Number(a.threadId !== null) - Number(b.threadId !== null);
}

/** All of a member's "open to" choices in profile order, the viewer's match (if given) first. */
function openToFor(match: DirectoryMatch, preferred?: string): SpotlightPerson["openTo"] {
  const ticked = OPEN_TO_OPTIONS.filter((tag) => match.openTo.includes(tag));
  ticked.sort((a, b) => Number(b === preferred) - Number(a === preferred));
  return ticked.map((tag) => ({ label: OPEN_TO_LABELS[tag], match: tag === preferred }));
}

/** At most this many interest/expertise pills on a New members row: everything shared, then their others up to this. */
const NEW_MEMBER_MAX_TOPICS = 6;

function person(match: DirectoryMatch, preferredOpenTo?: string, withOthers = false): SpotlightPerson {
  const room = Math.max(0, NEW_MEMBER_MAX_TOPICS - match.shared.length);
  const otherInterests = withOthers ? match.otherInterests.slice(0, room) : [];
  const otherExpertise = withOthers ? match.otherExpertise.slice(0, room - otherInterests.length) : [];
  return {
    id: match.userId,
    name: displayName(match.name),
    avatarUrl: match.avatarUrl,
    tier: match.tier,
    profileHref: `/members/${match.userId}`,
    location: match.location,
    sharedInterests: match.sharedInterests,
    sharedExpertise: match.sharedExpertise,
    openTo: openToFor(match, preferredOpenTo),
    ...(otherInterests.length > 0 ? { otherInterests } : {}),
    ...(otherExpertise.length > 0 ? { otherExpertise } : {}),
    ...(match.threadId ? { conversationHref: `/inbox?item=${match.threadId}` } : {}),
  };
}

/** The "open to" choice that matches the viewer: experts look for mentees, everyone else for mentors. */
function preferredOpenToOf(profile: MemberProfile): string {
  return profile.careerStage === "expert" ? "being_mentored" : "mentoring";
}

/**
 * New members: everyone who first signed in during the last 30 days (NEW_MEMBER_WINDOW_DAYS, the Directory's New members window; not when their account was made: the
 * welcome shout-out's stamp, set on their first signed-in visit once they have a name), whether or not they share
 * anything with the viewer. Most in common first; each shows what they share, then their other interests.
 */
async function newMembersCard(userId: string, profile: MemberProfile, limit = CARD_MAX_PEOPLE): Promise<SpotlightCard | null> {
  const matches = await directoryMatches(userId, profile, { firstSignedInSince: new Date(Date.now() - NEW_MEMBER_WINDOW_DAYS * DAY_MS), anyone: true });
  if (matches.length === 0) return null;
  // Most in common first (2026-12-12), then newest; members already in touch after the rest.
  matches.sort((a, b) => inTouchLast(a, b) || mostInCommon(a, b) || (b.firstSignedInAt?.getTime() ?? 0) - (a.firstSignedInAt?.getTime() ?? 0));
  const shown = matches.slice(0, limit);
  return {
    key: `new-members:${shown[0].userId}`,
    kind: "new-members",
    eyebrow: "Greet new members",
    title: `They joined in the last ${NEW_MEMBER_WINDOW_DAYS} days. A quick hello makes a big difference.`,
    body: "A quick hello makes a big difference in someone's first week.",
    items: shown.map((match) => personItem(match)),
    people: shown.map((match) => person(match, preferredOpenToOf(profile), true)),
    seeAll: directorySeeAll("newMembers"),
  };
}

/**
 * Mentors available (2026-12-23): every Directory-listed member open to
 * mentoring others, whether or not they share anything with the viewer, so
 * a member can find a mentor outside their current interests. Most in common
 * first, then a weekly rotation; members already in touch after the rest.
 * They're left out of Start a conversation, so nobody is listed twice.
 */
async function mentorsCard(
  userId: string,
  profile: MemberProfile,
  week: string,
  limit = CARD_MAX_PEOPLE,
): Promise<{ card: SpotlightCard | null; mentorIds: Set<string> }> {
  const matches = await directoryMatches(userId, profile, { openTo: OpenToTag.mentoring });
  const mentorIds = new Set(matches.map((match) => match.userId));
  if (matches.length === 0) return { card: null, mentorIds };
  matches.sort((a, b) => inTouchLast(a, b) || mostInCommon(a, b) || weeklyRank(a.userId, week) - weeklyRank(b.userId, week));
  const shown = matches.slice(0, limit);
  return {
    card: {
      key: `mentors:${week}`,
      kind: "mentors",
      eyebrow: "Mentors available",
      title: "Members happy to share what they know. Ask about mentoring.",
      items: shown.map((match) => personItem(match)),
      // Their "Mentoring others" pill first and highlighted, whatever the viewer's own career stage; then what
      // they share, then their other interests and expertise, which is what a member picks a mentor by.
      people: shown.map((match) => person(match, OpenToTag.mentoring, true)),
      seeAll: directorySeeAll("mentors"),
    },
    mentorIds,
  };
}

/**
 * Members who share your interests or expertise. Ranked by how much they
 * share; experts see members open to being mentored first among equals
 * (members open to mentoring are listed under Mentors available instead,
 * and the caller passes them in `exclude`). Among equal matches the
 * order rotates each week, and the card's key is the ISO week.
 */
async function peopleCard(
  userId: string,
  profile: MemberProfile,
  exclude: Set<string>,
  week: string,
  limit = CARD_MAX_PEOPLE,
): Promise<SpotlightCard | null> {
  const isExpert = profile.careerStage === "expert";
  const preferredOpenTo = preferredOpenToOf(profile);
  const matches = (await directoryMatches(userId, profile)).filter((match) => !exclude.has(match.userId));
  if (matches.length === 0) return null;
  const score = (match: DirectoryMatch) => match.shared.length * 2 + (match.openTo.includes(preferredOpenTo) ? 1 : 0);
  // Most in common first (2026-12-12); the mentoring match only breaks ties.
  matches.sort((a, b) => inTouchLast(a, b) || mostInCommon(a, b) || score(b) - score(a) || weeklyRank(a.userId, week) - weeklyRank(b.userId, week));
  const shown = matches.slice(0, limit);
  const noteFor = (match: DirectoryMatch) =>
    match.openTo.includes(preferredOpenTo) ? (isExpert ? "Looking for guidance" : "Open to mentoring") : undefined;
  return {
    key: `people:${week}`,
    kind: "people",
    eyebrow: "Start a conversation",
    title: "These members share your interests.",
    items: shown.map((match) => personItem(match, noteFor(match))),
    people: shown.map((match) => person(match, preferredOpenTo)),
    seeAll: directorySeeAll("sharedInterests"),
  };
}

function onboardingCards(input: {
  user: UserModel;
  profileComplete: boolean;
  interestAreas: InterestArea[];
  hasPosted: boolean;
  helpButtonsLaunchedAt: Date | null;
}): SpotlightCard[] {
  const { user, profileComplete, interestAreas, hasPosted, helpButtonsLaunchedAt } = input;
  const now = Date.now();
  const cards: SpotlightCard[] = [];

  if (user.requiresProfileOnboarding && !profileComplete) {
    cards.push({
      key: "onboarding:profile",
      kind: "onboarding",
      eyebrow: "Welcome",
      title: "Welcome to NASIHA! 👋 Let's get your profile ready.",
      body: "Add your interests and expertise so members can find you, and so we can suggest mentors and people in your field.",
      items: [],
      action: { label: "Finish my profile", href: "/profile" },
    });
  }

  const accountAgeDays = (now - user.createdAt.getTime()) / DAY_MS;
  if (profileComplete && accountAgeDays < INTRO_WINDOW_DAYS && !hasPosted) {
    cards.push({
      key: "onboarding:intro",
      kind: "onboarding",
      eyebrow: "Say hello",
      title: "Would you like to introduce yourself to the community?",
      body: "We welcomed you on the feed. Say hello and tell members what you work on and what you'd like to learn.",
      items: [],
      action: { label: "Write an intro", href: "/post/new?intro=1" },
    });
  }

  if (!user.requiresProfileOnboarding && interestAreas.length === 0) {
    cards.push({
      key: "onboarding:interests",
      kind: "onboarding",
      eyebrow: "Get matched",
      title: "Tell me what you're into, and I'll find your people.",
      body: "Add your interests to get matched with mentors, members and questions in your field.",
      items: [],
      action: { label: "Add interests", href: "/profile#interest-areas" },
    });
  }

  if (helpButtonsLaunchedAt && now - helpButtonsLaunchedAt.getTime() < LAUNCH_WINDOW_DAYS * DAY_MS) {
    cards.push({
      key: LAUNCH_CARD_KEY,
      kind: "launch",
      eyebrow: "New on NASIHA",
      title: "Something new: you can now ask for help, or offer it.",
      body: "Find a mentor or a reviewer, or let members know what you can help with. You'll always find these under the + button.",
      items: [],
    });
  }

  return cards;
}

/**
 * The discovery cards (help, unanswered, people, mentors, new-members) that apply to
 * this member, each holding at most `limits` items or people. The Spotlight
 * tab's rails, its new counts and the All feed's summary row all come from
 * here, so they follow the same matching and visibility rules.
 */
async function discoveryCards(
  user: UserModel,
  profile: MemberProfile,
  limits: { items: number; people: number; unanswered?: number },
): Promise<SpotlightCard[]> {
  // The §4.3 banner is showing: matching needs profile data, so no people cards yet.
  const bannerShowing = user.requiresProfileOnboarding && !isProfileComplete(profile);
  // Friend-tier members can't open the Directory, so people cards would dead-end for them.
  const canUseDirectory = !!user.tier && DIRECTORY_TIERS.includes(user.tier);
  const terms = memberMatchTerms(profile);
  const peopleAllowed = canUseDirectory && !bannerShowing;

  const week = isoWeek(new Date());
  const [help, unanswered, newMembers, mentors] = await Promise.all([
    helpCard(user, terms, limits.items),
    unansweredCard(user, terms, limits.unanswered ?? limits.items),
    peopleAllowed ? newMembersCard(user.id, profile, limits.people) : Promise.resolve(null),
    peopleAllowed ? mentorsCard(user.id, profile, week, limits.people) : Promise.resolve({ card: null, mentorIds: new Set<string>() }),
  ]);
  // New members and mentors each have their own rail; Start a conversation lists everyone else.
  // Every mentor is left out, not just the ones on screen, so a mentor past the rail's cap doesn't turn up here instead.
  const { card: mentorsRail, mentorIds } = mentors;
  const people = peopleAllowed
    ? await peopleCard(user.id, profile, new Set([...(newMembers?.items.map((item) => item.id) ?? []), ...Array.from(mentorIds)]), week, limits.people)
    : null;
  return [help, unanswered, people, mentorsRail, newMembers].filter((card): card is SpotlightCard => card !== null);
}

/**
 * The Spotlight tab's rails (1.13): the discovery cards, up to
 * RAIL_MAX_ITEMS each, in rail order. Read-only: building them never records
 * anything (no seen state, no showings).
 */
export async function getSpotlightRails(user: UserModel): Promise<SpotlightRailsData> {
  const profile = await getOrCreateProfile(user.id);
  // The unanswered rail sends more than it shows, for "Show N more questions" (1.21).
  const cards = await discoveryCards(user, profile, { items: RAIL_MAX_ITEMS, people: RAIL_MAX_ITEMS, unanswered: RAIL_UNANSWERED_MAX_ITEMS });
  return { rails: spotlightRails(cards), careerStage: profile.careerStage, firstName: firstNameOf(user.name) };
}

/**
 * How many Spotlight tab items are new for this member, per kind (1.15): the
 * items in their rails, built with the same visibility rules as the rails,
 * that they haven't had on screen yet. Lights the dot on the Spotlight pill
 * and feeds the All feed's summary row. Read-only.
 */
export async function getSpotlightNewCounts(user: UserModel): Promise<SpotlightNewCounts> {
  return (await getSpotlightSummary(user)).counts;
}

/**
 * The All feed's Spotlight summary row (1.16; a carousel since 1.20), built
 * on the same new counts as the pill's dot: per-kind new counts and totals,
 * one slide per category with anything in it, and whether the member's ×
 * still hides it (an opted_out card state on a key naming the new items, so
 * it holds on every device; it lapses after SUMMARY_DISMISS_DAYS, and
 * anything new brings the row back sooner). Read-only.
 */
export async function getSpotlightSummary(user: UserModel): Promise<SpotlightSummary> {
  const [{ rails }, seenRows] = await Promise.all([
    getSpotlightRails(user),
    db.spotlightSeenItem.findMany({ where: { userId: user.id }, select: { kind: true, itemId: true } }),
  ]);
  const seen = new Set(seenRows.map((row) => seenItemKey(row.kind, row.itemId)));
  const counts = spotlightNewCounts(rails, seen);
  const newRefs = spotlightNewItems(rails, seen);
  const key = summaryKey(counts, newRefs);
  const dismissals = await db.engagementCardState.findMany({
    where: {
      userId: user.id,
      cardKey: { startsWith: SUMMARY_KEY_PREFIX },
      outcome: EngagementCardOutcome.opted_out,
      updatedAt: { gte: new Date(Date.now() - SUMMARY_DISMISS_DAYS * DAY_MS) },
    },
    select: { cardKey: true, updatedAt: true },
  });
  return {
    counts,
    ...summaryContent(rails, newRefs),
    key,
    dismissed: summaryDismissed(key, counts.total, dismissals),
    firstName: firstNameOf(user.name),
  };
}

/**
 * Records the rail items the Spotlight tab just put on screen for this
 * member (1.15), so they stop counting as new on every device. Items seen
 * again get a fresh seenAt; rows not seen for SEEN_ITEM_TTL_DAYS are pruned.
 * Only ever the given member's own rows.
 */
export async function recordSpotlightVisit(userId: string, items: SpotlightSeenRef[]): Promise<void> {
  const now = new Date();
  const unique = Array.from(new Map(items.map((item) => [seenItemKey(item.kind, item.id), item])).values());
  await db.$transaction([
    db.spotlightSeenItem.deleteMany({ where: { userId, seenAt: { lt: new Date(now.getTime() - SEEN_ITEM_TTL_DAYS * DAY_MS) } } }),
    db.spotlightSeenItem.createMany({
      data: unique.map((item) => ({ userId, kind: item.kind, itemId: item.id, seenAt: now })),
      skipDuplicates: true,
    }),
    ...(unique.length > 0
      ? [
          db.spotlightSeenItem.updateMany({
            where: { userId, OR: unique.map((item) => ({ kind: item.kind, itemId: item.id })) },
            data: { seenAt: now },
          }),
        ]
      : []),
  ]);
}

/** The member's Spotlight card states (one row per card key), for the nudge schedule. */
async function cardStates(userId: string): Promise<Map<string, EngagementCardStateLite>> {
  const rows = await db.engagementCardState.findMany({
    where: { userId },
    select: { cardKey: true, outcome: true, showCount: true, lastShownAt: true },
  });
  return new Map<string, EngagementCardStateLite>(rows.map((row) => [row.cardKey, row]));
}

/** The onboarding and launch cards whose conditions hold for this member right now (before their schedules). */
async function nudgeCandidates(user: UserModel, profile: MemberProfile): Promise<SpotlightCard[]> {
  const [settings, postCount, threadCount] = await Promise.all([
    db.siteSettings.findUnique({ where: { id: 1 }, select: { helpButtonsLaunchedAt: true } }),
    db.forumPost.count({ where: { authorId: user.id } }),
    db.forumThread.count({ where: { authorId: user.id, isGroupMessage: false } }),
  ]);
  return onboardingCards({
    user,
    profileComplete: isProfileComplete(profile),
    interestAreas: profile.interestAreas,
    hasPosted: postCount + threadCount > 0,
    helpButtonsLaunchedAt: settings?.helpButtonsLaunchedAt ?? null,
  });
}

/**
 * Every card that applies to this member right now (onboarding and launch
 * cards, plus one discovery card per kind at card size), plus the member's
 * card states. Lets tests check each card's content directly.
 */
export async function getSpotlightCandidates(user: UserModel): Promise<{
  candidates: SpotlightCard[];
  states: Map<string, EngagementCardStateLite>;
  careerStage: string | null;
}> {
  const profile = await getOrCreateProfile(user.id);
  const [onboarding, discovery, states] = await Promise.all([
    nudgeCandidates(user, profile),
    discoveryCards(user, profile, { items: CARD_MAX_ITEMS, people: CARD_MAX_PEOPLE }),
    cardStates(user.id),
  ]);
  return { candidates: [...onboarding, ...discovery], states, careerStage: profile.careerStage };
}

/**
 * The onboarding or launch card due for this member, shown inline at the top
 * of What's New's All feed (§4.19, 1.14), or null. Only the nudge queries run
 * (no discovery cards). Read-only: a showing is only counted when the member
 * dismisses or acts on the card.
 */
export async function getSpotlightNudge(user: UserModel): Promise<SpotlightNudgeData> {
  const profile = await getOrCreateProfile(user.id);
  const [candidates, states] = await Promise.all([nudgeCandidates(user, profile), cardStates(user.id)]);
  return { card: selectNudge(candidates, states, new Date()), careerStage: profile.careerStage };
}

/** Onboarding/launch keys, the only ones whose showings are counted. */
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

async function launchRunning(): Promise<boolean> {
  const settings = await db.siteSettings.findUnique({ where: { id: 1 }, select: { helpButtonsLaunchedAt: true } });
  const launchedAt = settings?.helpButtonsLaunchedAt;
  return !!launchedAt && Date.now() - launchedAt.getTime() < LAUNCH_WINDOW_DAYS * DAY_MS;
}

/**
 * Records what the member did with a Spotlight card. One row per (member, key):
 * - shown: onboarding/launch only, counts a showing for the spaced schedule
 *   (the inline card's × or its button);
 * - seen: a discovery card came up on screen (the Spotlight tab);
 * - acted: an item, See all or the primary button was tapped. Overrides seen.
 *   For the launch card this is only recorded while the launch is running,
 *   so a click before launch can't hide the card later;
 * - opted_out: "Don't remind me" on an onboarding/launch card.
 * A "seen" never downgrades an earlier acted/opted_out.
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
    if (action === "acted" && cardKey === LAUNCH_CARD_KEY && !(await launchRunning())) return;
    const outcome = action === "acted" ? EngagementCardOutcome.acted : EngagementCardOutcome.opted_out;
    await upsertCardState({ where, create: { userId, cardKey, outcome }, update: { outcome } });
    return;
  }
  // seen: onboarding cards count showings instead, so this is a no-op for them.
  if (isRepeatingKey(cardKey)) return;
  await upsertCardState({ where, create: { userId, cardKey, outcome: EngagementCardOutcome.dismissed }, update: {} });
}
