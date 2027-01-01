import "server-only";
import { getPresenceMinutes } from "@/lib/meeting-presence-server";
import { randomBytes, randomUUID } from "node:crypto";
import { db } from "@/lib/db";
import { INBOX_TIERS, type DirectoryMember } from "@/lib/members";
import { getDirectoryMembersByIds } from "@/lib/members-server";
import {
  PUBLIC_DEFAULT_EVENT_MS,
  REMINDER_LEAD_MS,
  publicReminderStateOf,
  reminderStateOf,
  type ReminderSession,
} from "@/lib/session-reminders";
import {
  EventType,
  EventVisibility,
  NotificationType,
  RecordingOrigin,
  RecurrenceFrequency,
  Role,
  RSVPStatus,
  AttendanceRole,
  EventRegistrationSource,
} from "@/lib/generated/prisma/enums";
import type { Prisma } from "@/lib/generated/prisma/client";
import type { UserModel } from "@/lib/generated/prisma/models/User";
import type {
  DashboardUpcomingEvent,
  EventCategoryOption,
  EventNotificationBroadcastItem,
  EventAttendeeMessageItem,
  EventRegistrationAttendee,
  EventCoHostMember,
  EventRosterMember,
  EventRsvpAttendee,
  EventWithRsvp,
  MemberEvent,
  MemberHostedEvent,
  PublicEvent,
  WeekStripEvent,
} from "@/lib/events";
import { EVENTS_FORUM_SLUG } from "@/lib/forums";
import { DIRECTORY_TIERS } from "@/lib/members";
import { ensureCommunityMembership, getMemberCommunityContext, type MemberCommunityContext } from "@/lib/profile-server";
import { createLiveKitRoom, getRoomMetadata } from "@/lib/livekit";
import { createNotification } from "@/lib/notifications-server";
import { deleteRecordingObject } from "@/lib/recordings-storage";
import {
  ICS_ORGANIZER_EMAIL,
  type IcsAttachment,
  sendEventAnnouncementEmail,
  sendEventInviteEmail,
  sendEventLifecycleEmail,
  sendEventRegistrationReminderEmail,
  sendEventAttendeeMessageEmail,
  sendRsvpConfirmationEmail,
} from "@/lib/email";
import { formatEventDateTime, formatEventTime } from "@/lib/format-date";
import { getBroadcastEmailSettings } from "@/lib/settings";
import { createForumPost } from "@/lib/forums-server";
import { enqueueForumThreadIndexSync } from "@/lib/queues/search-index-queue";
import { buildRRule, buildRRuleString, describeRecurrence, expandOccurrences, type RecurrenceInput } from "@/lib/recurrence";
import { guestAccessExpired } from "@/lib/event-guest-access";
import { guestDisplayName, splitGuestAddresses } from "@/lib/guest-address";
import { guestJoinInviteUrl } from "@/lib/guest-membership";
import {
  deleteEventHeroImage,
  deleteMeetingMessageImage,
  getEventHeroImageUrl,
  getMeetingMessageImageUrl,
  getProfileAvatarUrl,
  uploadEventHeroImage,
  uploadMeetingMessageImage,
  UploadValidationError,
} from "@/lib/storage";

// Absolute, not relative — a discussion thread's first post
// (startEventDiscussion, below) needs a real URL for lib/linkify.tsx's
// linkifyText to turn into a clickable link; it only matches absolute
// http(s) URLs.
const APP_URL = process.env.NEXT_PUBLIC_APP_URL ?? "";

// ===== Recurring events (§4.6) — shared expansion helpers =====

const RECURRENCE_SELECT = { frequency: true, interval: true, byWeekday: true, until: true } as const;

/** The event fields buildEventIcs needs — shared by every emailed calendar invite/update/cancel. */
type IcsEventFields = Omit<Parameters<typeof buildEventIcs>[0], "invite">;

type RecurrenceRow = {
  frequency: RecurrenceFrequency;
  interval: number;
  byWeekday: number[];
  until: Date | null;
};

function toRecurrenceInput(recurrence: RecurrenceRow): RecurrenceInput {
  return {
    frequency: recurrence.frequency,
    interval: recurrence.interval,
    byWeekday: recurrence.byWeekday,
    until: recurrence.until,
  };
}

/**
 * Derives which meetLinkSource an already-created event is currently using
 * — there's no stored `meetLinkSource` column (only create-time input), so
 * this is inferred from which underlying field is populated. A legacy
 * Google Meet event (auto-generated before Google Meet was retired; it
 * still carries a googleEventId and its Meet meetingUrl) is just a stored
 * link now, i.e. "manual". Shared by getEventForEdit (to default the edit
 * form's selector correctly) and updateEvent (Meeting Platform Switching,
 * to detect an actual change).
 */
function deriveMeetLinkSource(event: {
  meetingUrl: string | null;
  livekitRoomName: string | null;
}): "manual" | "livekit" | "none" {
  if (event.livekitRoomName) return "livekit";
  if (event.meetingUrl) return "manual";
  return "none";
}

/**
 * Turns one Event row into one or more listing rows: a non-recurring event
 * passes through unchanged (1:1, same as before recurring events existed);
 * a recurring event's EventRecurrence rule is expanded into every
 * occurrence within [rangeStart, rangeEnd], each becoming its own row with
 * a synthetic occurrenceId. Occurrences aren't materialized as separate
 * Event rows in the database — see EventRecurrence's schema comment — so
 * every read path that lists events must call this rather than mapping
 * rows 1:1.
 */
function expandEventForListing<
  T extends { id: string; startsAt: Date; endsAt: Date | null; recurrence: RecurrenceRow | null },
>(
  event: T,
  rangeStart: Date,
  rangeEnd: Date,
): Array<T & { occurrenceStart: Date; occurrenceEnd: Date | null; occurrenceId: string; isRecurring: boolean }> {
  if (!event.recurrence) {
    return [
      { ...event, occurrenceStart: event.startsAt, occurrenceEnd: event.endsAt, occurrenceId: event.id, isRecurring: false },
    ];
  }
  const occurrences = expandOccurrences(event, toRecurrenceInput(event.recurrence), rangeStart, rangeEnd, {
    limit: 200,
  });
  return occurrences.map((occurrence) => ({
    ...event,
    occurrenceStart: occurrence.occurrenceStart,
    occurrenceEnd: occurrence.occurrenceEnd,
    occurrenceId: occurrence.occurrenceId,
    isRecurring: true,
  }));
}

const MONTH_MS = 1000 * 60 * 60 * 24 * 30;

/** How far back the public/member /events listings look for events that have started but may still be running. */
const LISTING_LOOKBACK_MS = 12 * 60 * 60_000;

/**
 * Whether an occurrence belongs in an "upcoming" listing: it hasn't started
 * yet, OR it's in progress — its scheduled start has passed, its scheduled end
 * (PUBLIC_DEFAULT_EVENT_MS after the start when there's no end time) hasn't, and
 * a LiveKit meeting hasn't actually ended. The live-events strip/drawer link
 * their "+N more" to /events, so an event that's running right now has to be
 * findable there (it used to drop off the moment it started).
 */
function isUpcomingOrInProgress(
  occurrenceStart: Date,
  occurrenceEnd: Date | null,
  meetingEndedAt: Date | null,
  now: Date,
): boolean {
  const start = occurrenceStart.getTime();
  if (start >= now.getTime()) return true;
  const end = occurrenceEnd?.getTime() ?? start + PUBLIC_DEFAULT_EVENT_MS;
  return end > now.getTime() && !meetingEndedForOccurrence(meetingEndedAt, start);
}

/**
 * A recurring master's own `startsAt` can be long in the past for a
 * still-ongoing series (e.g. a weekly halaqa that started a year ago) — the
 * plain `startsAt: { gte: now }` filter every listing query used before
 * recurring events existed would wrongly exclude it. OR'd alongside that
 * filter (via AND with the rest of a query's where clause) so a recurring
 * master with a past startsAt but a still-active (or unbounded) `until` is
 * still fetched; expandEventForListing does the real per-occurrence date
 * filtering afterward.
 */
function recurringSeriesStillActiveOrUpcoming(now: Date): Prisma.EventWhereInput {
  return {
    OR: [
      { startsAt: { gte: now } },
      {
        recurrence: { isNot: null },
        OR: [{ recurrence: { until: null } }, { recurrence: { until: { gte: now } } }],
      },
    ],
  };
}

/**
 * Whether an event (the whole series, for a recurring one) is over — a
 * one-off once its end (or, with no end, its start) has passed; a recurring
 * series only once its `until` has, an unbounded one never. Same series
 * notion as recurringSeriesStillActiveOrUpcoming above. Drives the
 * invited-member copy: there's nothing left to RSVP to once this is true.
 */
export function hasEventEnded(
  event: { startsAt: Date; endsAt: Date | null; recurrence: { until: Date | null } | null },
  now = new Date(),
): boolean {
  if (event.recurrence) return !!event.recurrence.until && event.recurrence.until < now;
  return (event.endsAt ?? event.startsAt) < now;
}

// ===== Community-based-categorization initiative, objective 5 — event visibility gating =====

// Re-exported so existing importers (feed-server.ts) keep working —
// getMemberCommunityContext now lives in lib/profile-server.ts (shared with
// forums-server.ts, which would otherwise circularly import this file, since
// events-server.ts already imports createForumPost from forums-server.ts).
export { getMemberCommunityContext, type MemberCommunityContext };

// Reused by every query that needs to render community/category badges
// (PublicEvent.communities/categories) — a single shared select shape
// rather than each call site inventing its own subset, since gating
// (isEventVisibleToMember below) also needs the community ids out of it.
const EVENT_COMMUNITIES_CATEGORIES_SELECT = {
  communities: { select: { community: { select: { id: true, name: true, slug: true } } } },
  categories: { select: { category: { select: { id: true, name: true, slug: true } } } },
} as const;

type EventWithCommunitiesCategories = {
  communities: { community: { id: string; name: string; slug: string } }[];
  categories: { category: { id: string; name: string; slug: string } }[];
};

function toEventBadges(event: EventWithCommunitiesCategories): {
  communities: { id: string; name: string; slug: string }[];
  categories: { id: string; name: string; slug: string }[];
} {
  return {
    communities: event.communities.map((c) => c.community),
    categories: event.categories.map((c) => c.category),
  };
}

/**
 * Object-level predicate for an already-loaded event: does `visibility:
 * community` grant this member visibility? Callers OR this in alongside
 * their own host/invitee checks, same style as the pre-existing
 * `event.visibility === EventVisibility.community` boolean expressions this
 * replaces. An event with zero tagged communities is grandfathered visible
 * to everyone (every event that predates this objective); once tagged,
 * visibility narrows to members whose own communities intersect, or who
 * follow all. A signed-out visitor (`member === null`) never matches a
 * tagged event.
 */
export function isEventVisibleToMember(
  event: { visibility: EventVisibility; communities: { community: { id: string } }[] },
  member: MemberCommunityContext | null,
): boolean {
  if (event.visibility !== EventVisibility.community) return false;
  if (event.communities.length === 0) return true;
  if (!member) return false;
  if (member.followsAllCommunities) return true;
  const communityIds = event.communities.map((c) => c.community.id);
  return communityIds.some((id) => member.communityIds.includes(id));
}

/**
 * Query-level counterpart to isEventVisibleToMember — spread alongside
 * `visibility: EventVisibility.community` in a where clause's OR branch
 * (never used standalone, since it says nothing about `invited` events).
 * `{}` (no extra restriction) for a member who follows all communities, or
 * for `member === null` — a signed-out visitor, or the rare signed-in
 * member with no profile row yet. Per PRD §4.6, a `visibility: community`
 * event is "fully public"; the topic-community tag (community-based-
 * categorization initiative) is a categorization/browse-filter label, not
 * an audience-restriction mechanism — that's what `Event.visibility:
 * invited` is for — so it must never narrow what an anonymous visitor to
 * the public /events listing can see. A signed-in member who follows only
 * specific communities still gets narrowed to an untagged (grandfathered)
 * event OR one tagged with a community they belong to.
 */
export function communityVisibilityWhere(member: MemberCommunityContext | null): Prisma.EventWhereInput {
  if (!member || member.followsAllCommunities) return {};
  const memberCommunityIds = member.communityIds;
  return {
    OR: [
      { communities: { none: {} } },
      ...(memberCommunityIds.length > 0 ? [{ communities: { some: { communityId: { in: memberCommunityIds } } } }] : []),
    ],
  };
}

/**
 * Shared recipient resolution for a community event's member-wide
 * notification broadcast (createEvent's automatic send, and
 * resendEventNotifications' manual one below) — replaces two copies of the
 * same "every active member" query. `communityIds` empty (legacy/untagged
 * event) keeps the pre-existing "everyone" behavior; tagged narrows to
 * members whose profile follows all communities or belongs to one of the
 * tagged ones.
 */
async function getCommunityEventRecipients(
  communityIds: string[],
  excludeUserId: string,
): Promise<{ id: string; email: string; name: string | null }[]> {
  return db.user.findMany({
    where: {
      role: { in: [Role.member, Role.moderator, Role.admin] },
      tier: { not: null },
      id: { not: excludeUserId },
      ...(communityIds.length > 0
        ? {
            profile: {
              OR: [{ followsAllCommunities: true }, { communities: { some: { communityId: { in: communityIds } } } }],
            },
          }
        : {}),
    },
    select: { id: true, email: true, name: true },
  });
}

/**
 * An event's invite list, re-resolved against the same Directory
 * eligibility that gates mentions/Directory search (§4.5/§4.8/§4.13): ids
 * that aren't eligible (a Friend-tier or delisted member) or are the host
 * are silently dropped rather than erroring. Used for every visibility —
 * restricted events and public/members-only events with invited members.
 */
async function resolveEligibleInvitees(
  userIds: string[],
  hostId: string,
): Promise<{ id: string; email: string; name: string | null }[]> {
  if (userIds.length === 0) return [];
  return db.user.findMany({
    where: {
      id: { in: userIds, notIn: [hostId] },
      tier: { in: DIRECTORY_TIERS },
      profile: { listInDirectory: true },
    },
    select: { id: true, email: true, name: true },
  });
}

/** A public event's "new event" broadcast minus its invited members, who get the personal invitation instead — never both. */
function withoutInvitees<T extends { id: string }>(recipients: T[], invitees: { id: string }[]): T[] {
  if (invitees.length === 0) return recipients;
  const invitedIds = new Set(invitees.map((user) => user.id));
  return recipients.filter((user) => !invitedIds.has(user.id));
}

export async function getEventCategories(): Promise<EventCategoryOption[]> {
  return db.knowledgeCategory.findMany({ orderBy: { name: "asc" } });
}

// The server-side enforcement point for public event visibility (§4.6):
// meetingUrl and deidentificationConfirmed are never selected here, so no
// caller of this function — page or API route — can leak them to an
// unauthenticated visitor by accident. Member-only fields (RSVP state, the
// gated meeting link) are added by a later objective's own query, not this
// one. Signed-out visitor (no member context) only ever sees a legacy,
// untagged event — communityVisibilityWhere(null) reduces to
// `{communities:{none:{}}}`.
export async function getPublicUpcomingEvents(): Promise<PublicEvent[]> {
  const now = new Date();
  const lookback = new Date(now.getTime() - LISTING_LOOKBACK_MS);
  const rangeEnd = new Date(now.getTime() + 6 * MONTH_MS);
  const events = await db.event.findMany({
    where: {
      visibility: EventVisibility.community,
      cancelledAt: null,
      // Save as Draft initiative — a draft is only ever visible to its host.
      publishedAt: { not: null },
      // AND'd explicitly rather than spread side by side — both
      // communityVisibilityWhere and recurringSeriesStillActiveOrUpcoming
      // return their own top-level OR, and spreading two OR-bearing
      // fragments into the same object silently drops the first (the
      // second's key wins).
      AND: [communityVisibilityWhere(null), recurringSeriesStillActiveOrUpcoming(lookback)],
    },
    select: {
      id: true,
      title: true,
      subtitle: true,
      description: true,
      type: true,
      startsAt: true,
      endsAt: true,
      meetingEndedAt: true,
      open: true,
      heroImageUrl: true,
      host: { select: { name: true } },
      recurrence: { select: RECURRENCE_SELECT },
      ...EVENT_COMMUNITIES_CATEGORIES_SELECT,
    },
    orderBy: { startsAt: "asc" },
  });

  return events
    .flatMap((event) => expandEventForListing(event, lookback, rangeEnd))
    .filter((event) => isUpcomingOrInProgress(event.occurrenceStart, event.occurrenceEnd, event.meetingEndedAt, now))
    .sort((a, b) => a.occurrenceStart.getTime() - b.occurrenceStart.getTime())
    .map((event) => ({
      id: event.occurrenceId,
      title: event.title,
      subtitle: event.subtitle,
      description: event.description,
      type: event.type,
      startsAt: event.occurrenceStart.toISOString(),
      endsAt: event.occurrenceEnd?.toISOString() ?? null,
      open: event.open,
      ...toEventBadges(event),
      heroImageUrl: getEventHeroImageUrl(event.heroImageUrl),
      hostName: event.host.name,
      seriesId: event.id,
      isRecurring: event.isRecurring,
      recurrenceSummary: event.recurrence ? describeRecurrence(toRecurrenceInput(event.recurrence)) : null,
    }));
}

/**
 * Which events a signed-out visitor (or crawler) can open at
 * /events/[eventId]. Shared by getPublicEventById and the sitemap so the
 * two can't disagree (SEO objective 51c2e8d6). Community tags don't hide an
 * event from visitors: communityVisibilityWhere(null) is {} by design.
 */
export const PUBLIC_EVENT_WHERE = {
  visibility: EventVisibility.community,
  cancelledAt: null,
  // Save as Draft initiative — a draft is only ever visible to its host.
  publishedAt: { not: null },
  ...communityVisibilityWhere(null),
} satisfies Prisma.EventWhereInput;

/** Whether /events/[eventId] resolves for a signed-out visitor — gates the member detail page's Share button so it never hands out a link that 404s (drafts, invite-only, cancelled). */
export async function isEventPubliclyVisible(eventId: string): Promise<boolean> {
  const count = await db.event.count({ where: { id: eventId, ...PUBLIC_EVENT_WHERE } });
  return count > 0;
}

/** sitemap.xml entries for every event in PUBLIC_EVENT_WHERE, past ones included. */
export async function getPublicEventSitemapEntries(): Promise<{ id: string; lastModified: Date }[]> {
  const events = await db.event.findMany({
    where: PUBLIC_EVENT_WHERE,
    select: { id: true, updatedAt: true },
    orderBy: { startsAt: "desc" },
  });
  return events.map((event) => ({ id: event.id, lastModified: event.updatedAt }));
}

// /events/[eventId] — the public detail page for a signed-out visitor.
// Open to any event, not just `open: true` ones — a members-only event's
// detail page is still visible to a signed-out visitor (title,
// description, host, date), it just can't offer Register (registration is
// only for `open` events); PublicEventDetail branches its CTA on
// event.open to draw that line instead of this query. Same field
// selection as getPublicUpcomingEvents (meetingUrl and
// deidentificationConfirmed are never selected here regardless), no
// startsAt filter so a past event reached via a saved/shared link still
// resolves.
export async function getPublicEventById(eventId: string): Promise<PublicEvent | null> {
  const event = await db.event.findFirst({
    where: { id: eventId, ...PUBLIC_EVENT_WHERE },
    select: {
      id: true,
      title: true,
      subtitle: true,
      description: true,
      type: true,
      startsAt: true,
      endsAt: true,
      open: true,
      heroImageUrl: true,
      host: { select: { name: true } },
      recurrence: { select: RECURRENCE_SELECT },
      ...EVENT_COMMUNITIES_CATEGORIES_SELECT,
    },
  });
  if (!event) return null;

  return {
    id: event.id,
    title: event.title,
    subtitle: event.subtitle,
    description: event.description,
    type: event.type,
    startsAt: event.startsAt.toISOString(),
    endsAt: event.endsAt?.toISOString() ?? null,
    open: event.open,
    ...toEventBadges(event),
    heroImageUrl: getEventHeroImageUrl(event.heroImageUrl),
    hostName: event.host.name,
    seriesId: event.id,
    isRecurring: event.recurrence !== null,
    recurrenceSummary: event.recurrence ? describeRecurrence(toRecurrenceInput(event.recurrence)) : null,
  };
}

// /events for a signed-in viewer (§4.6): same public fields — meetingUrl is
// still never selected here, so a member who hasn't RSVP'd (or RSVP'd but
// is viewing the public listing rather than /calendar) can't see it — plus
// this viewer's own RSVP state, so the "Join to RSVP" CTA can drive an
// actual RSVP toggle for members-only events. userId null (no session)
// always yields rsvped: false. `communityIds`/`categorySlug` are the
// CommunityCategoryFilter's browse filter (community-based-categorization
// initiative, objective 5) — separate from (and applied on top of) the
// visibility gate below: a member always sees every event they're allowed
// to see, this just narrows which of those are returned.
export async function getEventsForViewer(
  userId: string | null,
  filterParams?: { communityIds?: string[]; categorySlug?: string },
): Promise<EventWithRsvp[]> {
  const now = new Date();
  const lookback = new Date(now.getTime() - LISTING_LOOKBACK_MS);
  const rangeEnd = new Date(now.getTime() + 6 * MONTH_MS);
  const member = await getMemberCommunityContext(userId);
  const events = await db.event.findMany({
    where: {
      cancelledAt: null,
      // Save as Draft initiative — applies even to the viewer's own draft:
      // this is the general browse feed, not the owner's "my activity"
      // view, so a draft stays out of it regardless of who's asking (see
      // getEventsHostedByMember for the host-always-sees-own-drafts path).
      publishedAt: { not: null },
      ...(filterParams?.categorySlug ? { categories: { some: { category: { slug: filterParams.categorySlug } } } } : {}),
      ...(filterParams?.communityIds?.length
        ? {
            OR: [
              { communities: { some: { communityId: { in: filterParams.communityIds } } } },
              ...(userId ? [{ rsvps: { some: { userId, status: RSVPStatus.going } } }] : []),
            ],
          }
        : {}),
      AND: [
        {
          OR: [
            { visibility: EventVisibility.community, ...communityVisibilityWhere(member) },
            ...(userId
              ? [
                  { hostId: userId },
                  { invitees: { some: { userId } } },
                  { rsvps: { some: { userId, status: RSVPStatus.going } } },
                ]
              : []),
          ],
        },
        recurringSeriesStillActiveOrUpcoming(lookback),
      ],
    },
    select: {
      id: true,
      title: true,
      subtitle: true,
      description: true,
      type: true,
      startsAt: true,
      endsAt: true,
      meetingEndedAt: true,
      open: true,
      heroImageUrl: true,
      visibility: true,
      host: { select: { name: true } },
      rsvps: userId ? { where: { userId, status: RSVPStatus.going }, select: { id: true } } : false,
      recurrence: { select: RECURRENCE_SELECT },
      ...EVENT_COMMUNITIES_CATEGORIES_SELECT,
    },
    orderBy: { startsAt: "asc" },
  });

  return events
    .flatMap((event) => expandEventForListing(event, lookback, rangeEnd))
    .filter((event) => isUpcomingOrInProgress(event.occurrenceStart, event.occurrenceEnd, event.meetingEndedAt, now))
    .sort((a, b) => a.occurrenceStart.getTime() - b.occurrenceStart.getTime())
    .map((event) => ({
      id: event.occurrenceId,
      title: event.title,
      subtitle: event.subtitle,
      description: event.description,
      type: event.type,
      startsAt: event.occurrenceStart.toISOString(),
      endsAt: event.occurrenceEnd?.toISOString() ?? null,
      open: event.open,
      ...toEventBadges(event),
      heroImageUrl: getEventHeroImageUrl(event.heroImageUrl),
      hostName: event.host.name,
      rsvped: userId ? event.rsvps.length > 0 : false,
      visibility: event.visibility,
      seriesId: event.id,
      isRecurring: event.isRecurring,
      recurrenceSummary: event.recurrence ? describeRecurrence(toRecurrenceInput(event.recurrence)) : null,
    }));
}

/** How far either side of now What's New's events strip fetches every occurrence — wider than a week so any viewer timezone's Monday–Sunday is covered; the client trims to the exact week. */
const WEEK_STRIP_WINDOW_MS = 8 * 24 * 60 * 60_000;
/** How far ahead the strip's "Upcoming" tail (after this week) reaches. */
const WEEK_STRIP_UPCOMING_MS = 183 * 24 * 60 * 60_000; // ~6 months

/**
 * What's New's events strip: every published, non-cancelled event occurrence
 * this member can see within WEEK_STRIP_WINDOW_MS of now, earliest first,
 * including ones already over (the strip shows them as done) — then, out to
 * WEEK_STRIP_UPCOMING_MS ahead, the strip's "Upcoming" tail, where a
 * recurring series contributes only its next occurrence so a daily series
 * can't flood it. Same visibility rule as getEventsForViewer — a community
 * event the member's communities allow, or one they host, co-host, are
 * invited to, or RSVP'd going to — plus the feed's "Show only my
 * communities" narrowing via `communityIds` (an RSVP'd-going event always
 * stays, same as /events).
 */
export async function getWeekStripEvents(userId: string, communityIds?: string[]): Promise<WeekStripEvent[]> {
  const now = new Date();
  const rangeStart = new Date(now.getTime() - WEEK_STRIP_WINDOW_MS);
  const weekRangeEnd = new Date(now.getTime() + WEEK_STRIP_WINDOW_MS);
  const rangeEnd = new Date(now.getTime() + WEEK_STRIP_UPCOMING_MS);
  const member = await getMemberCommunityContext(userId);
  const events = await db.event.findMany({
    where: {
      cancelledAt: null,
      publishedAt: { not: null },
      host: { suspended: false },
      AND: [
        {
          OR: [
            { visibility: EventVisibility.community, ...communityVisibilityWhere(member) },
            { hostId: userId },
            { coHosts: { some: { userId } } },
            { invitees: { some: { userId } } },
            { rsvps: { some: { userId, status: RSVPStatus.going } } },
          ],
        },
        ...(communityIds?.length
          ? [
              {
                OR: [
                  { communities: { some: { communityId: { in: communityIds } } } },
                  { rsvps: { some: { userId, status: RSVPStatus.going } } },
                ],
              },
            ]
          : []),
        {
          OR: [
            { startsAt: { gte: rangeStart, lte: rangeEnd } },
            {
              recurrence: { isNot: null },
              startsAt: { lte: rangeEnd },
              OR: [{ recurrence: { until: null } }, { recurrence: { until: { gte: rangeStart } } }],
            },
          ],
        },
      ],
    },
    select: {
      id: true,
      title: true,
      subtitle: true,
      startsAt: true,
      endsAt: true,
      meetingEndedAt: true,
      heroImageUrl: true,
      host: { select: { name: true } },
      coHosts: { select: { user: { select: { name: true, suspended: true } } }, orderBy: { createdAt: "asc" } },
      recurrence: { select: RECURRENCE_SELECT },
    },
    orderBy: { startsAt: "asc" },
    take: 200,
  });

  const seenUpcomingSeries = new Set<string>();
  return events
    .flatMap((event) => expandEventForListing(event, rangeStart, rangeEnd))
    .filter((event) => event.occurrenceStart >= rangeStart && event.occurrenceStart <= rangeEnd)
    .sort((a, b) => a.occurrenceStart.getTime() - b.occurrenceStart.getTime())
    .filter((event) => {
      // Past the week window, one (the next) occurrence per series.
      if (event.occurrenceStart <= weekRangeEnd) return true;
      if (seenUpcomingSeries.has(event.id)) return false;
      seenUpcomingSeries.add(event.id);
      return true;
    })
    .map((event) => ({
      id: event.occurrenceId,
      seriesId: event.id,
      title: event.title,
      subtitle: event.subtitle,
      hostName: event.host.name,
      coHostNames: event.coHosts
        .filter((coHost) => !coHost.user.suspended && coHost.user.name)
        .map((coHost) => coHost.user.name as string),
      startsAt: event.occurrenceStart.toISOString(),
      endsAt: event.occurrenceEnd?.toISOString() ?? null,
      imageUrl: getEventHeroImageUrl(event.heroImageUrl),
      meetingEnded: meetingEndedForOccurrence(event.meetingEndedAt, event.occurrenceStart.getTime()),
      href: event.isRecurring
        ? `/calendar/${event.id}?occurrence=${encodeURIComponent(event.occurrenceStart.toISOString())}`
        : `/calendar/${event.id}`,
    }));
}

// /calendar (§4.6) — the one place meetingUrl is ever exposed, and only for
// events this member has RSVP'd `going` to. meetingUrl is always fetched
// (unlike the public queries above) since gating happens here, per-row,
// rather than by omitting the column.
//
// Deliberately not filtered by startsAt — the Month tab needs to keep
// showing past events when browsing to earlier months (and past events
// earlier in the current month), not just what's still upcoming. The
// "Upcoming List" tab derives its own future-only view client-side
// (CalendarView) rather than this query doing it server-side.
// Resolves what a list view can hand out for an occurrence's recording: the
// Meet Drive URL if that's how it was recorded (always one artifact, so
// partCount is 1), otherwise every ready LiveKit segment — watchHref points
// at the earliest one, with partCount telling the caller whether that's the
// whole recording or just "Part 1" of several (a LiveKit meeting can have
// several since any attendee can start/stop the in-meeting Record control
// repeatedly). Callers should route to the full detail page instead of
// watchHref when partCount > 1, since that's the only place every part is
// listed.
function resolveEventRecordingLink(
  eventId: string,
  recordings: { id: string; origin: RecordingOrigin; objectKey: string | null; recordingUrl: string | null; startedAt: Date | null }[],
): { watchHref: string | null; partCount: number } {
  const meet = recordings.find((recording) => recording.origin === RecordingOrigin.meet && recording.recordingUrl !== null);
  if (meet) return { watchHref: meet.recordingUrl, partCount: 1 };
  const readySegments = recordings
    .filter((recording) => recording.origin === RecordingOrigin.livekit && recording.objectKey !== null)
    .sort((a, b) => (a.startedAt?.getTime() ?? 0) - (b.startedAt?.getTime() ?? 0));
  if (readySegments.length === 0) return { watchHref: null, partCount: 0 };
  return { watchHref: `/api/events/${eventId}/recording/${readySegments[0].id}`, partCount: readySegments.length };
}

export async function getMemberEvents(userId: string): Promise<MemberEvent[]> {
  // Recurring events have no month-cursor param to bound expansion by the
  // month actually being browsed (FullCalendar fetches this whole dataset
  // once) — a fixed 6-months-back/6-months-forward window is a generous
  // middle ground: a member browsing further than that in either direction
  // simply won't see recurring occurrences there, an accepted v1 gap.
  // One-off events keep passing through unfiltered, exactly as before.
  const now = new Date();
  const rangeStart = new Date(now.getTime() - 6 * MONTH_MS);
  const rangeEnd = new Date(now.getTime() + 6 * MONTH_MS);
  const member = await getMemberCommunityContext(userId);
  const events = await db.event.findMany({
    where: {
      cancelledAt: null,
      // Save as Draft initiative — applies even to the viewer's own draft:
      // a draft (with a placeholder/unfinished date) shouldn't appear mixed
      // into the dated calendar grid, even for its own host (find it via
      // /my-posts instead).
      publishedAt: { not: null },
      OR: [
        { visibility: EventVisibility.community, ...communityVisibilityWhere(member) },
        { hostId: userId },
        { invitees: { some: { userId } } },
        { rsvps: { some: { userId, status: RSVPStatus.going } } },
      ],
    },
    select: {
      id: true,
      title: true,
      subtitle: true,
      description: true,
      type: true,
      startsAt: true,
      endsAt: true,
      open: true,
      heroImageUrl: true,
      meetingUrl: true,
      livekitRoomName: true,
      visibility: true,
      forumThread: { select: { id: true, _count: { select: { posts: true } } } },
      hostId: true,
      host: { select: { name: true } },
      rsvps: { where: { userId, status: RSVPStatus.going }, select: { id: true } },
      recurrence: { select: RECURRENCE_SELECT },
      invitees: { where: { userId }, select: { userId: true } },
      recordings: {
        select: { id: true, occurrenceDate: true, origin: true, objectKey: true, recordingUrl: true, startedAt: true },
      },
      ...EVENT_COMMUNITIES_CATEGORIES_SELECT,
      // Going RSVPs (members) plus EventRegistrations (non-members) — same
      // merge as getEventEngagementForAdmin's attendee/interest count.
      _count: {
        select: {
          rsvps: { where: { status: RSVPStatus.going } },
          registrations: true,
          views: true,
        },
      },
    },
    orderBy: { startsAt: "asc" },
  });

  return events
    .flatMap((event) => expandEventForListing(event, rangeStart, rangeEnd))
    .sort((a, b) => a.occurrenceStart.getTime() - b.occurrenceStart.getTime())
    .map((event) => {
      const rsvped = event.rsvps.length > 0;
      // Same occurrence-match + visibility gate as getMemberEventById's
      // canViewRecording — a boolean is enough here since the Past Events
      // list only needs to know whether to show the badge, not the URL.
      const occurrenceRecordings = event.recordings.filter(
        (recording) => recording.occurrenceDate.getTime() === event.occurrenceStart.getTime(),
      );
      const canViewRecording =
        rsvped || event.hostId === userId || (event.visibility === EventVisibility.invited && event.invitees.length > 0);
      const hasRecording =
        canViewRecording &&
        occurrenceRecordings.some((recording) =>
          recording.origin === RecordingOrigin.meet ? recording.recordingUrl !== null : recording.objectKey !== null,
        );
      const recordingLink = canViewRecording
        ? resolveEventRecordingLink(event.id, occurrenceRecordings)
        : { watchHref: null, partCount: 0 };
      return {
        id: event.occurrenceId,
        title: event.title,
        subtitle: event.subtitle,
        description: event.description,
        type: event.type,
        startsAt: event.occurrenceStart.toISOString(),
        endsAt: event.occurrenceEnd?.toISOString() ?? null,
        open: event.open,
        ...toEventBadges(event),
        heroImageUrl: getEventHeroImageUrl(event.heroImageUrl),
        hostId: event.hostId,
        hostName: event.host.name,
        rsvped,
        // This listing query filters cancelledAt: null above, so every result here is live.
        cancelled: false,
        // The host can always join their own meeting — they never auto-RSVP
        // to their own event, so gating this on `rsvped` alone would hide it
        // from the one person who definitely needs it.
        meetingUrl: rsvped || event.hostId === userId ? event.meetingUrl : null,
        livekitRoomName: rsvped || event.hostId === userId ? event.livekitRoomName : null,
        // Not surfaced on the list view, only the single-event detail page
        // (getMemberEventById below) — a recording is a post-meeting artifact
        // a member would look for on the event itself, not while browsing.
        recordingUrl: null,
        recordingWatchHref: recordingLink.watchHref,
        recordingPartCount: recordingLink.partCount,
        liveKitRecordingSegments: [],
        chatTranscriptPostId: null,
        meetingEndedAt: null,
        hasRecording,
        attendeeCount: event._count.rsvps + event._count.registrations,
        forumThreadId: event.forumThread?.id ?? null,
        forumReplyCount: event.forumThread ? event.forumThread._count.posts - 1 : null,
        viewCount: event._count.views,
        visibility: event.visibility,
        seriesId: event.id,
        isRecurring: event.isRecurring,
        recurrenceSummary: event.recurrence ? describeRecurrence(toRecurrenceInput(event.recurrence)) : null,
      };
    });
}

// /calendar/[eventId] — single-event detail view. Not filtered by startsAt
// so a past event reached via an "Add to calendar" link, email reminder, or
// direct navigation still resolves instead of 404ing once its start time
// has passed. Also deliberately not filtered on cancelledAt (unlike
// getMemberEvents' listing query) — a cancellation notification links
// straight here, and the invitee who just got notified needs the page to
// resolve with a "this event was cancelled" state rather than 404. The page
// is responsible for rendering that state off the returned `cancelled` flag.
export async function getMemberEventById(
  userId: string,
  eventId: string,
  occurrenceStartIso?: string,
  isPrivileged = false,
): Promise<MemberEvent | null> {
  const member = await getMemberCommunityContext(userId);
  const event = await db.event.findFirst({
    where: {
      id: eventId,
      ...(isPrivileged
        ? {}
        : {
            // Save as Draft initiative — only the host can reach their own
            // still-draft event's detail page; every other access path
            // (community visibility, invited, RSVP'd) additionally requires
            // publishedAt to be set, closing a latent leak where a draft
            // with the default `visibility: community` could otherwise be
            // reachable by a non-owner, or a drafted-but-not-yet-notified
            // invitee could reach it before it's actually published.
            OR: [
              { hostId: userId },
              {
                publishedAt: { not: null },
                OR: [
                  // Not narrowed by community tag: a member may open (and RSVP to) a community event by link even outside its tagged communities; only browse/listing queries filter by tag.
                  { visibility: EventVisibility.community },
                  { invitees: { some: { userId } } },
                  { rsvps: { some: { userId, status: RSVPStatus.going } } },
                ],
              },
            ],
          }),
    },
    select: {
      id: true,
      title: true,
      subtitle: true,
      description: true,
      type: true,
      startsAt: true,
      endsAt: true,
      open: true,
      heroImageUrl: true,
      meetingUrl: true,
      livekitRoomName: true,
      meetingEndedAt: true,
      visibility: true,
      cancelledAt: true,
      forumThread: { select: { id: true, _count: { select: { posts: true } } } },
      hostId: true,
      host: { select: { name: true } },
      invitees: { where: { userId }, select: { userId: true } },
      rsvps: { where: { userId, status: RSVPStatus.going }, select: { id: true } },
      recurrence: { select: RECURRENCE_SELECT },
      ...EVENT_COMMUNITIES_CATEGORIES_SELECT,
      recordings: {
        select: {
          occurrenceDate: true,
          recordingUrl: true,
          origin: true,
          id: true,
          startedAt: true,
          objectKey: true,
          failedAt: true,
          durationSeconds: true,
        },
      },
      chatTranscripts: {
        select: { occurrenceDate: true, forumPostId: true, createdAt: true },
      },
      _count: {
        select: {
          rsvps: { where: { status: RSVPStatus.going } },
          registrations: true,
          views: true,
        },
      },
    },
  });
  if (!event) return null;

  // Resolve which occurrence this detail view is for. A bare
  // /calendar/[eventId] link (e.g. from a notification) has no
  // ?occurrence= — falls back to the series' next upcoming occurrence, or
  // its most recent past one if the series has already ended.
  let occurrenceStart = event.startsAt;
  let occurrenceEnd = event.endsAt;
  if (event.recurrence) {
    const recurrenceInput = toRecurrenceInput(event.recurrence);
    const requested = occurrenceStartIso ? new Date(occurrenceStartIso) : null;
    const durationMs = event.endsAt ? event.endsAt.getTime() - event.startsAt.getTime() : null;
    let resolved: Date | null = requested && !Number.isNaN(requested.getTime()) ? requested : null;
    if (!resolved) {
      const rule = buildRRule(recurrenceInput, event.startsAt);
      resolved = rule.after(new Date(), true) ?? rule.before(new Date(), true) ?? event.startsAt;
    }
    occurrenceStart = resolved;
    occurrenceEnd = durationMs !== null ? new Date(resolved.getTime() + durationMs) : null;
  }

  const occurrenceRecordings = event.recordings.filter(
    (recording) => recording.occurrenceDate.getTime() === occurrenceStart.getTime(),
  );
  const recordingForOccurrence = occurrenceRecordings.find((recording) => recording.origin === RecordingOrigin.meet);
  const liveKitSegments = occurrenceRecordings
    .filter((recording) => recording.origin === RecordingOrigin.livekit && recording.startedAt)
    .sort((a, b) => a.startedAt!.getTime() - b.startedAt!.getTime());
  const chatTranscriptForOccurrence = event.chatTranscripts
    .filter((transcript) => transcript.occurrenceDate.getTime() === occurrenceStart.getTime())
    .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())[0];

  const rsvped = event.rsvps.length > 0;
  // Same rationale as getEventRecordingObjectKey/getEventMeetRecordingDownloadUrl's
  // identical exception: a restricted event's invitee list is already its
  // access control, so an invitee shouldn't also need to RSVP "going" just
  // to see a recording on the event page — notably, someone who missed the
  // live meeting (the exact reason to want the recording) has no reason to
  // RSVP going to it. A community event is public to every member by
  // definition, so its recording is too. Deliberately narrow to the
  // recording fields only — meetingUrl/livekitRoomName/meetingEndedAt
  // (live-meeting-join concerns) and chatTranscriptPostId keep the
  // unchanged rsvped-or-host gate, since widening those wasn't part of
  // this fix's confirmed scope.
  const canViewRecording =
    rsvped ||
    event.hostId === userId ||
    isEventVisibleToMember(event, member) ||
    (event.visibility === EventVisibility.invited && event.invitees.length > 0);
  const recordingLink = canViewRecording
    ? resolveEventRecordingLink(event.id, occurrenceRecordings)
    : { watchHref: null, partCount: 0 };
  return {
    id: event.recurrence ? `${event.id}::${occurrenceStart.toISOString()}` : event.id,
    title: event.title,
    subtitle: event.subtitle,
    description: event.description,
    type: event.type,
    startsAt: occurrenceStart.toISOString(),
    endsAt: occurrenceEnd?.toISOString() ?? null,
    open: event.open,
    ...toEventBadges(event),
    heroImageUrl: getEventHeroImageUrl(event.heroImageUrl),
    hostId: event.hostId,
    hostName: event.host.name,
    rsvped,
    cancelled: event.cancelledAt !== null,
    // Same host exception as getMemberEvents above.
    meetingUrl: rsvped || event.hostId === userId ? event.meetingUrl : null,
    livekitRoomName: rsvped || event.hostId === userId ? event.livekitRoomName : null,
    meetingEndedAt: (rsvped || event.hostId === userId) ? (event.meetingEndedAt?.toISOString() ?? null) : null,
    recordingUrl: canViewRecording ? (recordingForOccurrence?.recordingUrl ?? null) : null,
    recordingWatchHref: recordingLink.watchHref,
    recordingPartCount: recordingLink.partCount,
    hasRecording:
      canViewRecording &&
      (recordingForOccurrence?.recordingUrl != null || liveKitSegments.some((s) => s.objectKey !== null)),
    liveKitRecordingSegments: canViewRecording
      ? liveKitSegments.map((s) => ({
          id: s.id,
          startedAt: s.startedAt!.toISOString(),
          ready: s.objectKey !== null,
          failed: s.failedAt !== null,
          durationSeconds: s.durationSeconds,
        }))
      : [],
    chatTranscriptPostId: (rsvped || event.hostId === userId) ? (chatTranscriptForOccurrence?.forumPostId ?? null) : null,
    attendeeCount: event._count.rsvps + event._count.registrations,
    forumThreadId: event.forumThread?.id ?? null,
    forumReplyCount: event.forumThread ? event.forumThread._count.posts - 1 : null,
    viewCount: event._count.views,
    visibility: event.visibility,
    seriesId: event.id,
    isRecurring: event.recurrence !== null,
    recurrenceSummary: event.recurrence ? describeRecurrence(toRecurrenceInput(event.recurrence)) : null,
  };
}

/**
 * On-demand "Start a Discussion" (mirrors startKnowledgeItemDiscussion,
 * §4.9) for an existing event that wasn't given one at submission time —
 * the "create a discussion thread" checkbox on Submit Event is opt-in and
 * create-only, so an event whose host skipped it (or that predates this
 * button existing at all) would otherwise never get one. Idempotent: a
 * late click after someone else already started it resolves to the same
 * thread rather than erroring. Same visibility gate as getMemberEventById
 * (community, or the host, or an invitee) enforced here directly rather
 * than left to the caller, since — unlike getEventRoster above — this is
 * reachable from a POST API route a non-invitee could hit with a guessed
 * eventId even if the page itself never renders the button for them; 404s
 * rather than 403s for the same reason getForumThreadDetail does.
 */
export async function startEventDiscussion(eventId: string, starterId: string): Promise<{ threadId: string }> {
  const [event, member] = await Promise.all([
    db.event.findUnique({
      where: { id: eventId },
      select: {
        id: true,
        title: true,
        visibility: true,
        hostId: true,
        cancelledAt: true,
        forumThread: { select: { id: true } },
        invitees: { select: { userId: true } },
        communities: { select: { community: { select: { id: true } } } },
      },
    }),
    getMemberCommunityContext(starterId),
  ]);
  if (!event) throw new EventError(404, "Event not found.");

  const canView =
    isEventVisibleToMember(event, member) ||
    event.hostId === starterId ||
    event.invitees.some((invitee) => invitee.userId === starterId);
  if (!canView) throw new EventError(404, "Event not found.");

  if (event.cancelledAt) throw new EventError(400, "This event has been cancelled.");
  if (event.forumThread) return { threadId: event.forumThread.id };

  const forum = await db.forum.findUnique({ where: { slug: EVENTS_FORUM_SLUG }, select: { id: true } });
  if (!forum) {
    throw new EventError(400, "The Events discussion forum isn't set up yet — contact an admin.");
  }

  const thread = await db.$transaction(async (tx) => {
    const created = await tx.forumThread.create({
      data: { forumId: forum.id, authorId: starterId, title: event.title, eventId: event.id },
      select: { id: true },
    });
    await tx.forumPost.create({
      data: {
        threadId: created.id,
        authorId: starterId,
        body: `Discussion thread for this event. [View event details](${APP_URL}/calendar/${event.id})`,
      },
    });
    return created;
  });

  await ensureCommunityMembership(
    [starterId],
    event.communities.map((c) => c.community.id),
  );

  return { threadId: thread.id };
}

/**
 * Full per-person invitee roster for a restricted event's detail page
 * (Objective 02) — every invited member, joined against their RSVP row if
 * any. Caller enforces the access gate (same "caller enforces" convention
 * as getEventAttendees) — the page only calls this for a restricted event
 * it has already confirmed the viewer can see via getMemberEventById.
 */
export async function getEventRoster(eventId: string): Promise<EventRosterMember[]> {
  const invitees = await db.eventInvitee.findMany({
    where: { eventId },
    select: {
      userId: true,
      user: {
        select: {
          name: true,
          profile: { select: { avatarUrl: true } },
          eventRsvps: { where: { eventId }, select: { status: true } },
        },
      },
    },
    orderBy: { createdAt: "asc" },
  });

  return invitees.map((invitee) => {
    const rsvpStatus = invitee.user.eventRsvps[0]?.status;
    const status: EventRosterMember["status"] =
      rsvpStatus === RSVPStatus.going ? "going" : rsvpStatus === RSVPStatus.cancelled ? "not_going" : "pending";
    return {
      userId: invitee.userId,
      name: invitee.user.name,
      avatarUrl: getProfileAvatarUrl(invitee.user.profile?.avatarUrl ?? null),
      status,
    };
  });
}

/** A Nasiha Conference event's designated co-hosts, oldest first — for the detail page's ManageCoHosts block. */
export async function getEventCoHosts(eventId: string): Promise<EventCoHostMember[]> {
  const rows = await db.eventCoHost.findMany({
    where: { eventId },
    select: { userId: true, user: { select: { name: true, profile: { select: { avatarUrl: true } } } } },
    orderBy: { createdAt: "asc" },
  });
  return rows.map((row) => ({
    userId: row.userId,
    name: row.user.name,
    avatarUrl: getProfileAvatarUrl(row.user.profile?.avatarUrl ?? null),
  }));
}

export async function getEventViewCount(eventId: string): Promise<number> {
  return db.eventView.count({ where: { eventId } });
}

const TRENDING_WINDOW_DAYS = 30;

/**
 * Dashboard "What's Trending" — events with the most views in the last 30
 * days. Gated the same way as getDashboardUpcomingEvents: a `community`
 * event is visible to everyone, an `invited` event only to its host/
 * invitees, and isPrivileged (admin/moderator) bypasses the gate entirely.
 * Over-fetches the view-count grouping since this filter can now drop
 * results that a viewer isn't allowed to see.
 */
export async function getTrendingEvents(
  userId: string,
  isPrivileged: boolean,
  limit = 3,
): Promise<{ id: string; title: string; viewCount: number }[]> {
  const since = new Date(Date.now() - TRENDING_WINDOW_DAYS * 24 * 60 * 60 * 1000);
  const grouped = await db.eventView.groupBy({
    by: ["eventId"],
    where: { createdAt: { gte: since } },
    _count: { eventId: true },
    orderBy: { _count: { eventId: "desc" } },
    take: limit * 3,
  });
  if (grouped.length === 0) return [];

  const member = isPrivileged ? null : await getMemberCommunityContext(userId);
  const events = await db.event.findMany({
    where: {
      id: { in: grouped.map((group) => group.eventId) },
      cancelledAt: null,
      // Save as Draft initiative — defensive: a draft has no real views in
      // practice (its detail page isn't reachable to generate any), but
      // keep it out of "trending" regardless.
      publishedAt: { not: null },
      ...(isPrivileged
        ? {}
        : {
            OR: [
              { hostId: userId },
              { invitees: { some: { userId } } },
              { visibility: EventVisibility.community, ...communityVisibilityWhere(member) },
            ],
          }),
    },
    select: { id: true, title: true },
  });
  const byId = new Map(events.map((event) => [event.id, event]));

  return grouped
    .flatMap((group) => {
      const event = byId.get(group.eventId);
      return event ? [{ id: event.id, title: event.title, viewCount: group._count.eventId }] : [];
    })
    .slice(0, limit);
}

/**
 * /members/[memberId]'s Events section (§4.5) — events this member has
 * hosted, newest first. The profile page's viewer is always a signed-in
 * member, so unlike getPublicUpcomingEvents there's no need to filter out
 * members-only events here — but a restricted (`invited`-visibility) event
 * still needs the same viewer-aware OR filter getEventsForViewer/
 * getMemberEventById apply, so an uninvited profile visitor can't discover
 * a restricted event's existence, title, or hero image just by browsing its
 * host's profile. Host viewing their own profile always sees their own
 * restricted events (`{ hostId: viewerId }` below); no admin/Steward
 * bypass, matching every other events read path's convention — an admin
 * discovers a restricted event only if they're independently the host or
 * invited, same as any other member.
 *
 * `includeCancelled` defaults to false — a public profile visitor shouldn't
 * see a cancelled event mixed into this host's list with no indication it's
 * dead (MemberHostedEvents, unlike /my-posts' ActivityTable, renders no
 * "Cancelled" badge). /my-posts (the host's own all-status activity view)
 * passes true — the host still needs to find their own cancelled event
 * there to, e.g., reach its still-manually-deletable recording, now that
 * it's dropped off /calendar (getMemberEvents filters cancelledAt: null).
 */
export async function getEventsHostedByMember(
  hostId: string,
  viewerId: string,
  includeCancelled = false,
): Promise<MemberHostedEvent[]> {
  const member = await getMemberCommunityContext(viewerId);
  const events = await db.event.findMany({
    where: {
      hostId,
      ...(includeCancelled ? {} : { cancelledAt: null }),
      // Save as Draft initiative — the host viewing their own profile still
      // sees their own drafts (unconditional `{ hostId: viewerId }` below);
      // anyone else additionally requires publishedAt to be set, so a
      // draft never leaks to a non-owner viewing this host's profile.
      OR: [
        { hostId: viewerId },
        {
          publishedAt: { not: null },
          OR: [
            { visibility: EventVisibility.community, ...communityVisibilityWhere(member) },
            { invitees: { some: { userId: viewerId } } },
          ],
        },
      ],
    },
    select: {
      id: true,
      title: true,
      type: true,
      startsAt: true,
      open: true,
      heroImageUrl: true,
      visibility: true,
      cancelledAt: true,
      createdAt: true,
      updatedAt: true,
      publishedAt: true,
    },
    orderBy: { startsAt: "desc" },
  });
  return events.map((event) => ({
    ...event,
    startsAt: event.startsAt.toISOString(),
    heroImageUrl: getEventHeroImageUrl(event.heroImageUrl),
    cancelledAt: event.cancelledAt?.toISOString() ?? null,
    createdAt: event.createdAt.toISOString(),
    updatedAt: event.updatedAt.toISOString(),
    publishedAt: event.publishedAt?.toISOString() ?? null,
  }));
}

/**
 * Records a unique visit to an event's detail page for the eye-icon count,
 * called from POST /api/events/:id/view on every page load. Mirrors
 * recordThreadView — /calendar/[eventId] redirects a signed-out visitor to
 * /sign-in before this can ever fire, so `userId` is always a real member
 * and this dedupes on the `[eventId, userId]` unique constraint directly.
 */
export async function recordEventView(eventId: string, userId: string): Promise<number> {
  const event = await db.event.findUnique({ where: { id: eventId }, select: { id: true } });
  if (!event) throw new EventError(404, "Event not found.");

  await db.eventView.createMany({ data: { eventId, userId }, skipDuplicates: true });
  return getEventViewCount(eventId);
}

/**
 * /calendar/[eventId]'s host/admin-only attendee list (§4.6) — the page
 * itself gates who this is fetched for; this function doesn't re-check
 * authorization, same "caller enforces the gate" division as
 * getEventForEdit.
 */
export async function getEventAttendees(
  eventId: string,
): Promise<{ rsvps: EventRsvpAttendee[]; registrations: EventRegistrationAttendee[] }> {
  const [rsvps, registrations] = await Promise.all([
    db.rSVP.findMany({
      where: { eventId, status: RSVPStatus.going },
      select: { id: true, user: { select: { name: true } } },
      orderBy: { createdAt: "asc" },
    }),
    db.eventRegistration.findMany({
      where: { eventId, revokedAt: null },
      select: { id: true, name: true, email: true },
      orderBy: { createdAt: "asc" },
    }),
  ]);

  return {
    rsvps: rsvps.map((rsvp) => ({ id: rsvp.id, name: rsvp.user.name })),
    registrations: registrations.map((registration) => ({
      id: registration.id,
      name: registration.name,
      email: registration.email,
    })),
  };
}

// Dashboard's upcoming-events widget (§10 Phase 4 capstone): this member's
// RSVP'd-going events plus any open events they haven't RSVP'd to, capped to
// a short at-a-glance list rather than the full /calendar view.
export async function getDashboardUpcomingEvents(
  userId: string,
  limit = 3,
): Promise<DashboardUpcomingEvent[]> {
  // Start-of-day cutoff, not `now` — a today event shouldn't drop off the
  // dashboard the moment its start time passes.
  const startOfToday = new Date();
  startOfToday.setUTCHours(0, 0, 0, 0);
  // Dashboard widget only ever needs a handful of soonest items — 3 months
  // is generous headroom for `limit` to have candidates even if the next
  // few weeks are sparse.
  const rangeEnd = new Date(startOfToday.getTime() + 3 * MONTH_MS);
  const member = await getMemberCommunityContext(userId);

  const events = await db.event.findMany({
    where: {
      cancelledAt: null,
      // Save as Draft initiative — applies even to the viewer's own draft;
      // the dashboard "upcoming" widget shouldn't surface the host's own
      // unpublished draft.
      publishedAt: { not: null },
      AND: [
        // A restricted event's organizer/invitees see it unconditionally —
        // they shouldn't have to RSVP to their own private event just to
        // have it surface here. A community event keeps its pre-existing
        // "open" gate unchanged otherwise (the host isn't auto-included for
        // a community event either, same as before this objective); an
        // RSVP'd-going member always sees it regardless, handled by the
        // dedicated rsvps branch above.
        {
          OR: [
            { hostId: userId },
            { invitees: { some: { userId } } },
            // A member who RSVP'd going always sees it here regardless of
            // current community membership (e.g. they left the community, or
            // it was tagged after they RSVP'd) — same rationale as every
            // other events read path's rsvps bypass branch.
            { rsvps: { some: { userId, status: RSVPStatus.going } } },
            {
              visibility: EventVisibility.community,
              // AND'd rather than spread alongside the literal OR two lines
              // below — see getPublicUpcomingEvents' identical note on why
              // two OR-bearing fragments can't share one object.
              AND: [communityVisibilityWhere(member), { open: true }],
            },
          ],
        },
        recurringSeriesStillActiveOrUpcoming(startOfToday),
      ],
    },
    select: {
      id: true,
      title: true,
      type: true,
      startsAt: true,
      endsAt: true,
      hostId: true,
      meetingUrl: true,
      livekitRoomName: true,
      rsvps: { where: { userId, status: RSVPStatus.going }, select: { id: true } },
      recurrence: { select: RECURRENCE_SELECT },
    },
    orderBy: { startsAt: "asc" },
  });

  return events
    .flatMap((event) => expandEventForListing(event, startOfToday, rangeEnd))
    .sort((a, b) => a.occurrenceStart.getTime() - b.occurrenceStart.getTime())
    .slice(0, limit)
    .map((event) => {
      const rsvped = event.rsvps.length > 0;
      // A same-day event stays on the dashboard past its start time (see the
      // start-of-day cutoff above), but its join link shouldn't — once this
      // occurrence has actually ended there's nothing left to join.
      const occurrenceIsPast = (event.occurrenceEnd ?? event.occurrenceStart) < new Date();
      const canJoin = !occurrenceIsPast && (rsvped || event.hostId === userId);
      return {
        id: event.occurrenceId,
        title: event.title,
        type: event.type,
        startsAt: event.occurrenceStart.toISOString(),
        rsvped,
        // Same gate as getMemberEvents: the host can always join their own
        // meeting even though they never auto-RSVP to their own event.
        meetingUrl: canJoin ? event.meetingUrl : null,
        livekitRoomName: canJoin ? event.livekitRoomName : null,
        seriesId: event.id,
        isRecurring: event.isRecurring,
        isHost: event.hostId === userId,
      };
    });
}

/** Events with no end time are treated as running this long, for the floating session reminder's "in progress" window. */
const REMINDER_DEFAULT_EVENT_MS = 2 * 60 * 60_000;

/**
 * Floating session reminder (components/sessions/session-reminder.tsx): the
 * events this member can join right now — hosted, or RSVP'd going — that are
 * either inside the "starting soon" lead window or already in progress.
 * Same join eligibility as the Join buttons (host or going-RSVP, published,
 * not cancelled, has a meeting link) but time-windowed rather than
 * start-of-day-cutoff'd, and no-end-time events get a default window
 * instead of ending at their start. Deliberately returns only a joinHref,
 * never meetingUrl/livekitRoomName.
 */
export async function getReminderEventsForUser(userId: string): Promise<ReminderSession[]> {
  const now = new Date();
  // An in-progress event's own startsAt is already in the past, so look back
  // far enough to still fetch it (and a recurring master's earlier start).
  const windowStart = new Date(now.getTime() - 12 * 60 * 60_000);
  const windowEnd = new Date(now.getTime() + REMINDER_LEAD_MS + 60_000);

  const events = await db.event.findMany({
    where: {
      cancelledAt: null,
      publishedAt: { not: null },
      OR: [{ hostId: userId }, { rsvps: { some: { userId, status: RSVPStatus.going } } }],
      AND: [
        { OR: [{ meetingUrl: { not: null } }, { livekitRoomName: { not: null } }] },
        recurringSeriesStillActiveOrUpcoming(windowStart),
        { startsAt: { lte: windowEnd } },
      ],
    },
    select: {
      id: true,
      title: true,
      startsAt: true,
      endsAt: true,
      hostId: true,
      meetingStartedAt: true,
      meetingEndedAt: true,
      recurrence: { select: RECURRENCE_SELECT },
    },
    orderBy: { startsAt: "asc" },
  });

  return events
    .flatMap((event) => expandEventForListing(event, windowStart, windowEnd))
    .flatMap((event): ReminderSession[] => {
      const start = event.occurrenceStart.getTime();
      const end = event.occurrenceEnd?.getTime() ?? start + REMINDER_DEFAULT_EVENT_MS;
      // The LiveKit meeting already ended — nothing left to remind anyone about.
      if (meetingEndedForOccurrence(event.meetingEndedAt, start)) return [];
      // A host who has already started this occurrence's meeting doesn't need a
      // "meeting started / in progress" card telling them so — they're in it.
      // (Before they start, the card still works as a reminder to start it.)
      // meetingStartedAt lives on the series' single Event row, so only count
      // it when it falls inside THIS occurrence's window — and only from the
      // reminder lead (15 min) before the scheduled start: an earlier "start"
      // is a test join, and if the room-closed webhook was missed it would
      // otherwise stay "started" and silence the host's reminder to start.
      if (event.hostId === userId && event.meetingStartedAt) {
        const startedAt = event.meetingStartedAt.getTime();
        if (startedAt >= start - REMINDER_LEAD_MS && startedAt < end) return [];
      }
      const state = reminderStateOf(
        { key: "", kind: "event", title: "", detail: null, startsAt: new Date(start).toISOString(), endsAt: new Date(end).toISOString(), joinHref: "" },
        now.getTime(),
      );
      if (!state) return [];
      return [
        {
          key: `event-${event.occurrenceId}`,
          kind: "event",
          title: event.title,
          detail: null,
          startsAt: new Date(start).toISOString(),
          endsAt: new Date(end).toISOString(),
          joinHref: `/meet/event/${event.id}`,
          isHost: event.hostId === userId,
        },
      ];
    });
}

/**
 * A LiveKit meeting that has genuinely ended: resetMeetingOnRoomEmpty (the
 * room_finished webhook) stamps `meetingEndedAt` and clears `meetingStartedAt`,
 * and the next "Start Meeting" clears `meetingEndedAt` again — so a set
 * `meetingEndedAt` means "ended and not restarted". The live-event surfaces
 * (strips and popups) stop listing such an occurrence even though its
 * scheduled end hasn't passed, so nobody is offered "Join now" for an empty,
 * finished room. Only an end at or AFTER the scheduled start counts: a host who
 * joins early to test and leaves (the room empties before the scheduled time)
 * hasn't held the meeting yet, and treating that as "ended" would hide the
 * event — and the host's reminder to start it. `meetingEndedAt` lives on the
 * series' single Event row, so a value from an earlier occurrence is ignored by
 * the same rule. Google Meet events never get one (no equivalent signal) and
 * keep using the scheduled end.
 */
function meetingEndedForOccurrence(endedAt: Date | null, occurrenceStartMs: number): boolean {
  return endedAt !== null && endedAt.getTime() >= occurrenceStartMs;
}

/**
 * Public counterpart of getReminderEventsForUser for the signed-out floating
 * reminder: the same "starting soon" / started window, but over exactly the
 * events a signed-out visitor can already see on /events (same filters as
 * getPublicUpcomingEvents: community visibility, published, not cancelled —
 * communityVisibilityWhere(null) imposes no tag filter). Each occurrence is
 * flagged `started` once the host has started the meeting, and an event with
 * no end time counts as ending PUBLIC_DEFAULT_EVENT_MS after its start.
 * Returns only a link to the public detail page — never
 * meetingUrl/livekitRoomName.
 */
export async function getPublicReminderEvents(): Promise<ReminderSession[]> {
  const now = new Date();
  const windowStart = new Date(now.getTime() - 12 * 60 * 60_000);
  const windowEnd = new Date(now.getTime() + REMINDER_LEAD_MS + 60_000);

  const events = await db.event.findMany({
    where: {
      visibility: EventVisibility.community,
      cancelledAt: null,
      publishedAt: { not: null },
      AND: [
        communityVisibilityWhere(null),
        recurringSeriesStillActiveOrUpcoming(windowStart),
        { startsAt: { lte: windowEnd } },
      ],
    },
    select: {
      id: true,
      title: true,
      startsAt: true,
      endsAt: true,
      open: true,
      meetingStartedAt: true,
      meetingEndedAt: true,
      recurrence: { select: RECURRENCE_SELECT },
    },
    orderBy: { startsAt: "asc" },
  });

  return events
    .flatMap((event) => expandEventForListing(event, windowStart, windowEnd))
    .flatMap((event): ReminderSession[] => {
      const start = event.occurrenceStart.getTime();
      const end = event.occurrenceEnd?.getTime() ?? start + PUBLIC_DEFAULT_EVENT_MS;
      if (meetingEndedForOccurrence(event.meetingEndedAt, start)) return [];
      // meetingStartedAt lives on the series' single Event row, so for a
      // recurring event it can be left over from an earlier occurrence — only
      // count it as "started" when it falls inside this occurrence's window
      // (allowing a host who starts up to an hour early).
      const startedAt = event.meetingStartedAt?.getTime();
      const started = startedAt !== undefined && startedAt >= start - 60 * 60_000 && startedAt < end;
      const session: ReminderSession = {
        key: `public-event-${event.occurrenceId}`,
        kind: "event",
        title: event.title,
        detail: null,
        startsAt: new Date(start).toISOString(),
        endsAt: new Date(end).toISOString(),
        joinHref: `/events/${event.id}`,
        eventId: event.id,
        started,
        open: event.open,
      };
      return publicReminderStateOf(session, now.getTime()) ? [session] : [];
    });
}

/**
 * Which events a signed-in member may see in the live-event surfaces (the
 * live-events strip and the not-RSVP'd popup): `community` events through the
 * member's community gating, events they host, and a restricted (`invited`)
 * event ONLY for its invitees and host — deliberately not every admin.
 */
function memberVisibleEventsWhere(userId: string, member: MemberCommunityContext | null): Prisma.EventWhereInput {
  return {
    OR: [
      { visibility: EventVisibility.community, ...communityVisibilityWhere(member) },
      { hostId: userId },
      // Any visibility: a public event's invited members see it here even
      // outside its tagged communities, same as the /events listing.
      { invitees: { some: { userId } } },
    ],
  };
}

/**
 * Signed-in counterpart of getPublicReminderEvents for the live-events strip:
 * every event this member is allowed to see that is live — the host has
 * STARTED it, or its scheduled start has passed and the host hasn't started it
 * yet ("waiting for host", `started: false`, like the signed-out strip) — so
 * a member who never RSVP'd (and therefore gets no popup) can still find and
 * join / RSVP to it. A host's own not-yet-started event is left out (their
 * reminder popup covers that). Visibility mirrors the member event listing
 * (getEventsForViewer): `community` events go through the member's community
 * gating; a restricted (`invited`) event is listed ONLY to its invitees and
 * its host — deliberately not to every admin, even though admins may RSVP.
 * An event stays listed until its scheduled end (PUBLIC_DEFAULT_EVENT_MS
 * after its start when it has no end time) or until the LiveKit meeting has
 * actually ended (meetingEndedForOccurrence — which also keeps an ended meeting
 * from coming back as "waiting"). Returns only a join link — never
 * meetingUrl/livekitRoomName — plus `rsvped` (going, or the host) so the
 * client knows whether Join needs the silent RSVP first.
 */
export async function getLiveEventsForMember(user: UserModel): Promise<ReminderSession[]> {
  const now = new Date();
  const windowStart = new Date(now.getTime() - 12 * 60 * 60_000);
  // A host can start up to an hour before the scheduled time.
  const windowEnd = new Date(now.getTime() + 60 * 60_000);
  const member = await getMemberCommunityContext(user.id);

  const events = await db.event.findMany({
    where: {
      cancelledAt: null,
      publishedAt: { not: null },
      AND: [
        { OR: [{ meetingUrl: { not: null } }, { livekitRoomName: { not: null } }] },
        {
          OR: [
            memberVisibleEventsWhere(user.id, member),
            // An event the member RSVP'd "going" to stays listed even if its community tag no longer matches them — the phone drawer / popup already offer it, so the strip must too.
            { rsvps: { some: { userId: user.id, status: RSVPStatus.going } } },
          ],
        },
        recurringSeriesStillActiveOrUpcoming(windowStart),
        { startsAt: { lte: windowEnd } },
      ],
    },
    select: {
      id: true,
      title: true,
      startsAt: true,
      endsAt: true,
      hostId: true,
      meetingStartedAt: true,
      meetingEndedAt: true,
      recurrence: { select: RECURRENCE_SELECT },
      rsvps: { where: { userId: user.id }, select: { status: true } },
    },
    orderBy: { startsAt: "asc" },
  });

  return events
    .flatMap((event) => expandEventForListing(event, windowStart, windowEnd))
    .flatMap((event): ReminderSession[] => {
      const start = event.occurrenceStart.getTime();
      const end = event.occurrenceEnd?.getTime() ?? start + PUBLIC_DEFAULT_EVENT_MS;
      // meetingStartedAt lives on the series' single Event row — only count it
      // when it falls inside THIS occurrence's window (see getPublicReminderEvents).
      const startedAt = event.meetingStartedAt?.getTime();
      const started = startedAt !== undefined && startedAt >= start - 60 * 60_000 && startedAt < end;
      if (meetingEndedForOccurrence(event.meetingEndedAt, start)) return [];
      // Not started: "waiting for host" — only once the scheduled start has
      // passed, and never for the host themselves.
      if (!started && (event.hostId === user.id || now.getTime() < start)) return [];
      const session: ReminderSession = {
        key: `member-live-${event.occurrenceId}`,
        kind: "event",
        title: event.title,
        detail: null,
        startsAt: new Date(start).toISOString(),
        endsAt: new Date(end).toISOString(),
        joinHref: `/meet/event/${event.id}`,
        eventId: event.id,
        started,
        rsvped: event.hostId === user.id || event.rsvps.some((r) => r.status === RSVPStatus.going),
      };
      return publicReminderStateOf(session, now.getTime()) ? [session] : [];
    });
}

/**
 * Events a signed-in member can see but is NOT committed to — the popup rows
 * for members who never RSVP'd, so they hear about a public event before it
 * starts the way signed-out visitors already do. Same visibility as the
 * live-events strip (memberVisibleEventsWhere), published, not cancelled,
 * with a meeting, from 15 minutes before the scheduled start until the
 * scheduled end (PUBLIC_DEFAULT_EVENT_MS after the start when there's no end
 * time). Events the member hosts or has a `going` RSVP on are excluded — the
 * existing popup list (getReminderEventsForUser) already covers those, so
 * nothing shows twice — while a `cancelled` RSVP counts as not-RSVP'd. Rows
 * are `rsvped: false` and carry `started` (host-started this occurrence);
 * never meetingUrl/livekitRoomName.
 */
export async function getUpcomingEventsForMember(user: UserModel): Promise<ReminderSession[]> {
  const now = new Date();
  const windowStart = new Date(now.getTime() - 12 * 60 * 60_000);
  // Wide enough for a host who starts up to an hour early; each row is then
  // filtered by its own popup state below.
  const windowEnd = new Date(now.getTime() + 60 * 60_000);
  const member = await getMemberCommunityContext(user.id);

  const events = await db.event.findMany({
    where: {
      cancelledAt: null,
      publishedAt: { not: null },
      AND: [
        { OR: [{ meetingUrl: { not: null } }, { livekitRoomName: { not: null } }] },
        memberVisibleEventsWhere(user.id, member),
        { hostId: { not: user.id } },
        { rsvps: { none: { userId: user.id, status: RSVPStatus.going } } },
        recurringSeriesStillActiveOrUpcoming(windowStart),
        { startsAt: { lte: windowEnd } },
      ],
    },
    select: {
      id: true,
      title: true,
      startsAt: true,
      endsAt: true,
      meetingStartedAt: true,
      meetingEndedAt: true,
      recurrence: { select: RECURRENCE_SELECT },
    },
    orderBy: { startsAt: "asc" },
  });

  return events
    .flatMap((event) => expandEventForListing(event, windowStart, windowEnd))
    .flatMap((event): ReminderSession[] => {
      const start = event.occurrenceStart.getTime();
      const end = event.occurrenceEnd?.getTime() ?? start + PUBLIC_DEFAULT_EVENT_MS;
      if (meetingEndedForOccurrence(event.meetingEndedAt, start)) return [];
      // meetingStartedAt lives on the series' single Event row — only count it
      // when it falls inside THIS occurrence's window (see getPublicReminderEvents).
      const startedAt = event.meetingStartedAt?.getTime();
      const started = startedAt !== undefined && startedAt >= start - 60 * 60_000 && startedAt < end;
      const session: ReminderSession = {
        // Same key shape as getReminderEventsForUser, so a dismissed card stays
        // dismissed after the member RSVPs and the row moves to that list.
        key: `event-${event.occurrenceId}`,
        kind: "event",
        title: event.title,
        detail: null,
        startsAt: new Date(start).toISOString(),
        endsAt: new Date(end).toISOString(),
        joinHref: `/meet/event/${event.id}`,
        eventId: event.id,
        started,
        rsvped: false,
      };
      return reminderStateOf(session, now.getTime()) ? [session] : [];
    });
}

// /admin/event-registrations — a merged view of who's engaged with each
// event: anonymous EventRegistration rows (non-members) plus `going` RSVP
// rows joined to their User (members, tagged with tier so the admin table
// can render a tier badge instead of "Non-member"). Merging these two
// otherwise-separate tables is admin-reporting-only — nothing here feeds
// back into either table. No pagination/date filtering server-side; the
// admin table filters client-side, same as UserTable, since this data is
// expected to stay small.
export async function getEventEngagementForAdmin() {
  const [registrations, rsvps] = await Promise.all([
    db.eventRegistration.findMany({
      include: { event: { select: { title: true } } },
      orderBy: { createdAt: "desc" },
    }),
    db.rSVP.findMany({
      where: { status: RSVPStatus.going },
      include: {
        event: { select: { title: true } },
        user: { select: { email: true, name: true, tier: true } },
      },
      orderBy: { createdAt: "desc" },
    }),
  ]);

  const guestRows = registrations.map((r) => ({
    id: `registration:${r.id}`,
    eventId: r.eventId,
    eventTitle: r.event.title,
    email: r.email,
    name: r.name,
    createdAt: r.createdAt,
    isMember: false as const,
    tier: null,
  }));

  const memberRows = rsvps.map((r) => ({
    id: `rsvp:${r.id}`,
    eventId: r.eventId,
    eventTitle: r.event.title,
    email: r.user.email,
    name: r.user.name,
    createdAt: r.createdAt,
    isMember: true as const,
    tier: r.user.tier,
  }));

  return [...guestRows, ...memberRows].sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
}

/** Fresh unguessable token for an event's private guest-invite link (24 random bytes, URL-safe). */
function newGuestLinkToken(): string {
  return randomBytes(24).toString("base64url");
}

/**
 * Token to store for the host's "Allow guests with a private link" setting.
 * `wanted` already folds in the event being public/non-restricted. Turning it
 * off on a published event also revokes every guest the link admitted, so
 * the event page's guest list and the meeting both reflect that. Keeps the
 * current token when it stays on, so saving other edits doesn't invalidate a
 * link the host already sent.
 */
async function resolveGuestLinkToken(
  tx: Prisma.TransactionClient,
  eventId: string,
  wanted: boolean,
  current: string | null,
): Promise<string | null> {
  if (wanted) return current ?? newGuestLinkToken();
  if (current) {
    await tx.eventRegistration.updateMany({
      where: { eventId, source: "link", revokedAt: null },
      data: { revokedAt: new Date() },
    });
  }
  return null;
}

export class EventError extends Error {
  constructor(
    public readonly status: 400 | 403 | 404 | 409 | 410 | 502,
    message: string,
    /** True only for the specific 403 that means "sign in would let you through" (a non-open event's anonymous caller) — distinguishes that case from getEventMeetingStatus's other anonymous 403 ("register for this event"), which signing in does nothing to fix, so the /meet page must not auto-redirect there the same way. */
    public readonly requiresSignIn: boolean = false,
  ) {
    super(message);
  }
}

/**
 * Bell-notifies newly-invited members with the "please RSVP" copy
 * (Objective 01), reused by both createEvent and updateEventInvitees
 * (Objective 03) rather than duplicated — takes a transaction client so
 * callers can post it alongside the EventInvitee rows in the same
 * transaction. `hasEnded` (an invitee added after the event is over, see
 * hasEventEnded) swaps the RSVP ask for "shared with you" copy.
 */
async function notifyInvitedUsers(
  tx: Prisma.TransactionClient,
  params: { eventId: string; title: string; hostName: string; userIds: string[]; hasEnded?: boolean },
): Promise<void> {
  if (params.userIds.length === 0) return;
  const link = `/calendar/${params.eventId}`;
  const message = params.hasEnded
    ? `${params.hostName} shared the past event "${params.title}" and its discussion with you.`
    : `${params.hostName} has requested your attendance at "${params.title}". Please RSVP.`;
  await tx.notification.createMany({
    data: params.userIds.map((userId) => ({
      recipientId: userId,
      type: NotificationType.event_invited,
      message,
      link,
    })),
  });
}

/**
 * Emails newly-invited members the same "please RSVP" copy, best-effort —
 * reused by createEvent and updateEventInvitees (Objective 03).
 */
async function emailInvitedUsers(
  users: { email: string; name: string | null }[],
  params: {
    eventId: string;
    title: string;
    hostName: string;
    startsAt: Date;
    timezone: string | null;
    /** Set for an event with no Google Calendar event behind it, so each invitee's email carries an .ics invite of its own. */
    icsEvent?: IcsEventFields;
    /** Same as notifyInvitedUsers' — "shared with you" copy, and no .ics (a calendar invite for an event that's already over is noise). */
    hasEnded?: boolean;
  },
): Promise<void> {
  if (users.length === 0) return;
  const link = `${APP_URL}/calendar/${params.eventId}`;
  await Promise.allSettled(
    users.map((user) =>
      sendEventInviteEmail(user.email, user.name ?? "there", {
        hostName: params.hostName,
        title: params.title,
        startsAt: params.startsAt,
        timezone: params.timezone,
        link,
        hasEnded: params.hasEnded,
        // An invitee who hasn't RSVP'd yet doesn't get a manual meeting URL
        // (same gate as the public listing/.ics download) — the in-app
        // LiveKit page link is always safe, it does its own access check.
        ics: params.icsEvent && !params.hasEnded
          ? buildEventInviteAttachment({ ...params.icsEvent, meetingUrl: null }, "REQUEST", user)
          : undefined,
      }),
    ),
  );
}

/**
 * Bell-notifies this event's audience — every member for a community event
 * (mirroring announcements-server.ts's board_announcement broadcast, scoped
 * to one event), or just the current EventInvitee list for a restricted one
 * — and logs the send as an EventNotificationBroadcast row, the durable
 * trail the "Resend Notifications" section on the event detail page reads
 * back (getEventNotificationBroadcasts) regardless of which audience it
 * went to. Shared by createEvent's automatic community-event send and
 * resendEventNotifications' manual one below (both visibilities); takes a
 * transaction client so both insert atomically alongside their own other
 * writes, same reason as notifyInvitedUsers. Logs the broadcast row even
 * when `userIds` is empty (a resend that reaches no one is still a real,
 * timestamped attempt worth showing in the trail).
 */
async function broadcastEventNotification(
  tx: Prisma.TransactionClient,
  params: {
    eventId: string;
    sentById: string;
    type: NotificationType;
    message: string;
    userIds: string[];
    /** Anonymous EventRegistration guests reached by email alongside this send (resendEventNotifications, `open` events only) — they have no User account, so they're folded into the logged recipientCount without a bell Notification row of their own. */
    extraRecipientCount?: number;
  },
): Promise<{ id: string; sentAt: Date }> {
  if (params.userIds.length > 0) {
    const link = `/calendar/${params.eventId}`;
    await tx.notification.createMany({
      data: params.userIds.map((userId) => ({
        recipientId: userId,
        type: params.type,
        message: params.message,
        link,
      })),
    });
  }
  return tx.eventNotificationBroadcast.create({
    data: {
      eventId: params.eventId,
      sentById: params.sentById,
      recipientCount: params.userIds.length + (params.extraRecipientCount ?? 0),
    },
    select: { id: true, sentAt: true },
  });
}

/**
 * Emails every member the same "community event" copy, best-effort —
 * counterpart to broadcastEventNotification. `isReminder` swaps the
 * "scheduled a new event" copy for "reminder" copy on a manual resend
 * (resendEventNotifications) — the automatic send at creation time never
 * sets it.
 *
 * Gated on SiteSettings.eventAnnouncementEmailEnabled (/admin/email-notifications)
 * — off by default. The in-app bell notification (broadcastEventNotification,
 * called by every caller of this function regardless) still fires either way;
 * this only suppresses the member-email leg, same kill-switch shape as
 * createAndSendAnnouncement's announcementEmailEnabled check.
 */
async function emailEventBroadcast(
  users: { email: string; name: string | null }[],
  params: {
    eventId: string;
    title: string;
    description: string | null;
    hostName: string;
    startsAt: Date;
    timezone: string | null;
    isReminder?: boolean;
  },
): Promise<void> {
  if (users.length === 0) return;
  const { eventAnnouncementEmailEnabled } = await getBroadcastEmailSettings();
  if (!eventAnnouncementEmailEnabled) return;
  const link = `${APP_URL}/calendar/${params.eventId}`;
  await Promise.allSettled(
    users.map((user) =>
      sendEventAnnouncementEmail(user.email, user.name ?? "there", {
        hostName: params.hostName,
        title: params.title,
        description: params.description,
        startsAt: params.startsAt,
        timezone: params.timezone,
        link,
        isReminder: params.isReminder,
      }),
    ),
  );
}

/**
 * Save as Draft initiative — the meeting-link-provisioning branch extracted
 * verbatim out of createEvent's body, so it's callable both from there
 * (mode: "publish", `existingEventId: null`) and from publishEventDraft
 * (an existing draft row being published, `existingEventId: eventId`).
 * `existingEventId` doubles as "the id this Event will actually have": when
 * null and meetLinkSource is "livekit", a fresh id is generated up front
 * (the LiveKit room is named after it before the Event row exists) and
 * returned as `resolvedEventId` for the caller to assign at insert time;
 * when non-null (an already-existing row), that id is reused as-is and
 * `resolvedEventId` just echoes it back. A "manual" link is stored as typed.
 */
async function provisionEventMeeting(input: {
  meetLinkSource: "manual" | "livekit";
  meetingUrl: string | null;
  title: string;
  hasHost: boolean;
  existingEventId: string | null;
}): Promise<{
  meetingUrl: string | null;
  livekitRoomName: string | null;
  resolvedEventId: string | null;
}> {
  const preGeneratedEventId =
    input.existingEventId ?? (input.meetLinkSource === "livekit" ? randomUUID() : null);
  if (input.meetLinkSource === "livekit" && input.hasHost && preGeneratedEventId) {
    // NASIHA emails its own invite (with an .ics) — see emailInvitedUsers
    // and notifyEventAudience.
    const livekitRoomName = await createLiveKitRoom(preGeneratedEventId, input.title);
    return { meetingUrl: null, livekitRoomName, resolvedEventId: preGeneratedEventId };
  }
  return { meetingUrl: input.meetingUrl, livekitRoomName: null, resolvedEventId: preGeneratedEventId };
}

/**
 * Save as Draft initiative — the publish-time notification half of
 * createEvent's transaction, extracted so publishEventDraft can reuse it
 * for an existing draft row. Deliberately does NOT create the
 * EventInvitee/EventCoHost rows themselves (those are persisted
 * unconditionally, draft or publish, so a resumed draft keeps whatever
 * invitees/co-hosts were already picked) — only the notifications, which
 * must never fire before an event is actually visible to its audience.
 */
async function recordEventPublishSideEffects(
  tx: Prisma.TransactionClient,
  params: {
    eventId: string;
    hostId: string;
    hostName: string;
    title: string;
    startsAt: Date;
    timezone: string | null;
    isRestricted: boolean;
    invitedUserIds: string[];
    publicEventRecipientIds: string[];
  },
): Promise<void> {
  if (params.invitedUserIds.length > 0) {
    await notifyInvitedUsers(tx, {
      eventId: params.eventId,
      title: params.title,
      hostName: params.hostName,
      userIds: params.invitedUserIds,
    });
  }
  if (!params.isRestricted) {
    const when = formatEventDateTime(params.startsAt, params.timezone);
    await broadcastEventNotification(tx, {
      eventId: params.eventId,
      sentById: params.hostId,
      type: NotificationType.event_published,
      message: `${params.hostName} scheduled a new event: "${params.title}" on ${when}.`,
      userIds: params.publicEventRecipientIds,
    });
  }
}

/**
 * Save as Draft initiative — the best-effort emails extracted out of
 * createEvent's tail, reused by publishEventDraft. Same "never undoes the
 * write" philosophy as every other email in lib/email.ts.
 */
async function sendEventPublishEmails(params: {
  invitedUsers: { id: string; email: string; name: string | null }[];
  publicEventRecipients: { id: string; email: string; name: string | null }[];
  eventId: string;
  title: string;
  description: string | null;
  hostName: string;
  startsAt: Date;
  timezone: string | null;
  icsEvent?: IcsEventFields;
}): Promise<void> {
  await emailInvitedUsers(params.invitedUsers, {
    eventId: params.eventId,
    title: params.title,
    hostName: params.hostName,
    startsAt: params.startsAt,
    timezone: params.timezone,
    icsEvent: params.icsEvent,
  });
  await emailEventBroadcast(params.publicEventRecipients, {
    eventId: params.eventId,
    title: params.title,
    description: params.description,
    hostName: params.hostName,
    startsAt: params.startsAt,
    timezone: params.timezone,
  });
}

/**
 * Creates an Event from a member's "Submit Event" action (§4.6), gated to
 * EVENT_SUBMISSION_TIERS by the caller. The submitting member always
 * becomes the host — there's no host picker — since `Event.host` is also
 * the auto-earn Knowledge Hours trigger on Attendance (§4.4), and letting a
 * submitter name someone else as host would let them credit that person's
 * hours without their involvement.
 *
 * Audience-Restricted Group Events (Objective 01): `invitedUserIds`
 * becomes the event's EventInvitee list — required (with co-hosts folded
 * in) when `visibility` is `invited`, optional on a community event, whose
 * invited members get the personal invitation instead of the community
 * "new event" broadcast (invited members on public events, §4.6). `meetLinkSource: "livekit"` creates a Nasiha Conference room;
 * `"manual"` just stores `input.meetingUrl` as-is.
 *
 * Save as Draft initiative: `mode: "draft"` skips every completeness check
 * below (Case Discussion de-identification, restricted-visibility invitee
 * requirement), skips provisionEventMeeting/recordEventPublishSideEffects/
 * sendEventPublishEmails entirely (no Calendar/LiveKit call, no
 * notification, no email), and persists `publishedAt: null`. It still
 * creates the Event row (and its communities/categories/recurrence/
 * invitee/co-host rows, so a resumed draft keeps everything already
 * picked) — title/type/startsAt are the only fields this initiative
 * requires up front (client-enforced; see draftEventSchema). `mode:
 * "publish"` (the default) is today's exact unchanged pipeline, now
 * calling the three extracted helpers above, plus sets `publishedAt: new
 * Date()`.
 */
export async function createEvent(
  hostId: string,
  input: {
    title: string;
    subtitle?: string | null;
    description: string | null;
    type: EventType;
    startsAt: string;
    endsAt: string | null;
    open: boolean;
    /** Private guest-invite link on/off (see Event.guestLinkToken) — only honoured for a public (`open`, non-restricted) event. */
    guestLinkEnabled: boolean;
    meetingUrl: string | null;
    deidentificationConfirmed: boolean;
    timezone: string | null;
    heroImage: File | null;
    visibility: EventVisibility;
    invitedUserIds: string[];
    /** Restricted events: raw "External guests" text, emailed by the route after publish — only read here for the at-least-one-invitee check. */
    externalGuests?: string;
    /** Recording Access initiative — members granted co-host (recording start/stop, managing further co-hosts) from creation. Optional, any visibility — unlike invitedUserIds. */
    coHostUserIds: string[];
    /** Community-based-categorization initiative, objective 5 — required, multi-select. */
    communityIds: string[];
    /** Optional, scoped in the UI to the chosen communities above. */
    categoryIds: string[];
    meetLinkSource: "manual" | "livekit";
    /** Optional waiting-room greeting shown to attendees on /meet/event/[id] before Start (meeting-join-experience). */
    meetingOrganizerMessage: string | null;
    meetingOrganizerMessageImage: File | null;
    recurrence: {
      frequency: RecurrenceFrequency;
      interval: number;
      byWeekday: number[];
      until: string | null;
    } | null;
  },
  mode: "draft" | "publish" = "publish",
): Promise<{ id: string }> {
  const isDraft = mode === "draft";
  const startsAt = new Date(input.startsAt);
  if (Number.isNaN(startsAt.getTime())) {
    throw new EventError(400, "Start date and time isn't valid.");
  }

  let endsAt: Date | null = null;
  if (input.endsAt) {
    endsAt = new Date(input.endsAt);
    if (Number.isNaN(endsAt.getTime())) {
      throw new EventError(400, "End date and time isn't valid.");
    }
    if (endsAt <= startsAt) {
      throw new EventError(400, "End time must be after the start time.");
    }
  }

  let recurrenceUntil: Date | null = null;
  if (input.recurrence?.until) {
    recurrenceUntil = new Date(input.recurrence.until);
    if (Number.isNaN(recurrenceUntil.getTime())) {
      throw new EventError(400, '"Repeat until" date isn\'t valid.');
    }
  }
  const recurrenceInput: RecurrenceInput | null = input.recurrence
    ? {
        frequency: input.recurrence.frequency,
        interval: input.recurrence.interval,
        byWeekday: input.recurrence.frequency === RecurrenceFrequency.weekly ? input.recurrence.byWeekday : [],
        until: recurrenceUntil,
      }
    : null;

  // Belt-and-suspenders: createEventSchema already blocks an unconfirmed
  // Case Discussion client- and server-side, but this is the one place no
  // caller of createEvent — schema-validated or not — can bypass it.
  // Skipped for a draft, same "completeness checks only gate publishing"
  // rule as every other check below.
  if (!isDraft && input.type === EventType.case_discussion && !input.deidentificationConfirmed) {
    throw new EventError(400, "Case Discussion events require the de-identification confirmation.");
  }

  const isRestricted = input.visibility === EventVisibility.invited;

  // Belt-and-suspenders, same rationale — createEventSchema already blocks
  // this combination. The real enforcement point against a leftover/bypassed
  // `open: true` on a restricted event is registerForEvent's own visibility
  // check below, but this stops it from ever being set at creation time.
  if (!isDraft && isRestricted && input.open) {
    throw new EventError(400, "Restricted events can't be open to the public.");
  }

  // Belt-and-suspenders, same rationale as the Case Discussion check above —
  // createEventSchema already requires at least one invitee for a restricted
  // event, but this is the one place no caller can bypass it. Invitees are
  // re-resolved against the same listInDirectory + DIRECTORY_TIERS
  // eligibility that gates mentions/Directory search (§4.5/§4.8/§4.13) —
  // ids that don't match (e.g. a Friend-tier or delisted member) are
  // silently dropped rather than erroring, same "ids that aren't eligible
  // are simply absent" precedent as getDirectoryMembersByIds. The host is
  // excluded too — they're already implicitly "in" the event as its
  // organizer, so being listed as an invitee as well would double-count
  // them (their own "please RSVP" notification, a redundant EventInvitee
  // row, a duplicate line in their own roster) — same exclusion
  // updateEventInvitees already applies when editing the list later.
  // Resolved regardless of mode — a draft still persists EventInvitee rows
  // (see the transaction below) so a resumed draft keeps its picks.
  // Co-hosts are folded in too: on a restricted event only invitees can
  // see the event or join its meeting, so a co-host is always also invited
  // (and gets the same invitation). Same in saveEventDraft/publishEventDraft
  // and updateEventCoHosts.
  // Public/members-only events can carry an invite list too (invited
  // members on public events, §4.6): the same eligibility rules apply, but
  // co-hosts are only folded in on a restricted event — a public event is
  // already visible to them.
  const invitedUsers = await resolveEligibleInvitees(
    isRestricted ? [...input.invitedUserIds, ...input.coHostUserIds] : input.invitedUserIds,
    hostId,
  );
  // External guests count too — they're emailed by the route right after
  // this publishes (inviteExternalGuestsOnPublish), so a restricted event
  // can be just the host and someone from outside the membership.
  if (!isDraft && isRestricted && invitedUsers.length === 0 && splitGuestAddresses(input.externalGuests ?? "").length === 0) {
    throw new EventError(400, "Invite at least one member or external guest.");
  }

  // Recording Access initiative — unlike invitedUserIds, co-hosts apply to
  // any visibility (a community/open event has no invited list at all, but
  // can still have co-hosts) and are always optional. Same eligibility
  // re-resolution and host-exclusion precedent as invitedUsers above.
  const coHostUsers = await db.user.findMany({
    where: {
      id: { in: input.coHostUserIds, notIn: [hostId] },
      tier: { in: DIRECTORY_TIERS },
      profile: { listInDirectory: true },
    },
    select: { id: true },
  });

  // A community event has no invitee list of its own — its "audience" is
  // every member, discovered via RSVP after the fact — so it's announced to
  // everyone instead, same recipient query as
  // announcements-server.ts's board_announcement broadcast (further scoped
  // to the tagged communities, if any — getCommunityEventRecipients). The
  // host is excluded — they don't need a notification about the event they
  // just scheduled. Skipped for a draft — nothing to announce yet.
  const publicEventRecipients =
    !isDraft && !isRestricted
      ? withoutInvitees(await getCommunityEventRecipients(input.communityIds, hostId), invitedUsers)
      : [];

  let heroImageUrl: string | null = null;
  if (input.heroImage) {
    try {
      heroImageUrl = await uploadEventHeroImage(input.heroImage);
    } catch (error) {
      if (error instanceof UploadValidationError) {
        throw new EventError(400, error.message);
      }
      throw error;
    }
  }

  let meetingOrganizerMessageImageKey: string | null = null;
  if (input.meetingOrganizerMessageImage) {
    try {
      meetingOrganizerMessageImageKey = await uploadMeetingMessageImage(input.meetingOrganizerMessageImage);
    } catch (error) {
      if (error instanceof UploadValidationError) {
        throw new EventError(400, error.message);
      }
      throw error;
    }
  }

  // External network call (LiveKit) — kept outside the transaction below,
  // best-effort (createLiveKitRoom never throws). Skipped entirely for a draft
  // — no meeting is provisioned until it's actually published (see
  // publishEventDraft), so `meetingUrl` stays whatever manual value was
  // typed (or null) and no id is pre-generated.
  let meetingUrl = input.meetingUrl;
  let livekitRoomName: string | null = null;
  let resolvedEventId: string | null = null;
  let hostName = "A member";
  if (!isDraft) {
    const host = await db.user.findUnique({ where: { id: hostId }, select: { email: true, name: true } });
    hostName = host?.name ?? "A member";
    const provisioned = await provisionEventMeeting({
      meetLinkSource: input.meetLinkSource,
      meetingUrl: input.meetingUrl,
      title: input.title,
      hasHost: host !== null,
      existingEventId: null,
    });
    meetingUrl = provisioned.meetingUrl;
    livekitRoomName = provisioned.livekitRoomName;
    resolvedEventId = provisioned.resolvedEventId;
  }

  const event = await db.$transaction(async (tx) => {
    const created = await tx.event.create({
      data: {
        ...(resolvedEventId ? { id: resolvedEventId } : {}),
        title: input.title,
        subtitle: input.subtitle || null,
        description: input.description,
        type: input.type,
        hostId,
        startsAt,
        endsAt,
        timezone: input.timezone,
        open: input.open,
        guestLinkToken:
          input.guestLinkEnabled && input.open && input.visibility !== EventVisibility.invited
            ? newGuestLinkToken()
            : null,
        heroImageUrl,
        meetingUrl,
        livekitRoomName,
        visibility: input.visibility,
        deidentificationConfirmed: input.deidentificationConfirmed,
        meetingOrganizerMessage: input.meetingOrganizerMessage,
        meetingOrganizerMessageImageKey,
        publishedAt: isDraft ? null : new Date(),
        // Any audience can take external guests (members-only events too).
        draftExternalGuests: isDraft ? input.externalGuests?.trim() || null : null,
        communities: { create: input.communityIds.map((communityId) => ({ communityId })) },
        categories: { create: input.categoryIds.map((categoryId) => ({ categoryId })) },
      },
      select: { id: true },
    });

    if (recurrenceInput) {
      await tx.eventRecurrence.create({
        data: {
          eventId: created.id,
          frequency: recurrenceInput.frequency,
          interval: recurrenceInput.interval,
          byWeekday: recurrenceInput.byWeekday,
          until: recurrenceInput.until,
        },
      });
    }

    // Persisted regardless of mode — a draft keeps whatever invitees/
    // co-hosts were already picked when resumed; only the notification
    // below is publish-gated.
    if (invitedUsers.length > 0) {
      await tx.eventInvitee.createMany({
        data: invitedUsers.map((user) => ({ eventId: created.id, userId: user.id })),
      });
    }
    if (coHostUsers.length > 0) {
      await tx.eventCoHost.createMany({
        data: coHostUsers.map((user) => ({ eventId: created.id, userId: user.id })),
      });
    }

    if (!isDraft) {
      await recordEventPublishSideEffects(tx, {
        eventId: created.id,
        hostId,
        hostName,
        title: input.title,
        startsAt,
        timezone: input.timezone,
        isRestricted,
        invitedUserIds: invitedUsers.map((user) => user.id),
        publicEventRecipientIds: publicEventRecipients.map((user) => user.id),
      });
    }

    return created;
  });

  if (!isDraft) {
    await sendEventPublishEmails({
      invitedUsers,
      publicEventRecipients,
      eventId: event.id,
      title: input.title,
      description: input.description,
      hostName,
      startsAt,
      timezone: input.timezone,
      icsEvent: {
        id: event.id,
        title: input.title,
        description: input.description,
        startsAt,
        endsAt,
        meetingUrl,
        livekitRoomName,
        recurrence: recurrenceInput,
        recurrenceAnchor: startsAt,
      },
    });

    await ensureCommunityMembership(
      [hostId, ...invitedUsers.map((user) => user.id), ...coHostUsers.map((user) => user.id)],
      input.communityIds,
    );
  }

  return { id: event.id };
}

/**
 * "Resend Notifications" (event detail page) — lets an event's host, or an
 * admin, re-send its announcement, e.g. as a reminder closer to the date.
 * Host/admin gate mirrors updateEvent's; blocked once cancelled (its
 * audience, if any, already got an event_cancelled notification instead).
 *
 * Branches on visibility for who gets notified and what the copy says: a
 * community event re-broadcasts to every member (mirrors createEvent's
 * automatic member-wide send); a restricted event re-sends only to its
 * current EventInvitee list, reusing the same "please RSVP" copy
 * (sendEventInviteEmail) an invitee got when first added — an invite list
 * can change after creation (updateEventInvitees), so this always resends
 * against who's invited *now*, not whoever was invited at creation time.
 * Either way the send is logged to the same EventNotificationBroadcast
 * trail, which doesn't distinguish audience type — it's just "who resent
 * this, when, to how many." A community event that's also `open` (register-
 * without-membership) additionally re-emails its anonymous EventRegistration
 * guests — no User account, so no bell notification, just the email — and
 * their count is folded into both the returned and logged recipientCount.
 */
export async function resendEventNotifications(
  eventId: string,
  actingUser: UserModel,
): Promise<{ recipientCount: number }> {
  const event = await db.event.findUnique({
    where: { id: eventId },
    select: {
      id: true,
      title: true,
      description: true,
      startsAt: true,
      timezone: true,
      visibility: true,
      open: true,
      meetingUrl: true,
      livekitRoomName: true,
      hostId: true,
      cancelledAt: true,
      communities: { select: { communityId: true } },
    },
  });
  if (!event) throw new EventError(404, "Event not found.");

  const isAdmin = actingUser.role === Role.admin;
  const isHost = event.hostId === actingUser.id;
  if (!isAdmin && !isHost) {
    throw new EventError(403, "Only the event's host or an admin can resend notifications.");
  }
  if (event.cancelledAt) {
    throw new EventError(400, "This event has been cancelled.");
  }

  const host = await db.user.findUnique({ where: { id: event.hostId }, select: { name: true, email: true } });
  const hostName = host?.name ?? "A member";
  const isRestricted = event.visibility === EventVisibility.invited;

  const invitees = (
    await db.eventInvitee.findMany({
      where: { eventId: event.id },
      select: {
        user: {
          select: {
            id: true,
            email: true,
            name: true,
            eventRsvps: { where: { eventId: event.id, status: RSVPStatus.going }, select: { id: true } },
          },
        },
      },
    })
  ).map((invitee) => invitee.user);
  const recipients = isRestricted
    ? invitees
    : withoutInvitees(
        await getCommunityEventRecipients(
          event.communities.map((c) => c.communityId),
          event.hostId,
        ),
        invitees,
      );
  // A public event's invited members get the "please RSVP" invitation again
  // instead of the broadcast — only those who haven't RSVP'd yet; anyone
  // already going needs no nudge.
  const publicInviteesToNudge = isRestricted ? [] : invitees.filter((user) => user.eventRsvps.length === 0);

  // Anonymous EventRegistration guests (no User account, so no bell
  // notification) are re-emailed a reminder too, on any audience: a public
  // event's registrants and guests, or a restricted or members-only event's
  // emailed guests plus link guests the host has admitted — never ones
  // still waiting for approval.
  const registrations = await db.eventRegistration.findMany({
    where: {
      eventId: event.id,
      revokedAt: null,
      ...(!event.open
        ? {
            OR: [
              { source: EventRegistrationSource.invited },
              { source: EventRegistrationSource.link, approvedAt: { not: null } },
            ],
          }
        : {}),
    },
    select: { id: true, email: true, name: true },
  });

  const when = formatEventDateTime(event.startsAt, event.timezone);
  const message = isRestricted
    ? `Reminder from ${hostName}: please RSVP to "${event.title}" on ${when}.`
    : `Reminder from ${hostName}: "${event.title}" on ${when}.`;

  await db.$transaction((tx) =>
    broadcastEventNotification(tx, {
      eventId: event.id,
      sentById: actingUser.id,
      type: isRestricted ? NotificationType.event_invited : NotificationType.event_published,
      message,
      userIds: recipients.map((user) => user.id),
      extraRecipientCount: registrations.length + publicInviteesToNudge.length,
    }),
  );
  if (publicInviteesToNudge.length > 0) {
    await db.notification.createMany({
      data: publicInviteesToNudge.map((user) => ({
        recipientId: user.id,
        type: NotificationType.event_invited,
        message: `Reminder from ${hostName}: please RSVP to "${event.title}" on ${when}.`,
        link: `/calendar/${event.id}`,
      })),
    });
    await emailInvitedUsers(publicInviteesToNudge, {
      eventId: event.id,
      title: event.title,
      hostName,
      startsAt: event.startsAt,
      timezone: event.timezone,
    });
  }

  if (isRestricted) {
    await emailInvitedUsers(recipients, {
      eventId: event.id,
      title: event.title,
      hostName,
      startsAt: event.startsAt,
      timezone: event.timezone,
    });
  } else {
    await emailEventBroadcast(recipients, {
      eventId: event.id,
      title: event.title,
      description: event.description,
      hostName,
      startsAt: event.startsAt,
      timezone: event.timezone,
      isReminder: true,
    });
  }

  if (registrations.length > 0) {
    await Promise.allSettled(
      registrations.map((registration) =>
        sendEventRegistrationReminderEmail(registration.email, registration.name ?? "there", {
          id: event.id,
          registrationId: registration.id,
          title: event.title,
          description: event.description,
          startsAt: event.startsAt,
          timezone: event.timezone,
          meetingUrl: event.meetingUrl,
          livekitRoomName: event.livekitRoomName,
          link: guestEventLink(event.id, event, registration.id),
        }),
      ),
    );
  }

  return { recipientCount: recipients.length + registrations.length + publicInviteesToNudge.length };
}

/**
 * Resend Notifications' history trail (event detail page) — every
 * notification send for this event, newest first: the automatic one at
 * creation, plus any manual resend (either visibility — a community event's
 * broadcast to all members, or a restricted event's send to its invitees).
 * Host/admin-only, same "caller enforces the gate" convention as
 * getEventAttendees — the page only calls this once it's already confirmed
 * the viewer is canEdit.
 */
export async function getEventNotificationBroadcasts(eventId: string): Promise<EventNotificationBroadcastItem[]> {
  const broadcasts = await db.eventNotificationBroadcast.findMany({
    // subject: null — host-written attendee messages have their own trail.
    where: { eventId, subject: null },
    select: { id: true, sentAt: true, recipientCount: true, sentBy: { select: { name: true } } },
    orderBy: { sentAt: "desc" },
  });

  return broadcasts.map((broadcast) => ({
    id: broadcast.id,
    sentAt: broadcast.sentAt.toISOString(),
    sentByName: broadcast.sentBy.name ?? "A member",
    recipientCount: broadcast.recipientCount,
  }));
}

/**
 * Who a "Message attendees" send reaches: members whose RSVP is still
 * `going` plus anonymous EventRegistration guests (no User account). The
 * host is excluded from the member leg — they're the sender.
 */
async function getEventAttendeeMessageRecipients(eventId: string, hostId: string) {
  const event = await db.event.findUnique({ where: { id: eventId }, select: { open: true } });
  // On a restricted or members-only event, link guests only count once the host has admitted them.
  const notAwaitingApproval =
    event && !event.open ? { NOT: { source: EventRegistrationSource.link, approvedAt: null } } : {};
  const [rsvps, registrations] = await Promise.all([
    db.rSVP.findMany({
      where: { eventId, status: RSVPStatus.going, userId: { not: hostId } },
      select: { user: { select: { id: true, email: true, name: true } } },
    }),
    db.eventRegistration.findMany({
      where: { eventId, revokedAt: null, ...notAwaitingApproval },
      select: { id: true, email: true, name: true },
    }),
  ]);
  const members = rsvps.map((rsvp) => rsvp.user);
  // A member who also registered as a guest with the same email gets one email.
  const memberEmails = new Set(members.map((member) => member.email.toLowerCase()));
  const guests = registrations.filter((guest) => !memberEmails.has(guest.email.toLowerCase()));
  return { members, guests };
}

export async function getEventAttendeeMessageRecipientCounts(
  eventId: string,
  hostId: string,
): Promise<{ members: number; guests: number }> {
  const { members, guests } = await getEventAttendeeMessageRecipients(eventId, hostId);
  return { members: members.length, guests: guests.length };
}

export async function getEventAttendeeMessages(eventId: string): Promise<EventAttendeeMessageItem[]> {
  const messages = await db.eventNotificationBroadcast.findMany({
    where: { eventId, subject: { not: null } },
    select: {
      id: true,
      sentAt: true,
      recipientCount: true,
      subject: true,
      body: true,
      sentBy: { select: { name: true } },
    },
    orderBy: { sentAt: "desc" },
  });
  return messages.map((message) => ({
    id: message.id,
    sentAt: message.sentAt.toISOString(),
    sentByName: message.sentBy.name ?? "A member",
    recipientCount: message.recipientCount,
    subject: message.subject ?? "",
    body: message.body ?? "",
  }));
}

/**
 * "Message attendees" (event detail page) — emails the host's own subject and
 * body to every going-RSVP'd member and registered guest, host/admin only,
 * live (non-cancelled, non-past) events only. Logs the send with its
 * subject/body to the event's EventNotificationBroadcast trail.
 */
export async function messageEventAttendees(
  eventId: string,
  actingUser: UserModel,
  input: { subject: string; body: string },
): Promise<EventAttendeeMessageItem> {
  const event = await db.event.findUnique({
    where: { id: eventId },
    select: {
      open: true,
      id: true,
      title: true,
      startsAt: true,
      endsAt: true,
      timezone: true,
      hostId: true,
      visibility: true,
      cancelledAt: true,
      publishedAt: true,
    },
  });
  if (!event) throw new EventError(404, "Event not found.");

  if (actingUser.role !== Role.admin && event.hostId !== actingUser.id) {
    throw new EventError(403, "Only the event's host or an admin can message attendees.");
  }
  if (event.cancelledAt) throw new EventError(400, "This event has been cancelled.");
  if (!event.publishedAt) throw new EventError(400, "This event hasn't been published yet.");

  const { members, guests } = await getEventAttendeeMessageRecipients(event.id, event.hostId);
  const recipientCount = members.length + guests.length;
  if (recipientCount === 0) throw new EventError(400, "No one has RSVP'd or registered yet.");

  const host = await db.user.findUnique({ where: { id: event.hostId }, select: { name: true, email: true } });
  const senderName = actingUser.name ?? host?.name ?? "The organizer";

  const broadcast = await db.eventNotificationBroadcast.create({
    data: {
      eventId: event.id,
      sentById: actingUser.id,
      recipientCount,
      subject: input.subject,
      body: input.body,
    },
    select: { id: true, sentAt: true },
  });

  const link = `${APP_URL}/calendar/${event.id}`;
  await Promise.allSettled([
    ...members.map((member) =>
      sendEventAttendeeMessageEmail(member.email, member.name ?? "there", {
        ...input,
        hostName: senderName,
        replyTo: actingUser.email,
        eventTitle: event.title,
        startsAt: event.startsAt,
        timezone: event.timezone,
        link,
      }),
    ),
    ...guests.map((guest) =>
      sendEventAttendeeMessageEmail(guest.email, guest.name ?? "there", {
        ...input,
        hostName: senderName,
        replyTo: actingUser.email,
        eventTitle: event.title,
        startsAt: event.startsAt,
        timezone: event.timezone,
        link: guestEventLink(event.id, event, guest.id),
      }),
    ),
    // Confirmation copies — one email each, not one per attendee (the sends
    // above are individual, so a literal Cc would multiply). The host is
    // copied too when an admin sends on their behalf.
    ...[
      { email: actingUser.email, name: actingUser.name },
      ...(host && event.hostId !== actingUser.id ? [{ email: host.email, name: host.name }] : []),
    ].map((copyTo) =>
      sendEventAttendeeMessageEmail(copyTo.email, copyTo.name ?? "there", {
        ...input,
        hostName: senderName,
        replyTo: actingUser.email,
        eventTitle: event.title,
        startsAt: event.startsAt,
        timezone: event.timezone,
        link,
        copyOfRecipientCount: recipientCount,
      }),
    ),
  ]);

  return {
    id: broadcast.id,
    sentAt: broadcast.sentAt.toISOString(),
    sentByName: senderName,
    recipientCount,
    subject: input.subject,
    body: input.body,
  };
}

/**
 * /calendar/[eventId]/edit (§4.6) — full editable field set for the
 * host/admin-gated edit page. Unlike getMemberEventById, meetingUrl and
 * heroImageUrl aren't gated by this viewer's RSVP status: the host editing
 * their own event needs to see (and change) both regardless of whether
 * they've RSVP'd to it. The page itself does the host-or-admin check
 * against the returned hostId before rendering the form.
 */
export async function getEventForEdit(eventId: string) {
  const event = await db.event.findUnique({
    where: { id: eventId },
    select: {
      id: true,
      title: true,
      subtitle: true,
      description: true,
      type: true,
      startsAt: true,
      endsAt: true,
      timezone: true,
      open: true,
      guestLinkToken: true,
      meetingUrl: true,
      googleEventId: true,
      livekitRoomName: true,
      heroImageUrl: true,
      deidentificationConfirmed: true,
      hostId: true,
      visibility: true,
      meetingOrganizerMessage: true,
      meetingOrganizerMessageImageKey: true,
      publishedAt: true,
      draftExternalGuests: true,
      recurrence: { select: RECURRENCE_SELECT },
      communities: { select: { communityId: true } },
      categories: { select: { categoryId: true } },
      invitees: { select: { userId: true } },
      coHosts: { select: { userId: true } },
    },
  });
  if (!event) return null;

  // Defaults the edit form's platform selector to whatever this event is
  // actually using right now — "none" (never set) falls back to "manual"
  // (an empty, fill-it-in-yourself link), same as a brand-new event's own
  // default in create mode.
  const derivedMeetLinkSource = deriveMeetLinkSource(event);
  const meetLinkSource = derivedMeetLinkSource === "none" ? "manual" : derivedMeetLinkSource;

  return {
    id: event.id,
    title: event.title,
    subtitle: event.subtitle,
    description: event.description,
    type: event.type,
    startsAt: event.startsAt.toISOString(),
    endsAt: event.endsAt?.toISOString() ?? null,
    timezone: event.timezone,
    open: event.open,
    guestLinkEnabled: event.guestLinkToken !== null,
    externalGuests: event.draftExternalGuests ?? "",
    meetingUrl: event.meetingUrl,
    meetLinkSource,
    heroImageUrl: getEventHeroImageUrl(event.heroImageUrl),
    visibility: event.visibility,
    deidentificationConfirmed: event.deidentificationConfirmed,
    hostId: event.hostId,
    communityIds: event.communities.map((c) => c.communityId),
    categoryIds: event.categories.map((c) => c.categoryId),
    meetingOrganizerMessage: event.meetingOrganizerMessage,
    meetingOrganizerMessageImageUrl: getMeetingMessageImageUrl(event.meetingOrganizerMessageImageKey),
    recurrence: event.recurrence
      ? {
          frequency: event.recurrence.frequency,
          interval: event.recurrence.interval,
          byWeekday: event.recurrence.byWeekday,
          until: event.recurrence.until?.toISOString() ?? null,
        }
      : null,
    // Save as Draft initiative — null publishedAt means still-draft. Only
    // meaningful while true: invitedUserIds/coHostUserIds are otherwise
    // create-only and unused by a normal (published) edit.
    isDraft: event.publishedAt === null,
    invitedUserIds: event.invitees.map((invitee) => invitee.userId),
    coHostUserIds: event.coHosts.map((coHost) => coHost.userId),
  };
}

/**
 * Edits an existing event (§4.6, `PATCH /api/events/:id`), host or admin
 * only. Never adds or removes the linked discussion thread itself — that's
 * a one-time create-time decision (createEvent above) — but does keep the
 * thread's title in sync with the event's, same as
 * updateKnowledgeItem/ForumThread for the Library.
 */
export async function updateEvent(
  eventId: string,
  actingUser: UserModel,
  input: {
    title: string;
    subtitle?: string | null;
    description: string | null;
    type: EventType;
    startsAt: string;
    endsAt: string | null;
    open: boolean;
    /** Private guest-invite link on/off (see Event.guestLinkToken) — only honoured for a public (`open`, non-restricted) event. */
    guestLinkEnabled: boolean;
    meetingUrl: string | null;
    /** Only meaningful when it differs from the event's current platform (derived from meetingUrl/googleEventId/livekitRoomName below) — otherwise this is just "manual" carried along unchanged, same value every edit re-submits. */
    meetLinkSource: "manual" | "livekit";
    deidentificationConfirmed: boolean;
    timezone: string | null;
    heroImage: File | null;
    /** Clear the existing hero image (ignored when a new heroImage is uploaded, which replaces it anyway). */
    removeHeroImage?: boolean;
    /** Optional waiting-room greeting shown to attendees on /meet/event/[id] before Start (meeting-join-experience). */
    meetingOrganizerMessage: string | null;
    meetingOrganizerMessageImage: File | null;
    /** Community-based-categorization initiative, objective 5 — unlike invitedUserIds/coHostUserIds, genuinely editable here (not create-only). */
    communityIds: string[];
    categoryIds: string[];
    recurrence: {
      frequency: RecurrenceFrequency;
      interval: number;
      byWeekday: number[];
      until: string | null;
    } | null;
  },
): Promise<{ id: string }> {
  const event = await db.event.findUnique({
    where: { id: eventId },
    select: {
      open: true,
      id: true,
      hostId: true,
      heroImageUrl: true,
      meetingOrganizerMessageImageKey: true,
      startsAt: true,
      endsAt: true,
      visibility: true,
      googleEventId: true,
      meetingUrl: true,
      livekitRoomName: true,
      publishedAt: true,
      guestLinkToken: true,
      recurrence: { select: RECURRENCE_SELECT },
      // Only ever non-empty for a restricted event — the attendee list a
      // regenerated Meet/LiveKit calendar event needs when switching
      // platforms below, same audience createEvent itself invites.
      invitees: { select: { user: { select: { email: true, name: true } } } },
    },
  });
  if (!event) throw new EventError(404, "Event not found.");

  const isAdmin = actingUser.role === Role.admin;
  const isHost = event.hostId === actingUser.id;
  if (!isAdmin && !isHost) {
    throw new EventError(403, "Only the event's host or an admin can edit it.");
  }

  // Save as Draft initiative — this whole function assumes real meeting
  // infrastructure/an audience already exists (platform switching, Google
  // Calendar sync, reschedule notifications below), none of which is true
  // for a still-draft event. Callers must use saveEventDraft/
  // publishEventDraft instead while publishedAt is null.
  if (event.publishedAt === null) {
    throw new EventError(400, "This event is still a draft — save or publish it instead of editing it directly.");
  }

  // Visibility itself isn't editable via this form (see ManageInvitees for
  // the dedicated invited-list editor), but `open` still is — this stops a
  // restricted event from being flipped open to public registration via an
  // edit, the same gap createEvent's own check closes at creation time.
  if (event.visibility === EventVisibility.invited && input.open) {
    throw new EventError(400, "Restricted events can't be open to the public.");
  }

  const startsAt = new Date(input.startsAt);
  if (Number.isNaN(startsAt.getTime())) {
    throw new EventError(400, "Start date and time isn't valid.");
  }

  let endsAt: Date | null = null;
  if (input.endsAt) {
    endsAt = new Date(input.endsAt);
    if (Number.isNaN(endsAt.getTime())) {
      throw new EventError(400, "End date and time isn't valid.");
    }
    if (endsAt <= startsAt) {
      throw new EventError(400, "End time must be after the start time.");
    }
  }

  if (input.type === EventType.case_discussion && !input.deidentificationConfirmed) {
    throw new EventError(400, "Case Discussion events require the de-identification confirmation.");
  }

  let recurrenceUntil: Date | null = null;
  if (input.recurrence?.until) {
    recurrenceUntil = new Date(input.recurrence.until);
    if (Number.isNaN(recurrenceUntil.getTime())) {
      throw new EventError(400, '"Repeat until" date isn\'t valid.');
    }
  }
  const recurrenceInput: RecurrenceInput | null = input.recurrence
    ? {
        frequency: input.recurrence.frequency,
        interval: input.recurrence.interval,
        byWeekday: input.recurrence.frequency === RecurrenceFrequency.weekly ? input.recurrence.byWeekday : [],
        until: recurrenceUntil,
      }
    : null;

  let heroImageUrl = input.removeHeroImage ? null : event.heroImageUrl;
  if (input.heroImage) {
    try {
      heroImageUrl = await uploadEventHeroImage(input.heroImage);
    } catch (error) {
      if (error instanceof UploadValidationError) {
        throw new EventError(400, error.message);
      }
      throw error;
    }
  }

  let meetingOrganizerMessageImageKey = event.meetingOrganizerMessageImageKey;
  if (input.meetingOrganizerMessageImage) {
    try {
      meetingOrganizerMessageImageKey = await uploadMeetingMessageImage(input.meetingOrganizerMessageImage);
    } catch (error) {
      if (error instanceof UploadValidationError) {
        throw new EventError(400, error.message);
      }
      throw error;
    }
  }

  // Meeting Platform Switching — lets the host move an existing event
  // between Nasiha Conference (LiveKit) and a manual link after creation,
  // mirroring createEvent's own meetLinkSource branching.
  const currentMeetLinkSource = deriveMeetLinkSource(event);
  // "none" -> "manual" isn't a real platform switch, just a host typing a
  // link into a field that was previously empty — everything else
  // (including "manual" -> "manual" with a *different* link, which the
  // caller's own meetingUrl-changed check already covers separately) only
  // regenerates when the underlying platform itself actually changes.
  const platformChanged =
    input.meetLinkSource !== currentMeetLinkSource &&
    !(currentMeetLinkSource === "none" && input.meetLinkSource === "manual");

  let meetingUrl = input.meetingUrl;
  let livekitRoomName = event.livekitRoomName;

  if (platformChanged) {
    // A LiveKit room needs no cleanup call; an unused one just times out
    // empty on its own (see createLiveKitRoom's comment).
    meetingUrl = null;
    livekitRoomName = null;
    if (input.meetLinkSource === "livekit") {
      livekitRoomName = await createLiveKitRoom(event.id, input.title);
    } else {
      meetingUrl = input.meetingUrl;
    }
  }

  // Compares against the pre-update values fetched above, not the input
  // strings, so e.g. re-submitting the form with the same time never fires
  // any of the below (feed row, calendar sync, notifications).
  const timeChanged =
    event.startsAt.getTime() !== startsAt.getTime() ||
    (event.endsAt?.getTime() ?? null) !== (endsAt?.getTime() ?? null);

  const updated = await db.$transaction(async (tx) => {
    // Delete-then-recreate, same pattern as updateKnowledgeItem
    // (library-server.ts) — simpler than diffing the old/new tag sets.
    await tx.eventCommunity.deleteMany({ where: { eventId: event.id } });
    await tx.eventCategory.deleteMany({ where: { eventId: event.id } });
    const result = await tx.event.update({
      where: { id: event.id },
      data: {
        title: input.title,
        subtitle: input.subtitle || null,
        description: input.description,
        type: input.type,
        startsAt,
        endsAt,
        ...(timeChanged ? { rescheduledAt: new Date() } : {}),
        timezone: input.timezone,
        open: input.open,
        // A restricted or members-only event's link is managed only from its
        // guest panel (the edit form's toggle is for public events), so an
        // edit that keeps it non-open leaves the link — and the link guests
        // it admitted — untouched. A public event that becomes members-only
        // drops its link, since those guests never went through approval.
        guestLinkToken:
          event.visibility === EventVisibility.invited || (!event.open && !input.open)
            ? event.guestLinkToken
            : await resolveGuestLinkToken(tx, event.id, input.guestLinkEnabled && input.open, event.guestLinkToken),
        heroImageUrl,
        meetingUrl,
        livekitRoomName,
        // A legacy Google Meet event's calendar id is meaningless once it
        // moves to another platform.
        ...(platformChanged ? { googleEventId: null } : {}),
        deidentificationConfirmed: input.deidentificationConfirmed,
        meetingOrganizerMessage: input.meetingOrganizerMessage,
        meetingOrganizerMessageImageKey,
        communities: { create: input.communityIds.map((communityId) => ({ communityId })) },
        categories: { create: input.categoryIds.map((categoryId) => ({ categoryId })) },
      },
      select: { id: true },
    });
    // Keep the auto-created discussion thread's title (set from
    // event.title at creation, §4.6) in sync with renames — a no-op
    // updateMany when the host didn't opt into a thread at creation time.
    await tx.forumThread.updateMany({
      where: { eventId: event.id },
      data: { title: input.title },
    });

    if (recurrenceInput) {
      await tx.eventRecurrence.upsert({
        where: { eventId: event.id },
        create: {
          eventId: event.id,
          frequency: recurrenceInput.frequency,
          interval: recurrenceInput.interval,
          byWeekday: recurrenceInput.byWeekday,
          until: recurrenceInput.until,
        },
        update: {
          frequency: recurrenceInput.frequency,
          interval: recurrenceInput.interval,
          byWeekday: recurrenceInput.byWeekday,
          until: recurrenceInput.until,
        },
      });
    } else if (event.recurrence) {
      await tx.eventRecurrence.delete({ where: { eventId: event.id } });
    }

    return result;
  });

  if ((input.heroImage || input.removeHeroImage) && event.heroImageUrl) {
    await deleteEventHeroImage(event.heroImageUrl);
  }
  if (input.meetingOrganizerMessageImage && event.meetingOrganizerMessageImageKey) {
    await deleteMeetingMessageImage(event.meetingOrganizerMessageImageKey);
  }

  // Reschedule notification (Objective 03) — every visibility now notifies
  // its committed audience via notifyEventAudience (shared with
  // cancelEvent), not just restricted events.
  if (timeChanged) {
    const when = formatEventDateTime(startsAt, input.timezone);
    await notifyEventAudience(
      eventId,
      { visibility: event.visibility, open: input.open },
      {
        type: NotificationType.event_rescheduled,
        subject: `Rescheduled: ${input.title}`,
        message: `"${input.title}" has been rescheduled to ${when}.`,
      },
      {
        method: "REQUEST",
        event: {
          id: event.id,
          title: input.title,
          description: input.description,
          startsAt,
          endsAt,
          meetingUrl,
          livekitRoomName,
          recurrence: recurrenceInput,
          recurrenceAnchor: startsAt,
        },
      },
    );
  }

  return updated;
}

/**
 * Save as Draft initiative — saves in-progress changes to an event that's
 * still a draft (`publishedAt === null`). Deliberately much simpler than
 * updateEvent above: no platform-switching/Calendar-sync/reschedule-
 * notification machinery, since none of that meeting infrastructure exists
 * yet for a draft. Replaces communities/categories/invitees/co-hosts
 * wholesale (delete-then-recreate, same pattern updateEvent uses for
 * communities/categories) so a resumed draft's picker state always matches
 * its last save exactly. No completeness checks — see draftEventSchema.
 */
export async function saveEventDraft(
  eventId: string,
  actingUser: UserModel,
  input: {
    title: string;
    subtitle?: string | null;
    description: string | null;
    type: EventType;
    startsAt: string;
    endsAt: string | null;
    open: boolean;
    /** Private guest-invite link on/off (see Event.guestLinkToken) — only honoured for a public (`open`, non-restricted) event. */
    guestLinkEnabled: boolean;
    meetingUrl: string | null;
    deidentificationConfirmed: boolean;
    timezone: string | null;
    heroImage: File | null;
    /** Clear the existing hero image (ignored when a new heroImage is uploaded, which replaces it anyway). */
    removeHeroImage?: boolean;
    visibility: EventVisibility;
    invitedUserIds: string[];
    /** Restricted/public events: raw "External guests" text, kept on the draft (Event.draftExternalGuests) until publish. */
    externalGuests?: string;
    coHostUserIds: string[];
    communityIds: string[];
    categoryIds: string[];
    meetingOrganizerMessage: string | null;
    meetingOrganizerMessageImage: File | null;
    recurrence: {
      frequency: RecurrenceFrequency;
      interval: number;
      byWeekday: number[];
      until: string | null;
    } | null;
  },
): Promise<{ id: string }> {
  const event = await db.event.findUnique({
    where: { id: eventId },
    select: {
      id: true,
      hostId: true,
      heroImageUrl: true,
      meetingOrganizerMessageImageKey: true,
      publishedAt: true,
    },
  });
  if (!event) throw new EventError(404, "Event not found.");

  const isAdmin = actingUser.role === Role.admin;
  const isHost = event.hostId === actingUser.id;
  if (!isAdmin && !isHost) {
    throw new EventError(403, "Only the event's host or an admin can edit it.");
  }
  if (event.publishedAt !== null) {
    throw new EventError(400, "This event is already published — use updateEvent instead.");
  }

  const startsAt = new Date(input.startsAt);
  if (Number.isNaN(startsAt.getTime())) {
    throw new EventError(400, "Start date and time isn't valid.");
  }
  let endsAt: Date | null = null;
  if (input.endsAt) {
    endsAt = new Date(input.endsAt);
    if (Number.isNaN(endsAt.getTime())) {
      throw new EventError(400, "End date and time isn't valid.");
    }
    if (endsAt <= startsAt) {
      throw new EventError(400, "End time must be after the start time.");
    }
  }

  let recurrenceUntil: Date | null = null;
  if (input.recurrence?.until) {
    recurrenceUntil = new Date(input.recurrence.until);
    if (Number.isNaN(recurrenceUntil.getTime())) {
      throw new EventError(400, '"Repeat until" date isn\'t valid.');
    }
  }
  const recurrenceInput: RecurrenceInput | null = input.recurrence
    ? {
        frequency: input.recurrence.frequency,
        interval: input.recurrence.interval,
        byWeekday: input.recurrence.frequency === RecurrenceFrequency.weekly ? input.recurrence.byWeekday : [],
        until: recurrenceUntil,
      }
    : null;

  let heroImageUrl = input.removeHeroImage ? null : event.heroImageUrl;
  if (input.heroImage) {
    try {
      heroImageUrl = await uploadEventHeroImage(input.heroImage);
    } catch (error) {
      if (error instanceof UploadValidationError) {
        throw new EventError(400, error.message);
      }
      throw error;
    }
  }

  let meetingOrganizerMessageImageKey = event.meetingOrganizerMessageImageKey;
  if (input.meetingOrganizerMessageImage) {
    try {
      meetingOrganizerMessageImageKey = await uploadMeetingMessageImage(input.meetingOrganizerMessageImage);
    } catch (error) {
      if (error instanceof UploadValidationError) {
        throw new EventError(400, error.message);
      }
      throw error;
    }
  }

  const isRestricted = input.visibility === EventVisibility.invited;
  // Same rule as createEvent: every visibility keeps its invite list; co-hosts fold in only when restricted.
  const invitedUsers = await resolveEligibleInvitees(
    isRestricted ? [...input.invitedUserIds, ...input.coHostUserIds] : input.invitedUserIds,
    event.hostId,
  );
  const coHostUsers = await db.user.findMany({
    where: {
      id: { in: input.coHostUserIds, notIn: [event.hostId] },
      tier: { in: DIRECTORY_TIERS },
      profile: { listInDirectory: true },
    },
    select: { id: true },
  });

  const updated = await db.$transaction(async (tx) => {
    await tx.eventCommunity.deleteMany({ where: { eventId: event.id } });
    await tx.eventCategory.deleteMany({ where: { eventId: event.id } });
    await tx.eventInvitee.deleteMany({ where: { eventId: event.id } });
    await tx.eventCoHost.deleteMany({ where: { eventId: event.id } });
    const result = await tx.event.update({
      where: { id: event.id },
      data: {
        title: input.title,
        subtitle: input.subtitle || null,
        description: input.description,
        type: input.type,
        startsAt,
        endsAt,
        timezone: input.timezone,
        open: input.open,
        guestLinkToken:
          input.guestLinkEnabled && input.open && input.visibility !== EventVisibility.invited
            ? newGuestLinkToken()
            : null,
        heroImageUrl,
        meetingUrl: input.meetingUrl,
        visibility: input.visibility,
        draftExternalGuests: input.externalGuests?.trim() || null,
        deidentificationConfirmed: input.deidentificationConfirmed,
        meetingOrganizerMessage: input.meetingOrganizerMessage,
        meetingOrganizerMessageImageKey,
        communities: { create: input.communityIds.map((communityId) => ({ communityId })) },
        categories: { create: input.categoryIds.map((categoryId) => ({ categoryId })) },
        invitees:
          invitedUsers.length > 0 ? { create: invitedUsers.map((user) => ({ userId: user.id })) } : undefined,
        coHosts: coHostUsers.length > 0 ? { create: coHostUsers.map((user) => ({ userId: user.id })) } : undefined,
      },
      select: { id: true },
    });

    if (recurrenceInput) {
      await tx.eventRecurrence.upsert({
        where: { eventId: event.id },
        create: {
          eventId: event.id,
          frequency: recurrenceInput.frequency,
          interval: recurrenceInput.interval,
          byWeekday: recurrenceInput.byWeekday,
          until: recurrenceInput.until,
        },
        update: {
          frequency: recurrenceInput.frequency,
          interval: recurrenceInput.interval,
          byWeekday: recurrenceInput.byWeekday,
          until: recurrenceInput.until,
        },
      });
    } else {
      await tx.eventRecurrence.deleteMany({ where: { eventId: event.id } });
    }

    return result;
  });

  if ((input.heroImage || input.removeHeroImage) && event.heroImageUrl) {
    await deleteEventHeroImage(event.heroImageUrl);
  }

  return updated;
}

/**
 * Save as Draft initiative — the draft→published transition for an
 * existing row. Same required-field/invariant shape as createEvent's
 * publish path (Case Discussion de-identification, restricted-visibility
 * invitee requirement) since this genuinely is the event's first real
 * submission, just against a row that already exists instead of a fresh
 * insert. Reuses provisionEventMeeting/recordEventPublishSideEffects/
 * sendEventPublishEmails — the same helpers createEvent's publish path
 * calls — passing this event's own id to provisionEventMeeting rather than
 * generating a new one.
 */
export async function publishEventDraft(
  eventId: string,
  actingUser: UserModel,
  input: {
    title: string;
    subtitle?: string | null;
    description: string | null;
    type: EventType;
    startsAt: string;
    endsAt: string | null;
    open: boolean;
    /** Private guest-invite link on/off (see Event.guestLinkToken) — only honoured for a public (`open`, non-restricted) event. */
    guestLinkEnabled: boolean;
    meetingUrl: string | null;
    deidentificationConfirmed: boolean;
    timezone: string | null;
    heroImage: File | null;
    /** Clear the existing hero image (ignored when a new heroImage is uploaded, which replaces it anyway). */
    removeHeroImage?: boolean;
    visibility: EventVisibility;
    invitedUserIds: string[];
    /** Restricted events: raw "External guests" text, emailed by the route after publish — only read here for the at-least-one-invitee check. */
    externalGuests?: string;
    coHostUserIds: string[];
    communityIds: string[];
    categoryIds: string[];
    meetLinkSource: "manual" | "livekit";
    meetingOrganizerMessage: string | null;
    meetingOrganizerMessageImage: File | null;
    recurrence: {
      frequency: RecurrenceFrequency;
      interval: number;
      byWeekday: number[];
      until: string | null;
    } | null;
  },
): Promise<{ id: string }> {
  const event = await db.event.findUnique({
    where: { id: eventId },
    select: {
      id: true,
      hostId: true,
      heroImageUrl: true,
      meetingOrganizerMessageImageKey: true,
      publishedAt: true,
    },
  });
  if (!event) throw new EventError(404, "Event not found.");

  const isAdmin = actingUser.role === Role.admin;
  const isHost = event.hostId === actingUser.id;
  if (!isAdmin && !isHost) {
    throw new EventError(403, "Only the event's host or an admin can publish it.");
  }
  if (event.publishedAt !== null) {
    throw new EventError(400, "This event is already published.");
  }

  const startsAt = new Date(input.startsAt);
  if (Number.isNaN(startsAt.getTime())) {
    throw new EventError(400, "Start date and time isn't valid.");
  }
  let endsAt: Date | null = null;
  if (input.endsAt) {
    endsAt = new Date(input.endsAt);
    if (Number.isNaN(endsAt.getTime())) {
      throw new EventError(400, "End date and time isn't valid.");
    }
    if (endsAt <= startsAt) {
      throw new EventError(400, "End time must be after the start time.");
    }
  }

  let recurrenceUntil: Date | null = null;
  if (input.recurrence?.until) {
    recurrenceUntil = new Date(input.recurrence.until);
    if (Number.isNaN(recurrenceUntil.getTime())) {
      throw new EventError(400, '"Repeat until" date isn\'t valid.');
    }
  }
  const recurrenceInput: RecurrenceInput | null = input.recurrence
    ? {
        frequency: input.recurrence.frequency,
        interval: input.recurrence.interval,
        byWeekday: input.recurrence.frequency === RecurrenceFrequency.weekly ? input.recurrence.byWeekday : [],
        until: recurrenceUntil,
      }
    : null;

  if (input.type === EventType.case_discussion && !input.deidentificationConfirmed) {
    throw new EventError(400, "Case Discussion events require the de-identification confirmation.");
  }

  const isRestricted = input.visibility === EventVisibility.invited;
  if (isRestricted && input.open) {
    throw new EventError(400, "Restricted events can't be open to the public.");
  }

  const invitedUsers = await resolveEligibleInvitees(
    isRestricted ? [...input.invitedUserIds, ...input.coHostUserIds] : input.invitedUserIds,
    event.hostId,
  );
  if (isRestricted && invitedUsers.length === 0 && splitGuestAddresses(input.externalGuests ?? "").length === 0) {
    throw new EventError(400, "Invite at least one member or external guest.");
  }

  const coHostUsers = await db.user.findMany({
    where: {
      id: { in: input.coHostUserIds, notIn: [event.hostId] },
      tier: { in: DIRECTORY_TIERS },
      profile: { listInDirectory: true },
    },
    select: { id: true },
  });

  const publicEventRecipients = !isRestricted
    ? withoutInvitees(await getCommunityEventRecipients(input.communityIds, event.hostId), invitedUsers)
    : [];

  let heroImageUrl = input.removeHeroImage ? null : event.heroImageUrl;
  if (input.heroImage) {
    try {
      heroImageUrl = await uploadEventHeroImage(input.heroImage);
    } catch (error) {
      if (error instanceof UploadValidationError) {
        throw new EventError(400, error.message);
      }
      throw error;
    }
  }
  let meetingOrganizerMessageImageKey = event.meetingOrganizerMessageImageKey;
  if (input.meetingOrganizerMessageImage) {
    try {
      meetingOrganizerMessageImageKey = await uploadMeetingMessageImage(input.meetingOrganizerMessageImage);
    } catch (error) {
      if (error instanceof UploadValidationError) {
        throw new EventError(400, error.message);
      }
      throw error;
    }
  }

  const host = await db.user.findUnique({ where: { id: event.hostId }, select: { email: true, name: true } });
  const hostName = host?.name ?? "A member";
  const provisioned = await provisionEventMeeting({
    meetLinkSource: input.meetLinkSource,
    meetingUrl: input.meetingUrl,
    title: input.title,
    hasHost: host !== null,
    existingEventId: event.id,
  });

  const updated = await db.$transaction(async (tx) => {
    await tx.eventCommunity.deleteMany({ where: { eventId: event.id } });
    await tx.eventCategory.deleteMany({ where: { eventId: event.id } });
    await tx.eventInvitee.deleteMany({ where: { eventId: event.id } });
    await tx.eventCoHost.deleteMany({ where: { eventId: event.id } });
    const result = await tx.event.update({
      where: { id: event.id },
      data: {
        title: input.title,
        subtitle: input.subtitle || null,
        description: input.description,
        type: input.type,
        startsAt,
        endsAt,
        timezone: input.timezone,
        open: input.open,
        guestLinkToken:
          input.guestLinkEnabled && input.open && input.visibility !== EventVisibility.invited
            ? newGuestLinkToken()
            : null,
        heroImageUrl,
        meetingUrl: provisioned.meetingUrl,
        livekitRoomName: provisioned.livekitRoomName,
        visibility: input.visibility,
        // Published now — the route emails these guests from the form's
        // submitted text, so the stored copy is done with.
        draftExternalGuests: null,
        deidentificationConfirmed: input.deidentificationConfirmed,
        meetingOrganizerMessage: input.meetingOrganizerMessage,
        meetingOrganizerMessageImageKey,
        publishedAt: new Date(),
        communities: { create: input.communityIds.map((communityId) => ({ communityId })) },
        categories: { create: input.categoryIds.map((categoryId) => ({ categoryId })) },
        invitees:
          invitedUsers.length > 0 ? { create: invitedUsers.map((user) => ({ userId: user.id })) } : undefined,
        coHosts: coHostUsers.length > 0 ? { create: coHostUsers.map((user) => ({ userId: user.id })) } : undefined,
      },
      select: { id: true },
    });

    if (recurrenceInput) {
      await tx.eventRecurrence.upsert({
        where: { eventId: event.id },
        create: {
          eventId: event.id,
          frequency: recurrenceInput.frequency,
          interval: recurrenceInput.interval,
          byWeekday: recurrenceInput.byWeekday,
          until: recurrenceInput.until,
        },
        update: {
          frequency: recurrenceInput.frequency,
          interval: recurrenceInput.interval,
          byWeekday: recurrenceInput.byWeekday,
          until: recurrenceInput.until,
        },
      });
    } else {
      await tx.eventRecurrence.deleteMany({ where: { eventId: event.id } });
    }

    await recordEventPublishSideEffects(tx, {
      eventId: result.id,
      hostId: event.hostId,
      hostName,
      title: input.title,
      startsAt,
      timezone: input.timezone,
      isRestricted,
      invitedUserIds: invitedUsers.map((user) => user.id),
      publicEventRecipientIds: publicEventRecipients.map((user) => user.id),
    });

    return result;
  });

  if ((input.heroImage || input.removeHeroImage) && event.heroImageUrl) {
    await deleteEventHeroImage(event.heroImageUrl);
  }

  await sendEventPublishEmails({
    invitedUsers,
    publicEventRecipients,
    eventId: updated.id,
    title: input.title,
    description: input.description,
    hostName,
    startsAt,
    timezone: input.timezone,
    icsEvent: {
      id: updated.id,
      title: input.title,
      description: input.description,
      startsAt,
      endsAt,
      meetingUrl: provisioned.meetingUrl,
      livekitRoomName: provisioned.livekitRoomName,
      recurrence: recurrenceInput,
      recurrenceAnchor: startsAt,
    },
  });

  await ensureCommunityMembership(
    [event.hostId, ...invitedUsers.map((user) => user.id), ...coHostUsers.map((user) => user.id)],
    input.communityIds,
  );

  return { id: updated.id };
}

/**
 * Save as Draft initiative — "Discard Draft". A genuine hard delete, unlike
 * every other Event removal path (cancelEvent's one-way soft-cancel via
 * `cancelledAt`) — safe only because a still-draft event structurally
 * cannot yet have RSVPs, registrations, a discussion thread, recordings, or
 * chat history (all of those are reachable only once an event is
 * published, per getMemberEventById's publishedAt gate), so there is
 * nothing to preserve. Cascade deletes handle communities/categories/
 * recurrence/invitees/co-hosts.
 */
export async function deleteEventDraft(eventId: string, actingUser: UserModel): Promise<void> {
  const event = await db.event.findUnique({
    where: { id: eventId },
    select: { id: true, hostId: true, heroImageUrl: true, meetingOrganizerMessageImageKey: true, publishedAt: true },
  });
  if (!event) throw new EventError(404, "Event not found.");

  const isAdmin = actingUser.role === Role.admin;
  const isHost = event.hostId === actingUser.id;
  if (!isAdmin && !isHost) {
    throw new EventError(403, "Only the event's host or an admin can discard it.");
  }
  if (event.publishedAt !== null) {
    throw new EventError(400, "Only a draft can be discarded — cancel a published event instead.");
  }

  await db.event.delete({ where: { id: event.id } });

  if (event.heroImageUrl) await deleteEventHeroImage(event.heroImageUrl);
  if (event.meetingOrganizerMessageImageKey) await deleteMeetingMessageImage(event.meetingOrganizerMessageImageKey);
}

/** Draft count for the dashboard's "All My Activity" link (Save as Draft initiative). */
export async function getDraftEventCount(hostId: string): Promise<number> {
  return db.event.count({ where: { hostId, publishedAt: null } });
}

/**
 * Adds and/or removes members from an event's invited list after creation
 * (Audience-Restricted Group Events, Objective 03; extended to public and
 * members-only events by "invited members on public events", §4.6). Newly
 * added invitees get the exact same invite notification+email sent at
 * creation (via the shared notifyInvitedUsers/emailInvitedUsers helpers,
 * not duplicated).
 *
 * Restricted event — host or admin only; removed invitees get a "no longer
 * needed" notification+email with a calendar cancellation and lose their
 * RSVP row, since they can no longer see the event at all.
 *
 * Public/members-only event — host, co-host or admin; the event stays open
 * to a removed invitee, so their RSVP (if any) is kept and they're told the
 * invitation was withdrawn, with a calendar cancellation only if they
 * hadn't RSVP'd (an RSVP'd member still plans to come).
 */
export async function updateEventInvitees(
  eventId: string,
  actingUser: UserModel,
  input: { addUserIds: string[]; removeUserIds: string[] },
  /** Server-internal only (updateEventCoHosts): the caller already verified actingUser is a co-host, who may invite the co-hosts they add. Never set from a route. */
  options: { actingIsCoHost?: boolean } = {},
): Promise<{ added: number; removed: number }> {
  const event = await db.event.findUnique({
    where: { id: eventId },
    select: {
      title: true,
      hostId: true,
      visibility: true,
      description: true,
      googleEventId: true,
      cancelledAt: true,
      startsAt: true,
      endsAt: true,
      timezone: true,
      livekitRoomName: true,
      recurrence: { select: RECURRENCE_SELECT },
      communities: { select: { communityId: true } },
    },
  });
  if (!event) throw new EventError(404, "Event not found.");
  const isRestricted = event.visibility === EventVisibility.invited;
  const isAdmin = actingUser.role === Role.admin;
  const isHost = actingUser.id === event.hostId;
  // A public event's co-hosts may manage its invite list too; a restricted
  // one stays host/admin only (a co-host only invites the co-hosts they add).
  const isCoHost =
    options.actingIsCoHost || (!isRestricted && !isAdmin && !isHost && (await isEventCoHost(eventId, actingUser.id)));
  if (!isAdmin && !isHost && !isCoHost) {
    throw new EventError(
      403,
      isRestricted
        ? "Only the event's host or an admin can manage invitees."
        : "Only the event's host, a co-host or an admin can manage invitees.",
    );
  }
  if (event.cancelledAt) throw new EventError(409, "This event has been cancelled.");

  const host = await db.user.findUnique({ where: { id: event.hostId }, select: { email: true, name: true } });
  const hostName = host?.name ?? "A member";

  // Re-resolved against directory eligibility, same rationale as
  // createEvent — ids that aren't eligible (or already invited, or the
  // host) are silently dropped rather than erroring.
  const [addCandidates, alreadyInvited, removeCandidates] = await Promise.all([
    input.addUserIds.length > 0
      ? db.user.findMany({
          where: {
            id: { in: input.addUserIds, notIn: [event.hostId] },
            tier: { in: DIRECTORY_TIERS },
            profile: { listInDirectory: true },
          },
          select: { id: true, email: true, name: true },
        })
      : Promise.resolve([]),
    input.addUserIds.length > 0
      ? db.eventInvitee.findMany({ where: { eventId, userId: { in: input.addUserIds } }, select: { userId: true } })
      : Promise.resolve([]),
    input.removeUserIds.length > 0
      ? db.eventInvitee.findMany({
          where: { eventId, userId: { in: input.removeUserIds } },
          select: {
            userId: true,
            user: {
              select: {
                email: true,
                name: true,
                eventRsvps: { where: { eventId, status: RSVPStatus.going }, select: { id: true } },
              },
            },
          },
        })
      : Promise.resolve([]),
  ]);
  const alreadyInvitedIds = new Set(alreadyInvited.map((row) => row.userId));
  const newInvitees = addCandidates.filter((user) => !alreadyInvitedIds.has(user.id));
  // Adding someone after the event is over shares its page and discussion
  // with them rather than asking for an RSVP — see notifyInvitedUsers.
  const hasEnded = hasEventEnded(event);

  await db.$transaction(async (tx) => {
    if (newInvitees.length > 0) {
      await tx.eventInvitee.createMany({
        data: newInvitees.map((user) => ({ eventId, userId: user.id })),
      });
      await notifyInvitedUsers(tx, {
        eventId,
        title: event.title,
        hostName,
        userIds: newInvitees.map((user) => user.id),
        hasEnded,
      });
    }

    if (removeCandidates.length > 0) {
      const removeIds = removeCandidates.map((row) => row.userId);
      await tx.eventInvitee.deleteMany({ where: { eventId, userId: { in: removeIds } } });
      // A public event stays open to them, so only a restricted event drops their RSVP.
      if (isRestricted) await tx.rSVP.deleteMany({ where: { eventId, userId: { in: removeIds } } });

      await tx.notification.createMany({
        data: removeIds.map((userId) => ({
          recipientId: userId,
          type: NotificationType.event_removed,
          message: removedInviteeMessage(event.title, isRestricted),
          // No link on a restricted event: removed invitees lose access to
          // the event page, so a stored link would 404. A public event's
          // page is still theirs to open.
          link: isRestricted ? null : `/calendar/${eventId}`,
        })),
      });
    }
  });

  // Best-effort, same rationale as every other email call in this file —
  // the DB rows already reflect the new invited list by this point. Our own
  // emails carry the calendar entry: an invite for a new invitee, a
  // cancellation that removes it for a removed one.
  const icsEvent: IcsEventFields = {
    id: eventId,
    title: event.title,
    description: event.description,
    startsAt: event.startsAt,
    endsAt: event.endsAt,
    meetingUrl: null,
    livekitRoomName: event.livekitRoomName,
    recurrence: event.recurrence,
    recurrenceAnchor: event.startsAt,
  };
  await Promise.all([
    emailInvitedUsers(newInvitees, {
      eventId,
      title: event.title,
      hostName,
      startsAt: event.startsAt,
      timezone: event.timezone,
      icsEvent,
      hasEnded,
    }),
    removeCandidates.length > 0
      ? Promise.allSettled(
          removeCandidates.map((row) =>
            sendEventLifecycleEmail(row.user.email, row.user.name ?? "there", {
              subject: `Update: ${event.title}`,
              message: removedInviteeMessage(event.title, isRestricted),
              // No link on a restricted event — same rationale as the in-app notification above.
              ...(isRestricted ? {} : { link: `${APP_URL}/calendar/${eventId}` }),
              // Removes the calendar entry their invitation added — unless,
              // on a public event, they've RSVP'd and still plan to come.
              ics:
                isRestricted || row.user.eventRsvps.length === 0
                  ? buildEventInviteAttachment(icsEvent, "CANCEL", row.user)
                  : undefined,
            }),
          ),
        )
      : Promise.resolve(),
  ]);

  await ensureCommunityMembership(
    newInvitees.map((user) => user.id),
    event.communities.map((c) => c.communityId),
  );

  return { added: newInvitees.length, removed: removeCandidates.length };
}

/** What a member removed from an event's invited list is told (bell and email alike). */
function removedInviteeMessage(title: string, isRestricted: boolean): string {
  return isRestricted
    ? `You are no longer needed for "${title}".`
    : `Your invitation to "${title}" was withdrawn. The event is still open to members if you'd like to attend.`;
}

/**
 * Notifies everyone who committed to an event of a lifecycle change
 * (cancellation, reschedule) — for any visibility: invited members
 * invitees and anyone with a `going` RSVP get a bell notification + email
 * (deduped by userId, since a restricted-event member can be both invited
 * and RSVP'd); external `EventRegistration` signups — no `User` account,
 * so no bell notification is possible — get an email pointing at the
 * public /events listing instead of the member-only /calendar/[eventId]
 * link, since they can't sign in to reach it. Shared by cancelEvent and
 * updateEvent's reschedule path so both lifecycle events notify the same
 * audience the same way.
 */
async function notifyEventAudience(
  eventId: string,
  audience: { visibility: EventVisibility; open: boolean },
  notification: { type: NotificationType; subject: string; message: string },
  /**
   * Set for an event with no Google Calendar event behind it: every
   * recipient's email then carries an .ics that updates (REQUEST) or removes
   * (CANCEL) the entry their earlier confirmation/invite email created. Left
   * unset for an event that still syncs through Google, which emails its own
   * update — sending both would put two entries on their calendar.
   */
  ics?: { event: IcsEventFields; method: "REQUEST" | "CANCEL" },
): Promise<void> {
  // A restricted or members-only event's guests have no public listing to
  // land on, so their emails link to their personal meeting page instead.
  const guestsArePrivate = !audience.open;
  const [invitees, goingRsvps, registrations] = await Promise.all([
    // Any visibility: a public event's invited members hold a calendar
    // invite too, so they're told about (and their entry follows) a
    // cancellation or reschedule even if they never RSVP'd.
    db.eventInvitee.findMany({
      where: { eventId },
      select: { userId: true, user: { select: { email: true, name: true } } },
    }),
    db.rSVP.findMany({
      where: { eventId, status: RSVPStatus.going },
      select: { userId: true, user: { select: { email: true, name: true } } },
    }),
    db.eventRegistration.findMany({ where: { eventId, revokedAt: null }, select: { id: true, email: true, name: true } }),
  ]);

  // Invitees ∪ RSVP'd members, deduped by userId — a restricted-event
  // member who is both invited and RSVP'd gets exactly one notification.
  const members = new Map<string, { email: string; name: string | null }>();
  for (const invitee of invitees) members.set(invitee.userId, invitee.user);
  for (const rsvp of goingRsvps) members.set(rsvp.userId, rsvp.user);

  // A manual meeting URL only goes to people who've committed to attend —
  // going RSVPs and registrants — not invitees who haven't responded yet.
  const goingUserIds = new Set(goingRsvps.map((rsvp) => rsvp.userId));
  const icsFor = (recipient: { email: string; name: string | null }, includeMeetingUrl: boolean) =>
    ics
      ? buildEventInviteAttachment(
          { ...ics.event, meetingUrl: includeMeetingUrl ? ics.event.meetingUrl : null },
          ics.method,
          recipient,
        )
      : undefined;

  if (members.size > 0) {
    const link = `/calendar/${eventId}`;
    await db.notification.createMany({
      data: Array.from(members.keys()).map((recipientId) => ({
        recipientId,
        type: notification.type,
        message: notification.message,
        link,
      })),
    });
    await Promise.allSettled(
      Array.from(members.entries()).map(([userId, member]) =>
        sendEventLifecycleEmail(member.email, member.name ?? "there", {
          subject: notification.subject,
          message: notification.message,
          link: `${APP_URL}${link}`,
          ics: icsFor(member, goingUserIds.has(userId)),
        }),
      ),
    );
  }

  if (registrations.length > 0) {
    await Promise.allSettled(
      registrations.map((registration) =>
        sendEventLifecycleEmail(registration.email, registration.name ?? "there", {
          subject: notification.subject,
          message: notification.message,
          // A cancelled event's pages all 404, so a restricted or members-only
          // event's guest (who has no public listing to land on) gets no link at all.
          link: guestsArePrivate
            ? notification.type === NotificationType.event_cancelled
              ? undefined
              : guestEventLink(eventId, audience, registration.id)
            : `${APP_URL}/events`,
          ics: icsFor(registration, true),
        }),
      ),
    );
  }
}

/**
 * "Open to all members" — the one-way switch of a published restricted
 * event to members-only (PRD §4.6): `visibility: community`, `open: false`.
 * Host or admin only. Never to Public (`open`) — a restricted event can
 * only be opened to members — and never back: members-only/public →
 * restricted doesn't exist, since people who weren't invited may already
 * have RSVP'd.
 *
 * Everything the event already has carries over untouched: invited members
 * (who keep the personal invite list, part 1's invited members on
 * members-only events), their RSVPs, co-hosts, and external guests —
 * emailed guests keep their links and the shareable link keeps requiring
 * approval, since members-only events take guests the same way
 * (linkGuestsNeedApproval). Nobody already involved is emailed.
 *
 * The rest of the community hears about it exactly as if the event had just
 * been published: the normal new-event bell notification (logged in the
 * Resend history) and announcement email, minus the host and existing
 * invitees. `publishedAt` moves to now so it lands at the top of What's New
 * instead of being back-dated to its restricted publish.
 */
export async function openEventToMembers(
  eventId: string,
  actingUser: UserModel,
  input: { open?: boolean } = {},
): Promise<{ id: string }> {
  const event = await db.event.findUnique({
    where: { id: eventId },
    select: {
      id: true,
      title: true,
      description: true,
      hostId: true,
      visibility: true,
      startsAt: true,
      endsAt: true,
      timezone: true,
      cancelledAt: true,
      publishedAt: true,
      recurrence: { select: { until: true } },
      communities: { select: { communityId: true } },
      invitees: { select: { userId: true } },
    },
  });
  if (!event) throw new EventError(404, "Event not found.");
  // Permission first, so a non-host learns nothing about the event's state.
  if (actingUser.role !== Role.admin && event.hostId !== actingUser.id) {
    throw new EventError(403, "Only the event's host or an admin can open it to members.");
  }
  if (input.open) throw new EventError(400, "A restricted event can only be opened to members, not to the public.");
  if (event.visibility !== EventVisibility.invited) {
    throw new EventError(400, "Only a restricted event can be opened to members.");
  }
  if (!event.publishedAt) throw new EventError(400, "Publish this event before opening it to members.");
  if (event.cancelledAt) throw new EventError(400, "This event has been cancelled.");
  if (hasEventEnded(event)) throw new EventError(400, "This event has already taken place.");

  const host = await db.user.findUnique({ where: { id: event.hostId }, select: { name: true } });
  const hostName = host?.name ?? "A member";
  const publicEventRecipients = withoutInvitees(
    await getCommunityEventRecipients(
      event.communities.map((c) => c.communityId),
      event.hostId,
    ),
    event.invitees.map((invitee) => ({ id: invitee.userId })),
  );

  await db.$transaction(async (tx) => {
    // Conditional on still being restricted, so two simultaneous clicks
    // can't announce it twice.
    const switched = await tx.event.updateMany({
      where: { id: eventId, visibility: EventVisibility.invited },
      data: { visibility: EventVisibility.community, open: false, publishedAt: new Date() },
    });
    if (switched.count === 0) throw new EventError(400, "Only a restricted event can be opened to members.");
    await recordEventPublishSideEffects(tx, {
      eventId,
      hostId: event.hostId,
      hostName,
      title: event.title,
      startsAt: event.startsAt,
      timezone: event.timezone,
      isRestricted: false,
      // Already invited when it was restricted — no second invitation.
      invitedUserIds: [],
      publicEventRecipientIds: publicEventRecipients.map((user) => user.id),
    });
  });

  await sendEventPublishEmails({
    invitedUsers: [],
    publicEventRecipients,
    eventId,
    title: event.title,
    description: event.description,
    hostName,
    startsAt: event.startsAt,
    timezone: event.timezone,
  });

  return { id: eventId };
}

/**
 * Cancels an event (host or admin only) — a one-way, soft-delete-style flag
 * (Event.cancelledAt), not a status a host can clear. Also deletes the
 * underlying Google Calendar event if the Meet link was auto-generated.
 *
 * `deleteRecordings` lets the host opt into cleaning up the event's
 * recording(s) at cancel time instead of leaving that for a later trip to
 * My Posts / the event detail page — see deleteAllEventRecordings below for
 * what "delete" means per recording origin.
 */
export async function cancelEvent(
  eventId: string,
  actingUser: UserModel,
  options?: { deleteRecordings?: boolean },
): Promise<void> {
  const event = await db.event.findUnique({
    where: { id: eventId },
    select: {
      open: true,
      title: true,
      description: true,
      startsAt: true,
      endsAt: true,
      meetingUrl: true,
      livekitRoomName: true,
      hostId: true,
      visibility: true,
      googleEventId: true,
      cancelledAt: true,
      recurrence: { select: RECURRENCE_SELECT },
    },
  });
  if (!event) throw new EventError(404, "Event not found.");
  if (event.cancelledAt) throw new EventError(409, "This event has already been cancelled.");

  const isAdmin = actingUser.role === Role.admin;
  const isHost = actingUser.id === event.hostId;
  if (!isAdmin && !isHost) {
    throw new EventError(403, "Only the event's host or an admin can cancel it.");
  }

  await db.event.update({ where: { id: eventId }, data: { cancelledAt: new Date() } });

  if (options?.deleteRecordings) {
    await deleteAllEventRecordings(eventId);
  }

  await notifyEventAudience(
    eventId,
    { visibility: event.visibility, open: event.open },
    {
      type: NotificationType.event_cancelled,
      subject: `Cancelled: ${event.title}`,
      message: `${actingUser.name ?? "The host"} cancelled "${event.title}".`,
    },
    {
      method: "CANCEL",
      event: {
        id: eventId,
        title: event.title,
        description: event.description,
        startsAt: event.startsAt,
        endsAt: event.endsAt,
        meetingUrl: event.meetingUrl,
        livekitRoomName: event.livekitRoomName,
        recurrence: event.recurrence,
        recurrenceAnchor: event.startsAt,
      },
    },
  );
}

/**
 * Best-effort delete of every recording attached to an event — the bulk
 * counterpart to deleteEventRecording/deleteEventRecordingSegment below,
 * used when a host cancels an event and opts to delete its recording(s) in
 * the same step. Cancellation has already been committed by the time this
 * runs, so one recording's external-delete failure is caught and skipped
 * rather than thrown — its row is left in place for the host to retry later
 * from the (still-reachable, per cancelEvent's own cancelled-event
 * handling) event detail page, same as if they'd never asked to delete it.
 *
 * A LiveKit segment with no objectKey and no failedAt is left untouched
 * rather than force-deleted: it may still be actively recording, and
 * deleting that row would just get it silently recreated once its
 * egress_ended webhook lands — see deleteEventRecordingSegment's own doc
 * comment for the same race.
 */
async function deleteAllEventRecordings(eventId: string): Promise<void> {
  const recordings = await db.eventRecording.findMany({
    where: { eventId },
    select: { id: true, origin: true, driveFileId: true, objectKey: true, failedAt: true },
  });

  for (const recording of recordings) {
    try {
      // A legacy Google Meet recording's file lives in the old dedicated
      // Google account, which NASIHA no longer connects to — dropping the row
      // is all that can be done from here.
      if (recording.origin === RecordingOrigin.meet) {
        // nothing external to delete
      } else if (recording.objectKey) {
        await deleteRecordingObject(recording.objectKey);
      } else if (!recording.failedAt) {
        continue;
      }
      await db.eventRecording.delete({ where: { id: recording.id } });
    } catch {
      // Best-effort — leave this row for a later manual retry.
    }
  }
}

/**
 * Deletes one occurrence's legacy Google Meet recording (host or admin
 * only). Google Meet has been retired and NASIHA no longer connects to the
 * Google account that holds the Drive file, so this only removes the
 * EventRecording row (the file itself has to be cleaned up in that account
 * by hand, if at all).
 */
export async function deleteEventRecording(
  eventId: string,
  occurrenceDate: Date,
  actingUser: UserModel,
): Promise<void> {
  const event = await db.event.findUnique({ where: { id: eventId }, select: { hostId: true } });
  if (!event) throw new EventError(404, "Event not found.");

  const isAdmin = actingUser.role === Role.admin;
  const isHost = actingUser.id === event.hostId;
  if (!isAdmin && !isHost) {
    throw new EventError(403, "Only the event's host or an admin can delete its recording.");
  }

  // findFirst, not findUnique on a compound key — [eventId, occurrenceDate]
  // is no longer unique now that a livekit-origin meeting can have multiple
  // segment rows for the same occurrence (see EventRecording's doc comment
  // in prisma/schema.prisma). This route only ever deletes the single
  // Drive-backed `meet` row, so origin is part of the lookup.
  const recording = await db.eventRecording.findFirst({
    where: { eventId, occurrenceDate, origin: RecordingOrigin.meet },
    select: { id: true, driveFileId: true },
  });
  if (!recording) throw new EventError(404, "Recording not found.");

  await db.eventRecording.delete({ where: { id: recording.id } });
}

/**
 * Deletes one LiveKit recording segment (host or admin only) — the
 * per-segment counterpart to deleteEventRecording above, which only ever
 * handles the single Meet-origin row. Removes the MinIO object first when
 * the segment has one (a ready segment); a still-pending or failed segment
 * with no objectKey yet just drops its row — for a pending row that's how a
 * host dismisses/cancels a segment they don't want without waiting on it.
 *
 * Decision on a still-recording segment (egress not yet stopped): blocked
 * with a 409 rather than silently allowed. attachLiveKitEventRecordingSegment
 * upserts by egressId, so deleting a row whose egress is still the room's
 * *currently active* one would just get silently recreated once that
 * egress's egress_ended webhook eventually lands — the delete would look
 * like it worked, then the segment would reappear. A pending row that's
 * already stopped (webhook just hasn't landed yet) isn't blocked — that race
 * window is seconds wide and accepted, same as any other pending/failed
 * segment above.
 */
export async function deleteEventRecordingSegment(
  eventId: string,
  recordingId: string,
  actingUser: UserModel,
): Promise<void> {
  const event = await db.event.findUnique({
    where: { id: eventId },
    select: { hostId: true, livekitRoomName: true },
  });
  if (!event) throw new EventError(404, "Event not found.");

  const isAdmin = actingUser.role === Role.admin;
  const isHost = actingUser.id === event.hostId;
  if (!isAdmin && !isHost) {
    throw new EventError(403, "Only the event's host or an admin can delete its recording.");
  }

  const recording = await db.eventRecording.findFirst({
    where: { id: recordingId, eventId, origin: RecordingOrigin.livekit },
    select: { id: true, objectKey: true, egressId: true, failedAt: true },
  });
  if (!recording) throw new EventError(404, "Recording not found.");

  if (!recording.objectKey && !recording.failedAt && event.livekitRoomName) {
    const current = await getRoomMetadata(event.livekitRoomName);
    if (current?.recording && current.egressId === recording.egressId) {
      throw new EventError(409, "This recording is still in progress — stop it before deleting.");
    }
  }

  if (recording.objectKey) {
    await deleteRecordingObject(recording.objectKey);
  }
  await db.eventRecording.delete({ where: { id: recording.id } });
}

/**
 * Toggles the current member's RSVP for an event (§4.6's `POST
 * /api/events/:id/rsvp`): first RSVP creates a `going` row, a second call
 * flips it to `cancelled` and back, rather than deleting/recreating —
 * `@@unique([eventId, userId])` makes this a plain upsert. Returns the
 * resulting RSVP state and the meetingUrl now visible to this member (null
 * once cancelled).
 */
export async function rsvpToEvent(
  actingUser: UserModel,
  eventId: string,
): Promise<RsvpResult> {
  return applyRsvp(actingUser, eventId, "toggle");
}

/**
 * The explicit "RSVP" button on the member popup for an event the member
 * hasn't RSVP'd to: exactly rsvpToEvent's checks and side effects (calendar
 * invite; host bell on restricted events) but idempotent — it only ever moves
 * the member TO `going`. Already `going` is a no-op with no side effects, so
 * a stale popup can never cancel someone's RSVP the way rsvpToEvent's toggle
 * would. (The silent "Join now" path is ensureGoingRsvp, which also skips the
 * side effects.)
 */
export async function rsvpGoingToEvent(actingUser: UserModel, eventId: string): Promise<RsvpResult> {
  return applyRsvp(actingUser, eventId, "going");
}

type RsvpResult = { rsvped: boolean; meetingUrl: string | null; livekitRoomName: string | null; attendeeCount: number };

async function applyRsvp(actingUser: UserModel, eventId: string, mode: "toggle" | "going"): Promise<RsvpResult> {
  const userId = actingUser.id;
  const event = await db.event.findUnique({
    where: { id: eventId },
    select: {
      title: true,
      description: true,
      startsAt: true,
      endsAt: true,
      timezone: true,
      meetingUrl: true,
      livekitRoomName: true,
      hostId: true,
      visibility: true,
      communities: { select: { community: { select: { id: true } } } },
    },
  });
  if (!event) throw new EventError(404, "Event not found.");

  // RSVPing on a restricted event is gated to the organizer, an admin, or
  // an invited member (Objective 02) — a member who isn't invited can't
  // even see the event per Objective 01's visibility filtering, but this
  // is the belt-and-suspenders enforcement point for the RSVP action
  // itself, same "no caller can bypass it" rationale as the Case
  // Discussion check in createEvent.
  const isRestricted = event.visibility === EventVisibility.invited;
  if (isRestricted && userId !== event.hostId && actingUser.role !== Role.admin) {
    const invited = await db.eventInvitee.findUnique({ where: { eventId_userId: { eventId, userId } } });
    if (!invited) throw new EventError(403, "You're not invited to this event.");
  }

  // Deliberately no community-tag check here: a `visibility: community`
  // event is fully public (PRD §4.6) — its community tags are a browse
  // label, not an audience restriction (see communityVisibilityWhere), and
  // anyone can already find and register for it on the public /events
  // page. The invite-list check above is the only RSVP access gate; a
  // community check here would contradict that, not complete it.

  const existing = await db.rSVP.findUnique({
    where: { eventId_userId: { eventId, userId } },
    select: { status: true },
  });

  const alreadyGoing = existing?.status === RSVPStatus.going;
  const nextStatus = mode === "going" || !alreadyGoing ? RSVPStatus.going : RSVPStatus.cancelled;
  // "going" mode on an already-going RSVP changes nothing — and so must send
  // nothing (no second calendar invite, no second host notification).
  const changed = !(mode === "going" && alreadyGoing);

  if (changed) {
    await db.rSVP.upsert({
      where: { eventId_userId: { eventId, userId } },
      create: { eventId, userId, status: nextStatus },
      update: { status: nextStatus },
    });
  }

  // Bell-only host notification (Objective 02) — restricted events only;
  // skipped when the host RSVPs to their own event (nothing to tell them).
  if (changed && isRestricted && userId !== event.hostId) {
    const responseLabel = nextStatus === RSVPStatus.going ? "going" : "not going";
    await createNotification({
      recipientId: event.hostId,
      type: NotificationType.event_rsvp_response,
      message: `${actingUser.name ?? "A member"} RSVP'd ${responseLabel} to "${event.title}".`,
      link: `/calendar/${eventId}`,
    });
  }

  const rsvped = nextStatus === RSVPStatus.going;

  // Calendar-invite email — only on confirming `going`, not on cancelling
  // back out. Best-effort like every sendXEmail call in this file: the RSVP
  // row above already committed, so a failed/unconfigured send must not
  // fail the RSVP action itself.
  if (changed && rsvped) {
    const icsFilename = `${event.title.replace(/[^a-z0-9]+/gi, "-").toLowerCase() || "event"}.ics`;
    await sendRsvpConfirmationEmail(actingUser.email, actingUser.name ?? "there", {
      id: eventId,
      title: event.title,
      startsAt: event.startsAt,
      timezone: event.timezone,
      meetingUrl: event.meetingUrl,
      livekitRoomName: event.livekitRoomName,
      link: `${APP_URL}/calendar/${eventId}`,
      icsContent: buildEventIcs({
        id: eventId,
        title: event.title,
        description: event.description,
        startsAt: event.startsAt,
        endsAt: event.endsAt,
        meetingUrl: event.meetingUrl,
        livekitRoomName: event.livekitRoomName,
      }),
      icsFilename,
    });
  }

  const [goingCount, registrationCount] = await Promise.all([
    db.rSVP.count({ where: { eventId, status: RSVPStatus.going } }),
    db.eventRegistration.count({ where: { eventId, revokedAt: null } }),
  ]);

  return {
    rsvped,
    // Same host exception as getMemberEvents/getMemberEventById.
    meetingUrl: rsvped || userId === event.hostId ? event.meetingUrl : null,
    livekitRoomName: rsvped || userId === event.hostId ? event.livekitRoomName : null,
    attendeeCount: goingCount + registrationCount,
  };
}

/**
 * The silent RSVP behind the live-events strip's "Join now": makes sure the
 * member has a `going` RSVP (a non-host member needs one for
 * getEventMeetingStatus to let them into the meeting) and nothing else.
 * Unlike rsvpToEvent this is idempotent — it never toggles. A host or an
 * already-`going` member is a no-op, a `cancelled` row is reactivated, and a
 * missing row is created, so repeat clicks can't cancel anyone's RSVP or
 * create duplicates. Access checks: restricted events need host / invitee /
 * admin, else 403 (same gate as rsvpToEvent); a cancelled event or someone
 * else's draft is 404. No community-tag check, same as rsvpToEvent (see its
 * comment on why). Unlike rsvpToEvent it deliberately skips the side
 * effects: no calendar-invite email and no host
 * notification — joining a meeting that's already running shouldn't send
 * either. The member still shows up on the host's roster via the RSVP row.
 */
export async function ensureGoingRsvp(
  actingUser: UserModel,
  eventId: string,
): Promise<{ rsvped: true; created: boolean }> {
  const userId = actingUser.id;
  const event = await db.event.findUnique({
    where: { id: eventId },
    select: {
      hostId: true,
      visibility: true,
      cancelledAt: true,
      publishedAt: true,
      communities: { select: { community: { select: { id: true } } } },
    },
  });
  if (!event || event.cancelledAt || (!event.publishedAt && event.hostId !== userId)) {
    throw new EventError(404, "Event not found.");
  }

  const isHost = event.hostId === userId;
  const isAdmin = actingUser.role === Role.admin;

  if (event.visibility === EventVisibility.invited) {
    if (!isHost && !isAdmin) {
      const invited = await db.eventInvitee.findUnique({ where: { eventId_userId: { eventId, userId } } });
      if (!invited) throw new EventError(403, "You're not invited to this event.");
    }
  }

  // The host reaches the meeting without an RSVP row.
  if (isHost) return { rsvped: true, created: false };

  const existing = await db.rSVP.findUnique({
    where: { eventId_userId: { eventId, userId } },
    select: { status: true },
  });
  if (existing?.status === RSVPStatus.going) return { rsvped: true, created: false };

  try {
    await db.rSVP.upsert({
      where: { eventId_userId: { eventId, userId } },
      create: { eventId, userId, status: RSVPStatus.going },
      update: { status: RSVPStatus.going },
    });
  } catch (error) {
    // A concurrent click created the row first (unique [eventId, userId]) —
    // that's the state we wanted.
    if ((error as { code?: string }).code !== "P2002") throw error;
    return { rsvped: true, created: false };
  }
  return { rsvped: true, created: !existing };
}

/**
 * Captures a non-member's email/name registering interest in an `open`
 * event from the public /events page — the anonymous counterpart to
 * rsvpToEvent above, but writing to EventRegistration (no userId) instead
 * of RSVP. A repeat submission for the same email is idempotent rather than
 * an error: the existing row is reused (matched case-insensitively, so
 * `Sarah@x.com` and `sarah@x.com` are one registration, and older
 * mixed-case rows still match without a migration), `created` is false, and
 * the stored name is NOT overwritten — otherwise anyone could retype
 * someone else's email and rename their registration. New rows store the
 * email lowercased. Callers must only hand the registration id back to the
 * browser when `created` is true: the id is the guest's join credential
 * (`?rid=`), and a repeat submitter hasn't proven they own the email, so for
 * them it only goes out by email.
 * Returns meetingUrl (the caller emails it in the confirmation) — the
 * public /events listing itself still never shows it (per Event's schema
 * comment); registering is the visitor's deliberate signal of intent to
 * attend, so it's the one place a guest does get the join link.
 */
export async function registerForEvent(
  eventId: string,
  input: { email: string; name: string },
): Promise<{
  id: string;
  registrationId: string;
  /** False when this email was already registered for the event. */
  created: boolean;
  /** The name stored on the registration — the existing one for a repeat submission. */
  name: string;
  title: string;
  startsAt: Date;
  timezone: string | null;
  meetingUrl: string | null;
  livekitRoomName: string | null;
  icsContent: string;
  icsFilename: string;
}> {
  const event = await db.event.findUnique({
    where: { id: eventId },
    select: {
      id: true,
      title: true,
      description: true,
      startsAt: true,
      endsAt: true,
      timezone: true,
      open: true,
      visibility: true,
      meetingUrl: true,
      livekitRoomName: true,
    },
  });
  if (!event) throw new EventError(404, "Event not found.");
  // The real enforcement point: even if `open` were ever true on a
  // restricted event (blocked at creation/edit time, but this is a public,
  // unauthenticated route — nothing else stands between an anonymous caller
  // who has the event id and the invite-only guest list otherwise).
  if (!event.open || event.visibility === EventVisibility.invited) {
    throw new EventError(400, "This event isn't open for public registration.");
  }

  const email = input.email.trim().toLowerCase();
  const findExisting = () =>
    db.eventRegistration.findFirst({
      where: { eventId, email: { equals: email, mode: "insensitive" } },
      select: { id: true, name: true },
    });
  let registration = await findExisting();
  let created = false;
  if (!registration) {
    try {
      registration = await db.eventRegistration.create({
        data: { eventId, email, name: input.name },
        select: { id: true, name: true },
      });
      created = true;
    } catch (error) {
      // A concurrent first submission for the same email won the unique
      // (eventId, email) race — treat this one as the repeat.
      if ((error as { code?: string }).code !== "P2002") throw error;
      registration = await findExisting();
      if (!registration) throw error;
    }
  }

  return {
    id: event.id,
    registrationId: registration.id,
    created,
    name: registration.name ?? input.name,
    title: event.title,
    startsAt: event.startsAt,
    timezone: event.timezone,
    meetingUrl: event.meetingUrl,
    livekitRoomName: event.livekitRoomName,
    icsContent: buildEventIcs({
      id: event.id,
      title: event.title,
      description: event.description,
      startsAt: event.startsAt,
      endsAt: event.endsAt,
      meetingUrl: event.meetingUrl,
      livekitRoomName: event.livekitRoomName,
      registrationId: registration.id,
    }),
    icsFilename: `${event.title.replace(/[^a-z0-9]+/gi, "-").toLowerCase() || "event"}.ics`,
  };
}

function formatIcsDate(date: Date): string {
  return date.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}Z$/, "Z");
}

// Escapes text per RFC 5545 §3.3.11 (backslash, comma, semicolon, newline).
function escapeIcsText(value: string): string {
  return value
    .replace(/\\/g, "\\\\")
    .replace(/,/g, "\\,")
    .replace(/;/g, "\\;")
    .replace(/\n/g, "\\n");
}

/**
 * Builds a downloadable .ics for "Add to calendar" (§4.6). `includeMeetingUrl`
 * is decided by the caller (the API route) from the same RSVP gate as
 * getMemberEvents — meetingUrl only ever appears in the ICS body for
 * a member who's RSVP'd `going`.
 */
export function buildEventIcs(event: {
  id: string;
  title: string;
  description: string | null;
  startsAt: Date;
  endsAt: Date | null;
  meetingUrl: string | null;
  /** When meetingUrl is null and this is set, the event is LiveKit-backed — the join link is this event's own in-app meeting page instead of an external URL (LiveKit Meeting Infrastructure initiative). */
  livekitRoomName?: string | null;
  /** Series' repeat rule, if any — anchored at the master Event's own startsAt, per RFC 5545. */
  recurrence?: RecurrenceInput | null;
  recurrenceAnchor?: Date;
  /**
   * Set only for an .ics emailed as a calendar invite/update/cancel (RFC 5546
   * iTIP) rather than downloaded as a plain "Add to calendar" file — adds
   * METHOD, ORGANIZER, this recipient as ATTENDEE, and STATUS. Every .ics
   * carries the same UID and an ever-increasing SEQUENCE, so a later
   * REQUEST/CANCEL updates or removes the entry an earlier one created.
   */
  invite?: { method: "REQUEST" | "CANCEL"; attendee: { email: string; name: string | null } };
  /**
   * Set for an .ics going to an external (non-member) guest: the join link
   * becomes their personal `?rid=` waiting-room link, same as their email's —
   * without it an anonymous guest opening the calendar entry is sent to sign in.
   */
  registrationId?: string | null;
}): string {
  const start = formatIcsDate(event.startsAt);
  const end = formatIcsDate(event.endsAt ?? new Date(event.startsAt.getTime() + 60 * 60 * 1000));
  const joinUrl = event.registrationId
    ? event.meetingUrl || event.livekitRoomName
      ? `${APP_URL}/meet/event/${event.id}?rid=${encodeURIComponent(event.registrationId)}`
      : null
    : event.meetingUrl ?? (event.livekitRoomName ? `${APP_URL}/meet/event/${event.id}` : null);
  const descriptionParts = [event.description, joinUrl ? `Join: ${joinUrl}` : null].filter(
    (part): part is string => Boolean(part),
  );

  const lines = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//Nasiha//Events//EN",
    "CALSCALE:GREGORIAN",
    ...(event.invite ? [`METHOD:${event.invite.method}`] : []),
    "BEGIN:VEVENT",
    // RFC 5545: all instances of a recurring event share one UID — there's
    // no per-instance RECURRENCE-ID override given the app's no-exceptions
    // recurrence model (§4.6), so a single-occurrence download still just
    // carries the whole series' RRULE with that occurrence's own DTSTART/DTEND.
    `UID:${event.id}@nasihaonline`,
    `DTSTAMP:${formatIcsDate(new Date())}`,
    // Seconds since the epoch: monotonic across every send without needing a
    // stored revision counter, which is all iTIP asks of SEQUENCE.
    `SEQUENCE:${Math.floor(Date.now() / 1000)}`,
    `DTSTART:${start}`,
    `DTEND:${end}`,
    `SUMMARY:${escapeIcsText(event.title)}`,
  ];
  if (descriptionParts.length > 0) {
    lines.push(`DESCRIPTION:${escapeIcsText(descriptionParts.join("\n\n"))}`);
  }
  if (joinUrl) {
    lines.push(`LOCATION:${escapeIcsText(joinUrl)}`);
  }
  if (event.recurrence) {
    lines.push(buildRRuleString(event.recurrence, event.recurrenceAnchor ?? event.startsAt));
  }
  if (event.invite) {
    const { attendee } = event.invite;
    lines.push(
      `ORGANIZER;CN=NASIHA:mailto:${ICS_ORGANIZER_EMAIL}`,
      `ATTENDEE;CN=${escapeIcsText(attendee.name ?? attendee.email)};ROLE=REQ-PARTICIPANT;PARTSTAT=NEEDS-ACTION;RSVP=FALSE:mailto:${attendee.email}`,
      `STATUS:${event.invite.method === "CANCEL" ? "CANCELLED" : "CONFIRMED"}`,
    );
  }
  lines.push("END:VEVENT", "END:VCALENDAR");

  return lines.join("\r\n");
}

/**
 * The .ics NASIHA emails to one recipient as a calendar invite (or an update
 * to / cancellation of one) — the replacement for the Google Calendar invite
 * that Google used to send itself. Only used for events with no Google
 * Calendar event behind them; see the callers.
 */
export function buildEventInviteAttachment(
  event: Parameters<typeof buildEventIcs>[0],
  method: "REQUEST" | "CANCEL",
  attendee: { email: string; name: string | null },
): IcsAttachment {
  return {
    method,
    filename: `${event.title.replace(/[^a-z0-9]+/gi, "-").toLowerCase() || "event"}.ics`,
    content: buildEventIcs({ ...event, invite: { method, attendee } }),
  };
}

/**
 * Fetches an event and builds its .ics, gating meetingUrl to a `going`
 * RSVP by this viewer — same rule as the /calendar page and the public
 * /events listing, just applied to the file download instead of a page
 * render. `userId` is null for an unauthenticated request.
 */
export async function getEventIcs(
  eventId: string,
  userId: string | null,
  occurrenceStartIso?: string,
): Promise<{ title: string; ics: string } | null> {
  const event = await db.event.findUnique({
    where: { id: eventId },
    select: {
      id: true,
      title: true,
      description: true,
      startsAt: true,
      endsAt: true,
      meetingUrl: true,
      livekitRoomName: true,
      hostId: true,
      recurrence: { select: RECURRENCE_SELECT },
    },
  });
  if (!event) return null;

  let rsvped = false;
  if (userId) {
    const rsvp = await db.rSVP.findUnique({
      where: { eventId_userId: { eventId, userId } },
      select: { status: true },
    });
    rsvped = rsvp?.status === RSVPStatus.going;
  }

  // Same host exception as getMemberEvents/getMemberEventById/rsvpToEvent.
  const canSeeMeetingUrl = rsvped || (userId !== null && userId === event.hostId);

  let startsAt = event.startsAt;
  let endsAt = event.endsAt;
  if (event.recurrence && occurrenceStartIso) {
    const requested = new Date(occurrenceStartIso);
    if (!Number.isNaN(requested.getTime())) {
      const durationMs = event.endsAt ? event.endsAt.getTime() - event.startsAt.getTime() : null;
      startsAt = requested;
      endsAt = durationMs !== null ? new Date(requested.getTime() + durationMs) : null;
    }
  }

  return {
    title: event.title,
    ics: buildEventIcs({
      id: event.id,
      title: event.title,
      description: event.description,
      startsAt,
      endsAt,
      meetingUrl: canSeeMeetingUrl ? event.meetingUrl : null,
      livekitRoomName: canSeeMeetingUrl ? event.livekitRoomName : null,
      recurrence: event.recurrence ? toRecurrenceInput(event.recurrence) : null,
      recurrenceAnchor: event.startsAt,
    }),
  };
}

// ===== In-app meeting waiting room (meeting-join-experience) =====

/**
 * Powers both the server-rendered /meet/event/[id] page and its ~5s client
 * poll. Access mirrors getMemberEventById's exact existing rule so this
 * introduces no new exposure: unauthenticated access only for an `open`
 * event (same permissiveness as the plain, ungated meetingUrl already
 * emailed to anonymous registrants via sendEventRegistrationConfirmationEmail);
 * a signed-in non-host needs the same community/invitee visibility gate,
 * then the same rsvped-or-host gate that already controls whether the join
 * link appears anywhere else in the app.
 *
 * `registrationId` is the `rid` query param carried by a guest's emailed
 * join link (sendEventRegistrationConfirmationEmail/sendEventRegistrationReminderEmail)
 * — for an anonymous caller (`userId === null`) it is now the actual
 * enforcement of registration, not just how the link is distributed:
 * previously any anonymous caller who knew/guessed an `open` event's id
 * (visible in its public /events/[eventId] URL) could reach the meeting
 * with no registration at all. It must resolve to a real EventRegistration
 * for *this* event or the caller is rejected — same shape as the existing
 * RSVP'd-or-host gate for a signed-in non-host below.
 */
/**
 * Where an email to an anonymous registrant points. A public event's page
 * is on /events; a restricted event has no public page (it 404s there), so
 * its emailed guests are sent to their personal meeting page instead.
 */
/**
 * Where a guest's email sends them: their personal meeting page on an event
 * the public can't register for (restricted or members-only — a signed-out
 * guest can't use the member event page, and there's no Register button),
 * or the public event page for an `open` event.
 */
function guestEventLink(eventId: string, event: { open: boolean }, registrationId: string): string {
  return !event.open
    ? `${APP_URL}/meet/event/${eventId}?rid=${encodeURIComponent(registrationId)}`
    : `${APP_URL}/events/${eventId}`;
}

/** Whether guest (`rid`) access to this event has lapsed — see lib/event-guest-access.ts. */
export function eventGuestAccessExpired(event: { startsAt: Date; endsAt: Date | null; recurrence: RecurrenceRow | null }): boolean {
  let lastOccurrenceStart: Date | null = event.startsAt;
  if (event.recurrence) {
    // An open-ended series never runs out; a bounded one ends at its last
    // rule date on or before `until` (the anchor if the rule yields none).
    lastOccurrenceStart = event.recurrence.until
      ? (buildRRule(toRecurrenceInput(event.recurrence), event.startsAt).before(event.recurrence.until, true) ??
        event.startsAt)
      : null;
  }
  return guestAccessExpired({ startsAt: event.startsAt, endsAt: event.endsAt, lastOccurrenceStart });
}

export async function getEventMeetingStatus(
  eventId: string,
  userId: string | null,
  registrationId?: string | null,
): Promise<{
  title: string;
  organizerName: string;
  started: boolean;
  startsAt: string;
  meetingUrl: string | null;
  /** Unlike meetingUrl, exposed regardless of `started` — a bare room name can't be used to join (the token-mint endpoint independently requires started), and the client needs to know the platform before Start to skip Meet's new-tab dance (LiveKit Meeting Infrastructure initiative). */
  livekitRoomName: string | null;
  organizerMessage: string | null;
  organizerMessageImageUrl: string | null;
  isOrganizer: boolean;
  /** Host or designated co-host (Recording Access initiative) — the two roles allowed to start/stop recording and manage further co-hosts. */
  isHostOrCoHost: boolean;
  /** The host's User.id, matching the `identity` LiveKit issues them (mintLiveKitToken) — lets the client's participant list identify which roster row is the host, distinct from `organizerName` (a display name, not an identity). */
  hostId: string;
  configured: boolean;
  /** True for an anonymous guest (open-event registrant, or an emailed guest of an open or restricted event) — never vetted through a membership application, so no prior Code of Conduct agreement; gates the actual join on a click-through agreement. Signed-in members skip it: they already agreed once at /join. */
  requiresCodeOfConductAgreement: boolean;
  /** `"<name> (guest)"` resolved from `registrationId` for an anonymous caller — never their email, since it's what every other participant sees (LiveKit display name, chat author). Null for a signed-in caller (their own User.name is used instead, see the token route). */
  guestName: string | null;
  /** Anonymous caller only: ask "What should we call you?" before they join — set when the registration has no name, or on a host-invited guest's first visit (prefilled with the name the host typed). Null otherwise. */
  guestNamePrompt: { suggestedName: string | null } | null;
  /** Anonymous caller only, once a Nasiha Conference meeting has ended: their apply-to-join link (/join?gi=), or null if they're already a member/applicant. */
  guestJoinInviteUrl: string | null;
  /** Anonymous caller only: they joined a private event through its shareable link and the host hasn't let them in yet — meetingUrl is withheld and the token/chat routes refuse until then. */
  awaitingHostApproval: boolean;
}> {
  const event = await db.event.findUnique({
    where: { id: eventId },
    select: {
      title: true,
      hostId: true,
      host: { select: { name: true } },
      startsAt: true,
      endsAt: true,
      recurrence: { select: RECURRENCE_SELECT },
      meetingUrl: true,
      livekitRoomName: true,
      meetingStartedAt: true,
      meetingEndedAt: true,
      meetingOrganizerMessage: true,
      meetingOrganizerMessageImageKey: true,
      open: true,
      visibility: true,
      cancelledAt: true,
      communities: { select: { community: { select: { id: true } } } },
    },
  });
  if (!event || event.cancelledAt) throw new EventError(404, "Event not found.");
  // Guest links (`rid`) stop admitting anyone once the event — or a
  // recurring series' final occurrence — is over. Without this a Meet-backed
  // event (whose meetingStartedAt is never cleared) would keep handing its
  // meetingUrl to every old registration indefinitely.
  const guestAccessOver = () => eventGuestAccessExpired(event);

  const isHost = userId !== null && event.hostId === userId;
  const isHostOrCoHost = isHost || (userId !== null && (await isEventCoHost(eventId, userId)));

  let guestName: string | null = null;
  let guestNamePrompt: { suggestedName: string | null } | null = null;
  let guestJoinInvite: string | null = null;
  let awaitingHostApproval = false;
  if (userId === null) {
    // Anonymous access is a registration (`rid`): any kind on an open event;
    // on a restricted or members-only one, a host's email invitation or a
    // shareable-link join (the latter only once the host approves it — see
    // awaitingHostApproval below). Anything else on those — no valid guest
    // registration — is "sign in", since the caller may be a member.
    const guestOnlyByInvite = !event.open;
    const registration = registrationId
      ? await db.eventRegistration.findUnique({
          where: { id: registrationId },
          select: {
            eventId: true,
            email: true,
            name: true,
            source: true,
            revokedAt: true,
            joinedAt: true,
            approvedAt: true,
          },
        })
      : null;
    if (
      guestOnlyByInvite &&
      (!registration ||
        registration.eventId !== eventId ||
        (registration.source !== EventRegistrationSource.invited && registration.source !== EventRegistrationSource.link))
    ) {
      throw new EventError(403, "Sign in to view this meeting.", true);
    }
    if (!registration || registration.eventId !== eventId) {
      throw new EventError(403, "Register for this event to view the meeting.");
    }
    // Host revoked this guest (or rotated the private link that admitted
    // them) — checked here, the single place every anonymous status/token/
    // chat call funnels through, so a revoke takes effect on the next poll.
    if (registration.revokedAt) {
      throw new EventError(403, "Your access to this event has been removed by the host.");
    }
    if (guestAccessOver()) throw new EventError(410, "This event has ended.");
    // First time this guest reaches the meeting — drives the host's "joined"
    // column. Only written once (the status route is polled every ~5s).
    if (!registration.joinedAt) {
      await db.eventRegistration.updateMany({
        where: { id: registrationId!, joinedAt: null },
        data: { joinedAt: new Date() },
      });
    }
    // `registration` predates the joinedAt write above, so a null joinedAt
    // here still means this is the guest's first visit.
    if (!registration.name || (registration.source === EventRegistrationSource.invited && !registration.joinedAt)) {
      guestNamePrompt = { suggestedName: registration.name };
    }
    guestName = guestDisplayName(registration.name);
    awaitingHostApproval =
      guestOnlyByInvite && registration.source === EventRegistrationSource.link && !registration.approvedAt;
    // "Started, then genuinely ended" (see meetingEndedAt) — the waiting
    // room's post-meeting moment to invite a guest to apply.
    if (event.meetingEndedAt && !event.meetingStartedAt) {
      guestJoinInvite = await guestJoinInviteUrl(registrationId!, registration.email);
    }
  } else if (!isHostOrCoHost) {
    // Co-hosts skip the RSVP/visibility checks below, same as the host —
    // they run the meeting rather than attend it. (On a restricted event a
    // co-host is always also an invitee; see updateEventCoHosts.)
    const rsvp = await db.rSVP.findUnique({
      where: { eventId_userId: { eventId, userId } },
      select: { status: true },
    });
    // A signed-in person can also be holding a guest invitation (a host
    // emailed a member's address, or the invitee happens to be logged in
    // when they click). A valid, un-revoked `rid` for this open event is the
    // same credential an anonymous guest uses, so honour it here instead of
    // bouncing them to "RSVP to see the joining details". Ignored when
    // invalid/revoked — they simply fall through to the normal member rules.
    // They still join under their own member identity, not the guest's.
    let hasGuestAccess = false;
    if (rsvp?.status !== RSVPStatus.going && registrationId) {
      const guest = await db.eventRegistration.findUnique({
        where: { id: registrationId },
        select: { eventId: true, source: true, revokedAt: true, joinedAt: true, approvedAt: true },
      });
      if (
        guest &&
        guest.eventId === eventId &&
        (event.open ||
          guest.source === EventRegistrationSource.invited ||
          (guest.source === EventRegistrationSource.link && guest.approvedAt !== null)) &&
        !guest.revokedAt &&
        !guestAccessOver()
      ) {
        hasGuestAccess = true;
        if (!guest.joinedAt) {
          await db.eventRegistration.updateMany({
            where: { id: registrationId, joinedAt: null },
            data: { joinedAt: new Date() },
          });
        }
      }
    }
    // A going RSVP stays valid access even if the event was later re-tagged to a
    // community the member isn't in (or they left it): the reminder list keeps
    // offering Join for it, so re-checking visibility here would 404 them.
    if (rsvp?.status !== RSVPStatus.going && !hasGuestAccess) {
      // Community events aren't narrowed by tag here (see getMemberEventById); invited ones need an invite.
      const visible =
        event.visibility === EventVisibility.community ||
        (await db.eventInvitee.findUnique({ where: { eventId_userId: { eventId, userId } } })) !== null;
      if (!visible) throw new EventError(404, "Event not found.");
    }
    if (rsvp?.status !== RSVPStatus.going && !hasGuestAccess) {
      throw new EventError(403, "RSVP to this event to see the joining details.");
    }
  }

  return {
    title: event.title,
    organizerName: event.host.name ?? "NASIHA Member",
    started: event.meetingStartedAt !== null,
    startsAt: event.startsAt.toISOString(),
    meetingUrl: event.meetingStartedAt && !awaitingHostApproval ? event.meetingUrl : null,
    livekitRoomName: event.livekitRoomName,
    organizerMessage: event.meetingOrganizerMessage,
    organizerMessageImageUrl: getMeetingMessageImageUrl(event.meetingOrganizerMessageImageKey),
    isOrganizer: isHost,
    isHostOrCoHost,
    hostId: event.hostId,
    configured: event.meetingUrl !== null || event.livekitRoomName !== null,
    // Anonymous guests only — every signed-in attendee is a member who
    // already agreed at /join.
    requiresCodeOfConductAgreement: userId === null,
    guestName,
    guestNamePrompt,
    guestJoinInviteUrl: guestJoinInvite,
    awaitingHostApproval,
  };
}

/**
 * Saves the name an anonymous guest typed into the waiting room's
 * "What should we call you?" prompt. Access is re-checked through
 * getEventMeetingStatus (same rid rules as status/token/chat — revoked,
 * expired and cancelled all refuse), so this can't name someone else's
 * registration.
 */
export async function setEventGuestName(eventId: string, registrationId: string, name: string): Promise<void> {
  await getEventMeetingStatus(eventId, null, registrationId);
  await db.eventRegistration.update({ where: { id: registrationId }, data: { name } });
}

/** Recording Access initiative — is `userId` a designated co-host of `eventId`? DB is authoritative, not LiveKit's ephemeral room state (see EventCoHost's doc comment in schema.prisma). */
export async function isEventCoHost(eventId: string, userId: string): Promise<boolean> {
  const row = await db.eventCoHost.findUnique({
    where: { eventId_userId: { eventId, userId } },
    select: { id: true },
  });
  return row !== null;
}

/**
 * Grants or revokes co-host status for `targetUserId` on `eventId`, called
 * by an attendee during a live meeting. Authorization is enforced here
 * (same convention as updateEventInvitees above), not left to the route:
 * only the host or an existing co-host may call this, and the host itself
 * can't be targeted (fixed via Event.hostId, not toggleable). Returns the
 * event's full current co-host user-id list so the route can mirror it
 * into LiveKit room metadata for every connected client's participant list.
 */
export async function setEventCoHost(
  eventId: string,
  actingUserId: string,
  targetUserId: string,
  isCoHost: boolean,
): Promise<string[]> {
  const event = await db.event.findUnique({ where: { id: eventId }, select: { hostId: true, cancelledAt: true } });
  if (!event || event.cancelledAt) throw new EventError(404, "Event not found.");

  const actingIsHost = actingUserId === event.hostId;
  if (!actingIsHost && !(await isEventCoHost(eventId, actingUserId))) {
    throw new EventError(403, "Only the host or a co-host can manage co-hosts.");
  }
  if (targetUserId === event.hostId) {
    throw new EventError(400, "The host is already the host — co-host status doesn't apply to them.");
  }

  if (isCoHost) {
    const target = await db.user.findUnique({ where: { id: targetUserId }, select: { id: true } });
    if (!target) throw new EventError(404, "Member not found.");
    await db.eventCoHost.upsert({
      where: { eventId_userId: { eventId, userId: targetUserId } },
      create: { eventId, userId: targetUserId },
      update: {},
    });
  } else {
    await db.eventCoHost.deleteMany({ where: { eventId, userId: targetUserId } });
  }
  const rows = await db.eventCoHost.findMany({ where: { eventId }, select: { userId: true } });
  return rows.map((row) => row.userId);
}

/**
 * Adds and/or removes co-hosts on a Nasiha Conference event at any time
 * before or during the meeting, for any visibility (public events included)
 * — the pre-meeting counterpart to setEventCoHost's live, in-meeting
 * toggle, and the post-publish counterpart to createEvent's coHostUserIds.
 * Same authority as the live toggle plus admins: the host, an existing
 * co-host, or an admin. Additions are re-resolved against the same
 * directory eligibility as createEvent (ineligible ids, the host and
 * existing co-hosts are silently skipped). On a restricted event, new
 * co-hosts are also invited (updateEventInvitees). Returns the full current
 * list plus enough state for the route to mirror it into a live room's
 * metadata.
 */
export async function updateEventCoHosts(
  eventId: string,
  actingUser: UserModel,
  input: { addUserIds: string[]; removeUserIds: string[] },
): Promise<{ coHostUserIds: string[]; livekitRoomName: string | null; meetingLive: boolean }> {
  const event = await db.event.findUnique({
    where: { id: eventId },
    select: {
      hostId: true,
      cancelledAt: true,
      visibility: true,
      livekitRoomName: true,
      meetingStartedAt: true,
      communities: { select: { communityId: true } },
    },
  });
  if (!event) throw new EventError(404, "Event not found.");
  if (event.cancelledAt) throw new EventError(409, "This event has been cancelled.");
  if (!event.livekitRoomName) {
    throw new EventError(400, "Co-hosts are only available for Nasiha Conference meetings.");
  }

  const isAdmin = actingUser.role === Role.admin;
  const isHost = actingUser.id === event.hostId;
  const isCoHost = !isAdmin && !isHost && (await isEventCoHost(eventId, actingUser.id));
  if (!isAdmin && !isHost && !isCoHost) {
    throw new EventError(403, "Only the host, a co-host, or an admin can manage co-hosts.");
  }

  const addCandidates =
    input.addUserIds.length > 0
      ? await db.user.findMany({
          where: {
            id: { in: input.addUserIds, notIn: [event.hostId] },
            tier: { in: DIRECTORY_TIERS },
            profile: { listInDirectory: true },
          },
          select: { id: true },
        })
      : [];
  if (input.addUserIds.length > 0 && addCandidates.length === 0) {
    throw new EventError(400, "That member can't be added as a co-host.");
  }
  const addIds = addCandidates.map((user) => user.id).filter((id) => !input.removeUserIds.includes(id));

  const rows = await db.$transaction(async (tx) => {
    if (addIds.length > 0) {
      await tx.eventCoHost.createMany({
        data: addIds.map((userId) => ({ eventId, userId })),
        skipDuplicates: true,
      });
    }
    if (input.removeUserIds.length > 0) {
      await tx.eventCoHost.deleteMany({ where: { eventId, userId: { in: input.removeUserIds } } });
    }
    return tx.eventCoHost.findMany({ where: { eventId }, select: { userId: true } });
  });

  // Only invitees can see a restricted event or join its meeting, so a new
  // co-host is invited too (with the usual invitation; anyone already
  // invited is skipped). Removing a co-host leaves them invited.
  if (event.visibility === EventVisibility.invited && addIds.length > 0) {
    await updateEventInvitees(eventId, actingUser, { addUserIds: addIds, removeUserIds: [] }, { actingIsCoHost: isCoHost });
  }

  // Same rationale as createEvent's ensureCommunityMembership call for co-hosts.
  if (addIds.length > 0) {
    await ensureCommunityMembership(
      addIds,
      event.communities.map((c) => c.communityId),
    );
  }

  return {
    coHostUserIds: rows.map((row) => row.userId),
    livekitRoomName: event.livekitRoomName,
    meetingLive: event.meetingStartedAt !== null,
  };
}

/**
 * Attaches one finished LiveKit recording segment (objective 4) to whichever
 * Event owns `roomName`, called from the egress_ended webhook handler.
 * Upserted on `egressId` (unique) so a redelivered webhook is a no-op
 * rather than a duplicate row. Returns false if no Event owns this room
 * (the caller then tries the MeetingRequest side — see
 * attachLiveKitMeetingRequestRecordingSegment in meeting-requests-server.ts
 * — `livekitRoomName` is effectively unique across both tables, same
 * assumption resetMeetingOnRoomEmpty already relies on).
 *
 * occurrenceDate resolution for a recurring event mirrors
 * getMemberEventById's own "which occurrence" logic, just anchored to when
 * the recording actually started rather than to "now" — the closest
 * scheduled occurrence at or before segment.startedAt.
 */
export async function attachLiveKitEventRecordingSegment(
  roomName: string,
  segment: { egressId: string; objectKey: string | null; startedAt: Date; durationSeconds?: number },
): Promise<boolean> {
  const event = await db.event.findFirst({
    where: { livekitRoomName: roomName },
    select: { id: true, startsAt: true, recurrence: { select: RECURRENCE_SELECT } },
  });
  if (!event) return false;

  let occurrenceDate = event.startsAt;
  if (event.recurrence) {
    const rule = buildRRule(toRecurrenceInput(event.recurrence), event.startsAt);
    occurrenceDate = rule.before(segment.startedAt, true) ?? event.startsAt;
  }

  await db.eventRecording.upsert({
    where: { egressId: segment.egressId },
    create: {
      eventId: event.id,
      occurrenceDate,
      origin: RecordingOrigin.livekit,
      objectKey: segment.objectKey,
      egressId: segment.egressId,
      startedAt: segment.startedAt,
      durationSeconds: segment.durationSeconds,
    },
    // Called twice per segment: once at Record-click time with objectKey
    // null (creates the pending row), once from the egress_ended webhook
    // with the real key (fills it in). Only write objectKey/startedAt when
    // a real value is given, so the second call can't clobber an
    // already-resolved row back to null on a stray redelivery/race.
    update:
      segment.objectKey !== null
        ? { objectKey: segment.objectKey, startedAt: segment.startedAt, durationSeconds: segment.durationSeconds }
        : {},
  });
  return true;
}

/**
 * Marks a LiveKit recording segment as failed (egress_ended reported
 * EGRESS_FAILED/EGRESS_ABORTED/no file result) — updateMany rather than
 * update since the row is expected to exist (created at Record-click
 * time) but this must never throw if it somehow doesn't. Returns whether
 * a row was actually matched, same try-Event-then-MeetingRequest pattern
 * as attachLiveKitEventRecordingSegment's caller.
 */
export async function markLiveKitEventRecordingSegmentFailed(egressId: string): Promise<boolean> {
  const result = await db.eventRecording.updateMany({
    where: { egressId },
    data: { failedAt: new Date() },
  });
  return result.count > 0;
}

/**
 * Compiles this room's staged LiveKit chat messages (EventChatMessage,
 * captured live via POST /api/events/[id]/meeting/chat) into a single
 * chat-log-formatted ForumPost on the event's discussion thread, auto-
 * creating the thread via startEventDiscussion if the event doesn't have
 * one yet (bug fixed 2026-08-26: previously no-op'd in that case, silently
 * dropping the whole chat log with the staged rows never cleaned up either
 * — a discussion thread being merely optional at event creation shouldn't
 * mean in-meeting chat is lost). Called from the room_finished webhook
 * handler right after resetMeetingOnRoomEmpty. No-ops silently — never
 * throws, matching every other LiveKit webhook side-effect's best-effort
 * philosophy — only when there's no matching Event or no staged messages.
 * Posted as the event's own host (not a system/admin account — there's no
 * dedicated one in this app, and posting under an unrelated admin's name
 * read as confusing/misleading in practice), same as every other post that
 * host could make in their own event's thread.
 *
 * occurrenceDate resolution mirrors attachLiveKitEventRecordingSegment's
 * "closest scheduled occurrence at or before X" logic, anchored to the
 * room_finished instant rather than a recording's startedAt — this is what
 * lets a recurring event's separate occurrences each link to their own
 * transcript (EventChatTranscript) rather than one clobbering another's.
 */
export async function finalizeEventChatTranscript(roomName: string): Promise<void> {
  const event = await db.event.findFirst({
    where: { livekitRoomName: roomName },
    select: {
      id: true,
      hostId: true,
      forumThread: { select: { id: true } },
      timezone: true,
      startsAt: true,
      recurrence: { select: RECURRENCE_SELECT },
    },
  });
  if (!event) return;

  const messages = await db.eventChatMessage.findMany({
    where: { eventId: event.id },
    orderBy: { sentAt: "asc" },
  });
  if (messages.length === 0) return;

  // Bug fixed 2026-08-26: previously no-op'd here when the event had no
  // discussion thread yet (host never clicked "Start a Discussion"),
  // silently dropping the entire chat log — worse, the EventChatMessage
  // rows below are only deleted after a successful post, so they were
  // never cleaned up either, just orphaned. Auto-create the thread instead,
  // the same idempotent path the manual button uses — the host always
  // passes its own canView check, so this never 404s.
  const threadId = event.forumThread?.id ?? (await startEventDiscussion(event.id, event.hostId)).threadId;

  const endedAt = new Date();
  let occurrenceDate = event.startsAt;
  if (event.recurrence) {
    const rule = buildRRule(toRecurrenceInput(event.recurrence), event.startsAt);
    occurrenceDate = rule.before(endedAt, true) ?? event.startsAt;
  }

  // ForumPost bodies render as plain text (forum-thread-view.tsx's single
  // whitespace-pre-wrap <p>, not Markdown) — Markdown emphasis here would
  // show up as literal asterisks, and single-\n-separated lines read as one
  // dense block. Each entry gets its own "Name — time" header line plus a
  // blank line before the next entry, so plain-text wrapping still reads
  // like a chat log instead of a wall of text.
  const heading = `Chat transcript — meeting adjourned ${formatEventDateTime(endedAt, event.timezone)}`;
  const entries = messages.map((message) => {
    const authorLabel =
      message.authorUserId === event.hostId ? `${message.authorName} (Organizer)` : message.authorName;
    return `${authorLabel} — ${formatEventTime(message.sentAt, event.timezone)}\n${message.body}`;
  });
  const body = [heading, ...entries].join("\n\n");

  const post = await createForumPost(
    threadId,
    event.hostId,
    { body, parentId: null, deidentificationConfirmed: false },
    true,
  );
  await enqueueForumThreadIndexSync(threadId);
  await db.eventChatTranscript.create({
    data: { eventId: event.id, occurrenceDate, forumPostId: post.id },
  });
  await db.eventChatMessage.deleteMany({ where: { eventId: event.id } });
}

/**
 * Access check for one LiveKit recording segment's streaming route
 * (app/api/events/[id]/recording/[recordingId]/route.ts) — same
 * rsvped-or-host visibility gate getMemberEventById already applies to
 * recordingUrl/liveKitRecordingSegments, re-derived here rather than
 * reused directly since the route only needs this one recording's object
 * key, not the whole event detail payload. Requires a signed-in userId,
 * same as getMemberEventById/deleteEventRecording — an open event's
 * anonymous attendee can join the live meeting, but recordings (Meet or
 * LiveKit) have never been exposed to a signed-out viewer anywhere in this
 * codebase, so this doesn't introduce a new anonymous-access case. An admin
 * bypasses the visibility/host/invitee/RSVP gate entirely (objective
 * c602a120) — including the outer `where`, not just the `if` below it,
 * since a non-matching event would otherwise 404 before the bypass ever
 * gets a chance to apply.
 */
export async function getEventRecordingObjectKey(
  eventId: string,
  recordingId: string,
  actingUser: UserModel,
): Promise<string> {
  const isAdmin = actingUser.role === Role.admin;
  const member = isAdmin ? null : await getMemberCommunityContext(actingUser.id);
  const event = await db.event.findFirst({
    where: {
      id: eventId,
      ...(isAdmin
        ? {}
        : {
            OR: [
              { visibility: EventVisibility.community, ...communityVisibilityWhere(member) },
              { hostId: actingUser.id },
              { invitees: { some: { userId: actingUser.id } } },
            ],
          }),
    },
    select: {
      hostId: true,
      visibility: true,
      invitees: { where: { userId: actingUser.id }, select: { userId: true } },
      rsvps: { where: { userId: actingUser.id, status: RSVPStatus.going }, select: { id: true } },
      communities: { select: { community: { select: { id: true } } } },
    },
  });
  if (!event) throw new EventError(404, "Event not found.");

  if (!isAdmin) {
    const isHost = event.hostId === actingUser.id;
    const rsvped = event.rsvps.length > 0;
    // A restricted event's invitee list IS its access control (see this
    // query's own OR clause) — RSVP is a separate "I'm planning to attend"
    // signal that shouldn't also be required just to watch a recording,
    // especially since the exact reason to share a recording is often that
    // an invitee missed the live meeting and so never RSVP'd going. A
    // community event is public to every member by definition, so its
    // recording is too — RSVP isn't required there either.
    const invitedToRestrictedEvent = event.visibility === EventVisibility.invited && event.invitees.length > 0;
    const isCommunityEvent = isEventVisibleToMember(event, member);
    if (!isHost && !rsvped && !invitedToRestrictedEvent && !isCommunityEvent) {
      throw new EventError(403, "RSVP to this event to view its recording.");
    }
  }

  const recording = await db.eventRecording.findFirst({
    where: { id: recordingId, eventId, origin: RecordingOrigin.livekit },
    select: { objectKey: true },
  });
  if (!recording?.objectKey) throw new EventError(404, "Recording not found.");
  return recording.objectKey;
}

/**
 * Resolves the link for one occurrence's legacy Meet-origin recording — now
 * just its stored Google Drive playback link (Google Meet is retired and
 * NASIHA no longer signs in to Drive to mint direct-download links) — same rsvped-or-host access gate getMemberEventById already
 * applies to `recordingUrl`, re-derived here for the same reason
 * getEventRecordingObjectKey re-derives it rather than reusing the whole
 * event detail payload.
 */
export async function getEventMeetRecordingDownloadUrl(
  eventId: string,
  occurrenceDate: Date,
  userId: string,
): Promise<string> {
  const member = await getMemberCommunityContext(userId);
  const event = await db.event.findFirst({
    where: {
      id: eventId,
      OR: [
        { visibility: EventVisibility.community, ...communityVisibilityWhere(member) },
        { hostId: userId },
        { invitees: { some: { userId } } },
        { rsvps: { some: { userId, status: RSVPStatus.going } } },
      ],
    },
    select: {
      hostId: true,
      visibility: true,
      invitees: { where: { userId }, select: { userId: true } },
      rsvps: { where: { userId, status: RSVPStatus.going }, select: { id: true } },
      communities: { select: { community: { select: { id: true } } } },
    },
  });
  if (!event) throw new EventError(404, "Event not found.");

  const isHost = event.hostId === userId;
  const rsvped = event.rsvps.length > 0;
  // Same rationale as getEventRecordingObjectKey's identical check above.
  const invitedToRestrictedEvent = event.visibility === EventVisibility.invited && event.invitees.length > 0;
  const isCommunityEvent = isEventVisibleToMember(event, member);
  if (!isHost && !rsvped && !invitedToRestrictedEvent && !isCommunityEvent) {
    throw new EventError(403, "RSVP to this event to view its recording.");
  }

  const recording = await db.eventRecording.findFirst({
    where: { eventId, occurrenceDate, origin: RecordingOrigin.meet },
    select: { recordingUrl: true },
  });
  if (!recording?.recordingUrl) throw new EventError(404, "Recording not found.");
  return recording.recordingUrl;
}

/** Host-only: sets/edits the optional waiting-room message + image shown to attendees before Start. */
export async function updateEventMeetingMessage(
  eventId: string,
  actingUser: UserModel,
  input: { message: string | null; image: File | null; removeImage: boolean },
): Promise<void> {
  const event = await db.event.findUnique({
    where: { id: eventId },
    select: { hostId: true, meetingOrganizerMessageImageKey: true },
  });
  if (!event) throw new EventError(404, "Event not found.");
  if (event.hostId !== actingUser.id) {
    throw new EventError(403, "Only the event's host can edit this message.");
  }

  let imageKey = event.meetingOrganizerMessageImageKey;
  if (input.image) {
    try {
      imageKey = await uploadMeetingMessageImage(input.image);
    } catch (error) {
      if (error instanceof UploadValidationError) throw new EventError(400, error.message);
      throw error;
    }
  } else if (input.removeImage) {
    imageKey = null;
  }

  await db.event.update({
    where: { id: eventId },
    data: { meetingOrganizerMessage: input.message, meetingOrganizerMessageImageKey: imageKey },
  });

  if (imageKey !== event.meetingOrganizerMessageImageKey && event.meetingOrganizerMessageImageKey) {
    await deleteMeetingMessageImage(event.meetingOrganizerMessageImageKey);
  }
}

/** Host-only: marks the meeting live, triggering waiting attendees' auto-redirect on their next poll. No-op if the event has no meeting link/room configured (neither Meet nor LiveKit) — mirrors google-calendar.ts's non-fatal philosophy. */
export async function startEventMeeting(eventId: string, actingUser: UserModel): Promise<void> {
  const event = await db.event.findUnique({
    where: { id: eventId },
    select: { hostId: true, meetingUrl: true, livekitRoomName: true },
  });
  if (!event) throw new EventError(404, "Event not found.");
  if (event.hostId !== actingUser.id) {
    throw new EventError(403, "Only the event's host can start the meeting.");
  }
  // Bug fixed 2026-08-24: this only checked meetingUrl, so clicking "Start
  // Meeting" silently no-op'd for every LiveKit-backed event — meetingUrl
  // is always null there, livekitRoomName is used instead.
  if (!event.meetingUrl && !event.livekitRoomName) return;

  await db.event.update({
    where: { id: eventId },
    data: { meetingStartedAt: new Date(), meetingEndedAt: null },
  });
}

/**
 * Host-only: un-starts the meeting — meetingStartedAt has no "ended"
 * concept (no Meet API polling), so this is the only way to make the
 * waiting room apply again after a Start click (e.g. started too early,
 * or reusing the flow for a recurring series' next occurrence, which
 * shares this same Event row).
 */
export async function resetEventMeeting(eventId: string, actingUser: UserModel): Promise<void> {
  const event = await db.event.findUnique({ where: { id: eventId }, select: { hostId: true } });
  if (!event) throw new EventError(404, "Event not found.");
  if (event.hostId !== actingUser.id) {
    throw new EventError(403, "Only the event's host can reset the meeting.");
  }

  await db.event.update({ where: { id: eventId }, data: { meetingStartedAt: null } });
}

/**
 * "People you met here" (Contextual Message entry points): the other members
 * who took part in a *past* session, so the viewer can say hello after the
 * fact. On a Nasiha Conference session with meeting data, that's everyone who
 * was actually in the meeting (lib/meeting-presence-server.ts) plus the host —
 * an RSVP'd no-show never appears, and someone who joined without RSVPing
 * does. Otherwise (a Meet/in-person event, or a session from before presence
 * tracking) it falls back to everyone who RSVP'd going or was checked in as an
 * attendee, plus the host.
 *
 * Returns null (render nothing) unless the session is over and the viewer was
 * themselves part of it (host, or by the same participation rule) and is
 * Inbox-eligible — a non-participant learns nothing about who attended. Every
 * candidate goes through the Directory visibility gate (listInDirectory, tier,
 * suspended), so members who hid themselves never appear, and the viewer is
 * excluded.
 */
/** `helloSent`: the viewer already used "Say hello" on this guest (one per member per guest). */
export type EventGuestMet = { id: string; name: string | null; helloSent: boolean };

export async function getPeopleYouMetAtEvent(
  event: { seriesId: string; hostId: string; startsAt: Date | string; livekitRoomName?: string | null },
  viewer: { id: string; tier: UserModel["tier"] },
): Promise<{ members: DirectoryMember[]; guests: EventGuestMet[] } | null> {
  const occurrenceDate = new Date(event.startsAt);
  if (occurrenceDate >= new Date()) return null;
  if (!viewer.tier || !INBOX_TIERS.includes(viewer.tier)) return null;

  const presence = event.livekitRoomName ? await getPresenceMinutes(event.seriesId, occurrenceDate) : null;

  let participantIds: string[];
  if (presence?.tracked) {
    participantIds = Array.from(presence.minutesByUser.keys());
  } else {
    const [rsvps, attendances] = await Promise.all([
      db.rSVP.findMany({
        where: { eventId: event.seriesId, status: RSVPStatus.going },
        select: { userId: true },
      }),
      db.attendance.findMany({
        where: { eventId: event.seriesId, role: AttendanceRole.attendee },
        select: { userId: true },
      }),
    ]);
    participantIds = [...rsvps.map((r) => r.userId), ...attendances.map((a) => a.userId)];
  }

  const participants = new Set<string>([event.hostId, ...participantIds]);
  if (!participants.has(viewer.id)) return null;

  participants.delete(viewer.id);
  const [members, guests] = await Promise.all([
    getDirectoryMembersByIds(Array.from(participants)),
    getEventGuestsMet(event.seriesId, occurrenceDate, viewer.id),
  ]);
  return {
    members: Array.from(members.values()).sort((a, b) => (a.name ?? "").localeCompare(b.name ?? "")),
    guests,
  };
}

/**
 * External (email) guests who were actually in this session's meeting, by
 * name only — a guest's email was given to the host, not to the other
 * attendees, so it's never selected here (it never reaches the page). Comes from LiveKit presence (GuestMeetingPresence),
 * not EventRegistration.joinedAt, which is set the moment a guest opens the
 * event page — often right after registering, days before. A Meet/in-person
 * event, or a session before guest tracking existed, has none. A guest the
 * host later revoked is left out.
 */
async function getEventGuestsMet(seriesId: string, occurrenceDate: Date, viewerId: string): Promise<EventGuestMet[]> {
  const registrations = await db.eventRegistration.findMany({
    where: { eventId: seriesId, revokedAt: null, meetingPresences: { some: { occurrenceDate } } },
    select: { id: true, name: true, hellos: { where: { senderId: viewerId }, select: { id: true } } },
  });
  return registrations
    .map(({ id, name, hellos }) => ({ id, name, helloSent: hellos.length > 0 }))
    .sort((a, b) => (a.name ?? "").localeCompare(b.name ?? ""));
}
