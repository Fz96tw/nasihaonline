import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";
import { getSessionUser } from "@/lib/auth";
import { getEventAttendanceChecklist } from "@/lib/attendance-server";
import {
  getEventAttendees,
  getEventCoHosts,
  isEventCoHost,
  getEventNotificationBroadcasts,
  getEventAttendeeMessages,
  getEventAttendeeMessageRecipientCounts,
  getEventRoster,
  getMemberEventById,
  getPeopleYouMetAtEvent,
  isEventPubliclyVisible,
} from "@/lib/events-server";
import { getDirectoryMemberById, getMentionableMembers } from "@/lib/members-server";
import { getForumThreadDetail } from "@/lib/forums-server";
import { EVENTS_FORUM_SLUG } from "@/lib/forums";
import { EventDetail } from "@/components/calendar/event-detail";
import { SavedBanner } from "@/components/saved-banner";
import { EventDiscussionLink } from "@/components/calendar/event-discussion-link";
import { DeleteEventDiscussionButton } from "@/components/calendar/delete-event-discussion-button";
import { ForumThreadView } from "@/components/forums/forum-thread-view";
import { PeopleYouMet } from "@/components/calendar/people-you-met";
import { BackLink } from "@/components/back-link";
import { HighlightText } from "@/components/highlight-text";
import { RestrictedAccessNotice } from "@/components/restricted-access-notice";
import { FEED_TYPE_LABELS } from "@/lib/feed";
import { EventVisibility, Role } from "@/lib/generated/prisma/enums";

export async function generateMetadata({ params }: { params: { eventId: string } }): Promise<Metadata> {
  const user = await getSessionUser();
  const isPrivileged = user?.role === Role.admin || user?.role === Role.moderator;
  const event = user ? await getMemberEventById(user.id, params.eventId, undefined, isPrivileged) : null;
  return { title: event ? `${event.title} — Calendar` : "Event unavailable" };
}

/**
 * /calendar/[eventId] (§4.6) — single-event detail, member-only like
 * /calendar itself. `?occurrence=` (a recurring event's specific session
 * ISO start, set by CalendarView's occurrence-aware links) resolves which
 * session this view is for; a bare link (e.g. from a notification) falls
 * back to the series' next upcoming occurrence.
 */
export default async function EventDetailPage({
  params,
  searchParams,
}: {
  params: { eventId: string };
  searchParams: { occurrence?: string; q?: string };
}) {
  const user = await getSessionUser();
  if (!user) redirect("/sign-in");

  const isPrivileged = user.role === Role.admin || user.role === Role.moderator;
  const event = await getMemberEventById(user.id, params.eventId, searchParams.occurrence, isPrivileged);
  if (!event) notFound();
  const q = searchParams.q?.trim() || undefined;

  const isHost = user.id === event.hostId;
  const canEdit = isHost || user.role === Role.admin;

  // A cancellation notification links straight here for any viewer
  // (getMemberEventById deliberately doesn't filter cancelledAt like the
  // /calendar listing does) — show a plain "cancelled" state instead of the
  // full detail view for an ordinary member/invitee. The host/admin/
  // moderator specifically still needs the full page afterward, though: its
  // recording and discussion thread both remain manageable post-
  // cancellation (deleteEventRecording/deleteForumThread), and /my-posts is
  // now the only way back here once the event drops off /calendar's own
  // listing — EventDetail itself suppresses the RSVP/Join/Cancel actions
  // that don't make sense for a cancelled event and shows its own banner.
  if (event.cancelled && !canEdit && !isPrivileged) {
    return (
      <main className="mx-auto flex max-w-3xl flex-col gap-6 px-3 py-4 sm:px-8 sm:py-8">
        <BackLink fallbackHref="/calendar" />
        <div>
          <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground">{FEED_TYPE_LABELS.event}</p>
          <h1 className="mb-1 text-2xl font-bold tracking-tight">
            <HighlightText text={event.title} query={q} />
          </h1>
          {event.hostName ? <p className="text-sm text-muted-foreground">Hosted by {event.hostName}</p> : null}
        </div>
        <div className="rounded-lg border bg-muted px-4 py-3 text-sm text-muted-foreground">
          This event has been cancelled by the organizer.
        </div>
      </main>
    );
  }

  // Full invitee roster (Objective 02) — visible to every invited member,
  // not just the organizer, so it's fetched independently of `canEdit`.
  // Only restricted events have one; reaching this point at all means the
  // viewer is the organizer, an invited member, or isPrivileged (admin/
  // moderator, whose bypass getMemberEventById's own visibility gate now
  // grants too) — so no further permission check is needed here.
  const isRestricted = event.visibility === EventVisibility.invited;
  // Attendance checklist (Objective 04) — host/admin only, and only once
  // the event has actually happened, same startsAt < now gate the admin
  // queue's getPastEventsForAttendance() already uses.
  const isPast = new Date(event.startsAt) < new Date();
  // A restricted event has no use for this — RSVP status per invitee is
  // already covered by the roster/ManageInvitees block above, and
  // "registered guests" is structurally always empty (a restricted event
  // can never also be `open`, the only way EventRegistration rows exist).
  // Resend Notifications' history trail (event detail page) — host/admin
  // only (resendEventNotifications' own gate applies to both visibilities).
  // Co-hosts exist only on Nasiha Conference events. Resolved before the
  // fetches below because co-hosts can also confirm attendance.
  const isCoHost = Boolean(event.livekitRoomName) && !isHost && (await isEventCoHost(event.seriesId, user.id));

  const [attendees, hostProfile, roster, publicInvitees, attendanceChecklist, notificationBroadcasts, attendeeMessages, peopleYouMet, isPubliclyShareable] = await Promise.all([
    canEdit && !isRestricted ? getEventAttendees(event.seriesId) : Promise.resolve(null),
    getDirectoryMemberById(event.hostId),
    isRestricted ? getEventRoster(event.seriesId) : Promise.resolve(null),
    // A public/members-only event's invite list (invited members on public
    // events, §4.6) — only its host, co-hosts and admins see it; the event
    // itself is open to everyone, so it isn't the access roster a
    // restricted event's is.
    !isRestricted && (canEdit || isCoHost) ? getEventRoster(event.seriesId) : Promise.resolve(null),
    // Restricted events (invitee list) and every Nasiha Conference event (who joined the meeting, with minutes).
    (canEdit || isCoHost) && (isRestricted || Boolean(event.livekitRoomName)) && isPast
      ? getEventAttendanceChecklist(event.seriesId, new Date(event.startsAt), user)
      : Promise.resolve(null),
    canEdit ? getEventNotificationBroadcasts(event.seriesId) : Promise.resolve(null),
    canEdit
      ? Promise.all([
          getEventAttendeeMessages(event.seriesId),
          getEventAttendeeMessageRecipientCounts(event.seriesId, event.hostId),
        ]).then(([items, counts]) => ({ items, memberCount: counts.members, guestCount: counts.guests }))
      : Promise.resolve(null),
    getPeopleYouMetAtEvent(event, user),
    isEventPubliclyVisible(event.seriesId),
  ]);

  // Co-hosts can be managed for any visibility once published, by the same
  // people who can change them in the live meeting (host, co-host) plus
  // admins — only for Nasiha Conference events, the only kind with co-hosts.
  const canManageCoHosts = Boolean(event.livekitRoomName) && !event.cancelled && (canEdit || isCoHost);
  const coHosts = canManageCoHosts ? await getEventCoHosts(event.seriesId) : null;

  const isInvited = roster?.some((member) => member.userId === user.id) ?? false;
  const isPrivilegedOverride = isPrivileged && isRestricted && !isHost && !isInvited;

  // Inert for an Events-forum thread specifically (isKnowledgeItemThreadVisible
  // short-circuits true when there's no linked KnowledgeItem), but passed
  // for consistency with every other getForumThreadDetail call site.
  const thread = event.forumThreadId
    ? await getForumThreadDetail(EVENTS_FORUM_SLUG, event.forumThreadId, user.id, isPrivileged)
    : null;
  // An invite-only event's tags are narrowed to its host + invitees, same as
  // createForumPost's server-side narrowing (see getThreadMentionAllowedIds).
  const mentionAllowedIds = thread?.mentionAllowedIds ?? null;
  const allMentionableMembers = thread ? await getMentionableMembers() : [];
  const mentionableMembers = mentionAllowedIds
    ? allMentionableMembers.filter((member) => mentionAllowedIds.includes(member.id))
    : allMentionableMembers;

  return (
    <main className="mx-auto flex max-w-3xl flex-col gap-6 px-3 py-4 sm:px-8 sm:py-8">
      <BackLink fallbackHref="/calendar" />
      <SavedBanner />

      {isPrivilegedOverride && (
        <RestrictedAccessNotice role={user.role} ownerName={event.hostName ?? "the host"} />
      )}

      <EventDetail
        // Forces a full remount when navigating between occurrences of the
        // same recurring series (event.id is the per-occurrence synthetic
        // id) — the route path itself doesn't change, only ?occurrence=, so
        // Next's router reuses the existing component instance rather than
        // remounting it, and EventDetail's internal useState(initialEvent)
        // would otherwise keep showing whichever occurrence first mounted.
        key={event.id}
        event={event}
        canEdit={canEdit}
        isHost={isHost}
        isCoHost={isCoHost}
        attendees={attendees}
        hostProfile={hostProfile}
        roster={roster}
        publicInvitees={publicInvitees}
        coHosts={coHosts}
        isPubliclyShareable={isPubliclyShareable}
        attendanceChecklist={attendanceChecklist}
        notificationBroadcasts={notificationBroadcasts}
        attendeeMessages={attendeeMessages}
        highlightQuery={q}
      />

      {peopleYouMet && (
        <PeopleYouMet
          members={peopleYouMet.members}
          guests={peopleYouMet.guests}
          eventId={event.seriesId}
          occurrence={new Date(event.startsAt).toISOString()}
          viewerEmail={user.email}
        />
      )}

      {!event.forumThreadId && (
        <div className="border-t pt-8">
          <EventDiscussionLink eventId={event.seriesId} initialThreadId={event.forumThreadId} />
        </div>
      )}

      {thread && (
        <div className="border-t pt-8">
          <div className="mb-4 flex items-center justify-between">
            <h2 className="text-lg font-semibold">Discussion</h2>
            {(canEdit || isPrivileged) && <DeleteEventDiscussionButton threadId={thread.id} />}
          </div>
          <ForumThreadView
            threadId={thread.id}
            // Drop the auto-authored opening post (always posts[0] — created
            // atomically with the thread in createEvent) linking back to this
            // event: redundant here since we're already on the event page.
            // The standalone /forums/[category]/[threadId] view keeps it.
            posts={thread.posts.slice(1)}
            requireDeidentification={false}
            mentionableMembers={mentionableMembers}
            allowedMemberIds={mentionAllowedIds ?? undefined}
            currentUserId={user.id}
            isPrivileged={user.role === Role.admin || user.role === Role.moderator}
            highlightQuery={q}
          />
        </div>
      )}
    </main>
  );
}
