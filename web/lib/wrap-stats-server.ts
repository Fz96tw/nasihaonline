import "server-only";
import { db } from "@/lib/db";
import { SYSTEM_CLERK_USER_ID_PREFIX } from "@/lib/system-user-id";
import {
  pickPersona,
  rankPeople,
  topCounts,
  unionMinutes,
  WRAP_PEOPLE_POINTS,
  WRAP_STATS_VERSION,
  type WrapCommunityStats,
  type WrapPerson,
  type WrapPersonSignal,
  type WrapStats,
} from "@/lib/wrap";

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
 * only topics and the people the member spent time with (see peopleSignals).
 * Removed and unpublished content, cancelled events and 1:1s that weren't
 * accepted are left out. Lantern Tower game runs (GameRun) are deliberately
 * never read.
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
      select: { eventId: true, occurrenceDate: true, joinedAt: true, leftAt: true },
    }),
    db.meetingRequest.findMany({
      where: {
        status: "accepted",
        scheduledAt: inPeriod,
        OR: [{ senderId: userId }, { recipientId: userId }],
      },
      select: { senderId: true, recipientId: true, scheduledAt: true },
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
      select: {
        id: true,
        threadId: true,
        createdAt: true,
        parentPost: { select: { authorId: true } },
        thread: { select: { authorId: true, ...CATEGORIES } },
      },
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

  // People: the members the member spent the most time with.
  const signals = await peopleSignals(userId, period, { attendances, presences, meetings, posts, replies });
  const personIds = Array.from(new Set(signals.map((sig) => sig.userId)));
  const candidates =
    personIds.length === 0
      ? []
      : await db.user.findMany({
          where: {
            id: { in: personIds },
            suspended: false,
            name: { not: null },
            NOT: { clerkUserId: { startsWith: SYSTEM_CLERK_USER_ID_PREFIX } },
          },
          select: { id: true, name: true },
        });
  const names = new Map(candidates.map((u) => [u.id, u.name as string]));
  const topPeople: WrapPerson[] = rankPeople(
    signals.filter((sig) => names.has(sig.userId)),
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

  return { version: WRAP_STATS_VERSION, ...counts, topTopics, topPeople, persona: pickPersona(counts) };
}

const sessionKey = (eventId: string, occurrenceDate: Date) => `${eventId}|${occurrenceDate.toISOString()}`;

type Interval = { start: Date; end: Date };

/**
 * Everything that counts as time the member spent with another member in
 * [start, end), scored with WRAP_PEOPLE_POINTS for the people slide:
 *
 * - Sessions they were both at, once per person per session. The member was
 *   at a session if they were credited for it, were in its Conference room,
 *   or hosted the event (hosts are rarely credited, so hosting counts as being
 *   there). The other person was there if they were credited or in the room,
 *   or if they're the host of a session the member was at. Minutes in the room
 *   at the same time break ties. Cancelled events don't count.
 * - Accepted 1:1 meetings.
 * - Forum replies either way: a reply to someone's post, or a top-level reply
 *   in their thread (most replies aren't threaded under a post).
 * - Threads they both posted in, once per thread.
 *
 * Forum activity outside group messages and removed threads or posts only,
 * so it's all activity the member could see.
 */
async function peopleSignals(
  userId: string,
  period: { start: Date; end: Date },
  mine: {
    attendances: { eventId: string; occurrenceDate: Date }[];
    presences: { eventId: string; occurrenceDate: Date; joinedAt: Date; leftAt: Date | null }[];
    meetings: { senderId: string; recipientId: string; scheduledAt: Date | null }[];
    posts: { threadId: string }[];
    replies: { createdAt: Date; parentPost: { authorId: string } | null; thread: { authorId: string } }[];
  },
): Promise<WrapPersonSignal[]> {
  const inPeriod = { gte: period.start, lt: period.end };
  const isInPeriod = (d: Date) => d >= period.start && d < period.end;
  const signals: WrapPersonSignal[] = [];

  // --- Sessions
  const myIntervals = new Map<string, Interval[]>();
  const mySessions = new Set(mine.attendances.map((a) => sessionKey(a.eventId, a.occurrenceDate)));
  for (const p of mine.presences) {
    if (!p.leftAt || !isInPeriod(p.occurrenceDate)) continue;
    const key = sessionKey(p.eventId, p.occurrenceDate);
    mySessions.add(key);
    myIntervals.set(key, [...(myIntervals.get(key) ?? []), { start: p.joinedAt, end: p.leftAt }]);
  }
  const mySessionEventIds = Array.from(new Set(Array.from(mySessions, (key) => key.split("|")[0])));
  const hosted = await db.event.findMany({ where: { hostId: userId, cancelledAt: null }, select: { id: true } });
  const hostedIds = new Set(hosted.map((e) => e.id));
  const eventIds = Array.from(new Set([...mySessionEventIds, ...Array.from(hostedIds)]));

  if (eventIds.length > 0) {
    const others = { eventId: { in: eventIds }, occurrenceDate: inPeriod, userId: { not: userId }, event: { cancelledAt: null } };
    const [events, theirAttendances, theirPresences] = await Promise.all([
      db.event.findMany({ where: { id: { in: mySessionEventIds }, cancelledAt: null }, select: { id: true, hostId: true } }),
      db.attendance.findMany({ where: others, select: { userId: true, eventId: true, occurrenceDate: true } }),
      db.meetingPresence.findMany({
        where: { ...others, leftAt: { not: null } },
        select: { userId: true, eventId: true, occurrenceDate: true, joinedAt: true, leftAt: true },
      }),
    ]);
    const hostOf = new Map(events.map((e) => [e.id, e.hostId]));
    // A session of a cancelled event isn't one the member was at.
    const attended = (key: string) => mySessions.has(key) && hostOf.has(key.split("|")[0]);
    const shared = (eventId: string, key: string) => hostedIds.has(eventId) || attended(key);

    // person → session → when it was and their time in the room
    const together = new Map<string, Map<string, { at: Date; intervals: Interval[] }>>();
    const add = (personId: string, key: string, at: Date, interval?: Interval) => {
      const sessions = together.get(personId) ?? new Map<string, { at: Date; intervals: Interval[] }>();
      const session = sessions.get(key) ?? { at, intervals: [] };
      if (interval) session.intervals.push(interval);
      sessions.set(key, session);
      together.set(personId, sessions);
    };
    for (const a of theirAttendances) {
      const key = sessionKey(a.eventId, a.occurrenceDate);
      if (shared(a.eventId, key)) add(a.userId, key, a.occurrenceDate);
    }
    for (const p of theirPresences) {
      const key = sessionKey(p.eventId, p.occurrenceDate);
      if (shared(p.eventId, key)) add(p.userId, key, p.occurrenceDate, { start: p.joinedAt, end: p.leftAt! });
    }
    for (const key of Array.from(mySessions)) {
      const [eventId, iso] = key.split("|");
      const host = hostOf.get(eventId);
      if (host && host !== userId) add(host, key, new Date(iso));
    }

    const minutesOf = (intervals: Interval[]) => unionMinutes(intervals, period.start, period.end);
    for (const [personId, sessions] of Array.from(together)) {
      for (const [key, { at, intervals }] of Array.from(sessions)) {
        const mineHere = myIntervals.get(key) ?? [];
        // Overlap = |mine| + |theirs| − |mine ∪ theirs|.
        const minutes =
          mineHere.length && intervals.length
            ? Math.max(0, minutesOf(mineHere) + minutesOf(intervals) - minutesOf([...mineHere, ...intervals]))
            : 0;
        signals.push({ userId: personId, points: WRAP_PEOPLE_POINTS.session, minutes, at });
      }
    }
  }

  // --- 1:1 meetings
  for (const m of mine.meetings) {
    const other = m.senderId === userId ? m.recipientId : m.senderId;
    if (other !== userId && m.scheduledAt) signals.push({ userId: other, points: WRAP_PEOPLE_POINTS.meeting, at: m.scheduledAt });
  }

  // --- Forum: the member's replies to others, others' replies to the member, and threads both posted in
  for (const r of mine.replies) {
    const to = r.parentPost?.authorId ?? r.thread.authorId;
    if (to !== userId) signals.push({ userId: to, points: WRAP_PEOPLE_POINTS.reply, at: r.createdAt });
  }
  const visiblePost = { createdAt: inPeriod, removed: false, selfDeleted: false, thread: { removed: false, isGroupMessage: false } };
  const myThreadIds = Array.from(new Set(mine.posts.map((p) => p.threadId)));
  const [toMe, alongside] = await Promise.all([
    db.forumPost.findMany({
      where: {
        ...visiblePost,
        authorId: { not: userId },
        OR: [{ parentPost: { authorId: userId } }, { parentPostId: null, thread: { authorId: userId } }],
      },
      select: { authorId: true, createdAt: true },
    }),
    myThreadIds.length === 0
      ? []
      : db.forumPost.findMany({
          where: { ...visiblePost, threadId: { in: myThreadIds }, authorId: { not: userId } },
          select: { authorId: true, threadId: true, createdAt: true },
        }),
  ]);
  for (const r of toMe) signals.push({ userId: r.authorId, points: WRAP_PEOPLE_POINTS.reply, at: r.createdAt });
  const sharedThreads = new Map<string, WrapPersonSignal>();
  for (const p of alongside) {
    const key = `${p.authorId}|${p.threadId}`;
    const seen = sharedThreads.get(key);
    if (!seen || p.createdAt > seen.at) sharedThreads.set(key, { userId: p.authorId, points: WRAP_PEOPLE_POINTS.sharedThread, at: p.createdAt });
  }
  signals.push(...Array.from(sharedThreads.values()));

  return signals;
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
