import "server-only";
import { db } from "@/lib/db";
import { SYSTEM_CLERK_USER_ID_PREFIX } from "@/lib/system-user-id";
import { pickPersona, topCounts, unionMinutes, type WrapCommunityStats, type WrapPerson, type WrapStats } from "@/lib/wrap";

const TOP_TOPICS = 3;
const TOP_PEOPLE = 3;

type CategoryLinks = { categories: { category: { name: string } }[] };
const categoryNames = (row: CategoryLinks | null | undefined) => (row ? row.categories.map((c) => c.category.name) : []);
const CATEGORIES = { categories: { select: { category: { select: { name: true } } } } } as const;

/**
 * One member's Nasiha Wrap stats for activity in [start, end) (PRD §4.21).
 * Only things the member took part in count: sessions they were recorded at,
 * their own library items, threads, replies and reviews, their own confirmed
 * ledger rows, and their own work's opens by others. So nothing restricted
 * they couldn't see is ever counted, and the stats name no content at all,
 * only topics and the people the member met. Removed and unpublished content,
 * cancelled events and 1:1s that weren't accepted are left out. Lantern Tower
 * game runs (GameRun) are deliberately never read.
 */
export async function computeWrapStats(userId: string, period: { start: Date; end: Date }): Promise<WrapStats> {
  const inPeriod = { gte: period.start, lt: period.end };

  const ownThreadWhere = {
    authorId: userId,
    removed: false,
    isGroupMessage: false,
    // Discussion threads made automatically for an event, library item or web article aren't the member's own posts.
    eventId: null,
    knowledgeItemId: null,
    externalArticleId: null,
  };

  const [
    attendances,
    presences,
    meetings,
    ledger,
    libraryItems,
    libraryOpens,
    threads,
    threadOpens,
    posts,
    reviewComments,
    reviewItemsSubmitted,
    newFollowers,
  ] = await Promise.all([
    db.attendance.findMany({
      where: { userId, occurrenceDate: inPeriod, event: { cancelledAt: null } },
      select: { role: true, eventId: true, occurrenceDate: true, event: { select: CATEGORIES } },
    }),
    db.meetingPresence.findMany({
      where: { userId, joinedAt: { lt: period.end }, leftAt: { not: null, gt: period.start } },
      select: { joinedAt: true, leftAt: true },
    }),
    db.meetingRequest.findMany({
      where: {
        status: "accepted",
        scheduledAt: inPeriod,
        OR: [{ senderId: userId }, { recipientId: userId }],
      },
      select: { senderId: true, recipientId: true },
    }),
    db.contributionLedger.groupBy({
      by: ["type"],
      where: { userId, type: { in: ["earned", "spent"] }, status: "confirmed", createdAt: inPeriod },
      _sum: { hours: true },
    }),
    db.knowledgeItem.findMany({
      where: { contributorId: userId, status: "published", publishedAt: inPeriod },
      select: { id: true, ...CATEGORIES },
    }),
    db.knowledgeItemView.count({
      where: {
        userId: { not: userId },
        createdAt: inPeriod,
        knowledgeItem: { contributorId: userId, status: "published" },
      },
    }),
    db.forumThread.findMany({
      where: { ...ownThreadWhere, createdAt: inPeriod },
      select: { id: true, ...CATEGORIES },
    }),
    db.threadView.count({
      where: { userId: { not: userId }, createdAt: inPeriod, thread: ownThreadWhere },
    }),
    db.forumPost.findMany({
      where: {
        authorId: userId,
        createdAt: inPeriod,
        removed: false,
        selfDeleted: false,
        thread: { removed: false, isGroupMessage: false },
      },
      select: { id: true, threadId: true, thread: { select: { authorId: true, ...CATEGORIES } } },
    }),
    db.reviewComment.findMany({
      where: { authorId: userId, createdAt: inPeriod, removed: false, reviewItem: { submitterId: { not: userId } } },
      select: { reviewItemId: true, reviewItem: { select: CATEGORIES } },
    }),
    db.reviewItem.findMany({
      where: { submitterId: userId, createdAt: inPeriod },
      select: { id: true, ...CATEGORIES },
    }),
    db.memberFollow.count({ where: { followedId: userId, createdAt: inPeriod } }),
  ]);

  // A thread's opening post is a ForumPost too; only the rest are replies.
  const ownThreadIds = Array.from(new Set(posts.filter((p) => p.thread.authorId === userId).map((p) => p.threadId)));
  const openingPosts =
    ownThreadIds.length === 0
      ? []
      : await db.forumPost.findMany({
          where: { threadId: { in: ownThreadIds } },
          orderBy: { createdAt: "asc" },
          distinct: ["threadId"],
          select: { id: true },
        });
  const openingPostIds = new Set(openingPosts.map((p) => p.id));
  const replies = posts.filter((p) => !openingPostIds.has(p.id));

  // People: members who were at the same sessions, and 1:1 counterparts.
  const sessionKeys = new Set(attendances.map((a) => `${a.eventId}|${a.occurrenceDate.toISOString()}`));
  const coAttendees =
    attendances.length === 0
      ? []
      : await db.attendance.findMany({
          where: {
            eventId: { in: Array.from(new Set(attendances.map((a) => a.eventId))) },
            occurrenceDate: inPeriod,
            userId: { not: userId },
          },
          select: { userId: true, eventId: true, occurrenceDate: true },
        });
  const personIds = [
    ...coAttendees.filter((a) => sessionKeys.has(`${a.eventId}|${a.occurrenceDate.toISOString()}`)).map((a) => a.userId),
    ...meetings.map((m) => (m.senderId === userId ? m.recipientId : m.senderId)).filter((id) => id !== userId),
  ];
  const candidates =
    personIds.length === 0
      ? []
      : await db.user.findMany({
          where: {
            id: { in: Array.from(new Set(personIds)) },
            suspended: false,
            name: { not: null },
            NOT: { clerkUserId: { startsWith: SYSTEM_CLERK_USER_ID_PREFIX } },
          },
          select: { id: true, name: true },
        });
  const names = new Map(candidates.map((u) => [u.id, u.name as string]));
  const topPeople: WrapPerson[] = topCounts(
    personIds.filter((id) => names.has(id)),
    TOP_PEOPLE,
  ).map((id) => ({ id, name: names.get(id)! }));

  const topTopics = topCounts(
    [
      ...attendances.flatMap((a) => categoryNames(a.event)),
      ...libraryItems.flatMap(categoryNames),
      ...threads.flatMap(categoryNames),
      ...replies.flatMap((p) => categoryNames(p.thread)),
      ...reviewComments.flatMap((c) => categoryNames(c.reviewItem)),
      ...reviewItemsSubmitted.flatMap(categoryNames),
    ],
    TOP_TOPICS,
  );

  const hoursOf = (type: string) => Math.abs(Number(ledger.find((row) => row.type === type)?._sum.hours ?? 0));

  const counts = {
    sessionsHosted: attendances.filter((a) => a.role === "host").length,
    sessionsAttended: attendances.filter((a) => a.role === "attendee").length,
    conferenceMinutes: unionMinutes(
      presences.map((p) => ({ start: p.joinedAt, end: p.leftAt! })),
      period.start,
      period.end,
    ),
    oneOnOnes: meetings.filter((m) => m.senderId !== m.recipientId).length,
    hoursEarned: Math.round(hoursOf("earned") * 100) / 100,
    hoursSpent: Math.round(hoursOf("spent") * 100) / 100,
    libraryItems: libraryItems.length,
    forumThreads: threads.length,
    forumReplies: replies.length,
    peerReviews: new Set(reviewComments.map((c) => c.reviewItemId)).size,
    reviewItemsSubmitted: reviewItemsSubmitted.length,
    opensOfWork: libraryOpens + threadOpens,
    newFollowers,
  };

  return { version: 1, ...counts, topTopics, topPeople, persona: pickPersona(counts) };
}

const NOT_SYSTEM = { NOT: { clerkUserId: { startsWith: SYSTEM_CLERK_USER_ID_PREFIX } } };

/**
 * The whole community's totals for [start, end), for the "Together, we…"
 * slide (PRD §4.21): computed once per wrap and cached on it. Counts and one
 * topic name only, never people or content. Sessions are distinct occurrences
 * with attendance at events that weren't cancelled; hours are confirmed
 * earned ledger rows; Library items are published ones; forum posts are
 * non-removed posts outside group messages; new members are members who
 * joined in the period. System accounts are left out throughout.
 */
export async function computeCommunityStats(period: { start: Date; end: Date }): Promise<WrapCommunityStats> {
  const inPeriod = { gte: period.start, lt: period.end };
  const publicThread = { removed: false, isGroupMessage: false };

  const [sessions, hours, libraryItems, forumPosts, newMembers, items, threads] = await Promise.all([
    db.attendance.groupBy({
      by: ["eventId", "occurrenceDate"],
      where: { occurrenceDate: inPeriod, event: { cancelledAt: null } },
    }),
    db.contributionLedger.aggregate({
      where: { type: "earned", status: "confirmed", createdAt: inPeriod, user: NOT_SYSTEM },
      _sum: { hours: true },
    }),
    db.knowledgeItem.count({ where: { status: "published", publishedAt: inPeriod } }),
    db.forumPost.count({
      where: { createdAt: inPeriod, removed: false, selfDeleted: false, thread: publicThread, author: NOT_SYSTEM },
    }),
    db.user.count({
      where: { createdAt: inPeriod, suspended: false, role: { in: ["member", "moderator", "admin"] }, ...NOT_SYSTEM },
    }),
    db.knowledgeItem.findMany({ where: { status: "published", publishedAt: inPeriod }, select: CATEGORIES }),
    db.forumThread.findMany({
      // Discussion threads made automatically for an event, library item or web article would count their topic twice.
      where: { createdAt: inPeriod, ...publicThread, eventId: null, knowledgeItemId: null, externalArticleId: null, author: NOT_SYSTEM },
      select: CATEGORIES,
    }),
  ]);

  const eventIds = Array.from(new Set(sessions.map((s) => s.eventId)));
  const events = eventIds.length
    ? await db.event.findMany({ where: { id: { in: eventIds } }, select: { id: true, ...CATEGORIES } })
    : [];
  const eventTopics = new Map(events.map((e) => [e.id, categoryNames(e)]));
  const [topTopic] = topCounts(
    [
      ...sessions.flatMap((s) => eventTopics.get(s.eventId) ?? []),
      ...items.flatMap(categoryNames),
      ...threads.flatMap(categoryNames),
    ],
    1,
  );

  return {
    version: 1,
    sessionsHeld: sessions.length,
    hoursExchanged: Math.round(Number(hours._sum.hours ?? 0) * 100) / 100,
    libraryItems,
    forumPosts,
    newMembers,
    topTopic: topTopic ?? null,
  };
}
