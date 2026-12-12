import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";
import { getSessionUser } from "@/lib/auth";
import { getEventForEdit, getEventCategories } from "@/lib/events-server";
import { getAllCommunities } from "@/lib/profile-server";
import { canTargetAllCommunities } from "@/lib/events";
import { SubmitEventForm } from "@/components/calendar/submit-event-form";
import { SavedBanner } from "@/components/saved-banner";
import { Role } from "@/lib/generated/prisma/enums";

export const metadata: Metadata = {
  title: "Edit Event",
};

// /calendar/[eventId]/edit (§4.6) — host or admin only. Same "requester
// already knows this id, so a plain 404 for 'not found or not yours' is
// sufficient" rationale as /blog/[slug]/edit.
export default async function EditEventPage({ params }: { params: { eventId: string } }) {
  const user = await getSessionUser();
  if (!user) redirect("/sign-in");

  const event = await getEventForEdit(params.eventId);
  if (!event) notFound();

  const isAdmin = user.role === Role.admin;
  const isHost = event.hostId === user.id;
  if (!isAdmin && !isHost) notFound();

  const canTargetAll = canTargetAllCommunities(user.role);
  const [communities, categories] = await Promise.all([getAllCommunities(), getEventCategories()]);

  return (
    <main className="mx-auto flex max-w-2xl flex-col gap-8 px-3 py-4 sm:px-8 sm:py-8">
      {/* Only ever set by a brand-new draft's "Save Draft" redirecting here
          for the first time — see submit-event-form.tsx's onSubmit. */}
      <SavedBanner message="Draft saved." />
      <div>
        <h1 className="text-3xl font-bold tracking-tight">Edit Event</h1>
        <p className="text-muted-foreground">
          {event.isDraft
            ? "This event is a draft — only you can see it. Publish it when you're ready."
            : "Update your event below."}
        </p>
      </div>

      <SubmitEventForm
        canTargetAllCommunities={canTargetAll}
        communities={communities}
        categories={categories}
        existingEvent={{
          id: event.id,
          title: event.title,
          subtitle: event.subtitle,
          description: event.description,
          type: event.type,
          startsAt: event.startsAt,
          endsAt: event.endsAt,
          timezone: event.timezone,
          open: event.open,
          guestLinkEnabled: event.guestLinkEnabled,
          externalGuests: event.externalGuests,
          meetingUrl: event.meetingUrl,
          meetLinkSource: event.meetLinkSource,
          heroImageUrl: event.heroImageUrl,
          deidentificationConfirmed: event.deidentificationConfirmed,
          visibility: event.visibility,
          communityIds: event.communityIds,
          // Non-staff can't keep an untagged (legacy) event "All" — they
          // pick specific communities on save, same as before this option.
          allCommunities: canTargetAll && !event.isDraft && event.communityIds.length === 0,
          categoryIds: event.categoryIds,
          meetingOrganizerMessage: event.meetingOrganizerMessage,
          meetingOrganizerMessageImageUrl: event.meetingOrganizerMessageImageUrl,
          recurrence: event.recurrence,
          isDraft: event.isDraft,
          invitedUserIds: event.invitedUserIds,
          coHostUserIds: event.coHostUserIds,
        }}
      />
    </main>
  );
}
