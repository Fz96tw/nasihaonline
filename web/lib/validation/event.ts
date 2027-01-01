import { z } from "zod";
import { EventType, EventVisibility, RecurrenceFrequency } from "@/lib/generated/prisma/enums";
import { MAX_INVITES_PER_REQUEST } from "@/lib/event-guest-invite-limits";
import { splitGuestAddresses } from "@/lib/guest-address";

// Shared by createEventSchema and updateEventSchema below — startsAt/endsAt
// are ISO strings (converted from the browser's datetime-local input
// client-side, same as createMeetingRequestSchema) — parsed into Dates in
// lib/events-server.ts, not here.
const eventFieldsSchema = z.object({
  title: z.string().trim().min(1, "Title is required").max(200),
  // Optional display line under the title (Event.subtitle).
  subtitle: z.string().trim().max(150, "Keep the subtitle under 150 characters").nullable(),
  description: z.string().trim().max(2000).nullable(),
  type: z.nativeEnum(EventType, { message: "Select an event type" }),
  startsAt: z.string().trim().min(1, "Start date and time are required"),
  endsAt: z.string().trim().min(1).nullable(),
  open: z.boolean(),
  // Private guest-invite link (Event.guestLinkToken) — only honoured for a public, non-restricted event.
  guestLinkEnabled: z.boolean(),
  meetingUrl: z
    .string()
    .trim()
    .max(500)
    .refine((value) => /^https?:\/\//i.test(value), "Enter a valid URL (starting with http:// or https://)")
    .nullable(),
  deidentificationConfirmed: z.boolean(),
  // The submitting browser's IANA zone (e.g. "America/New_York"), captured
  // via Intl.DateTimeFormat().resolvedOptions().timeZone alongside
  // startsAt/endsAt — see Event.timezone's schema comment. Nullable rather
  // than required so a request that somehow omits it (an old client, a
  // direct API call) still creates/edits the event rather than failing
  // outright; formatEventDateTime falls back to a fixed default zone when
  // it's null.
  timezone: z.string().trim().min(1).nullable(),
  // Community-based-categorization initiative, objective 5 — multi-select
  // (unlike invitedUserIds/coHostUserIds, this is editable in both create
  // and edit mode, so it lives in the shared fields rather than
  // createEventSchema-only). categoryIds is optional, scoped in the UI to
  // whichever communities are selected. No `.min(1)` here — required only
  // when actually publishing (see requireCommunityIds below), so a draft
  // can be saved with none selected yet.
  communityIds: z.array(z.string()),
  // Admin/moderator-only (enforced in the event API routes, not here):
  // "All communities" saves the event with zero EventCommunity rows — the
  // existing grandfathered "visible to everyone" state — so it also reaches
  // communities added later. communityIds is ignored/cleared when true.
  allCommunities: z.boolean(),
  categoryIds: z.array(z.string()),
});

// Required, multi-select top-level classification — split out of the base
// schema (Save as Draft initiative) so a draft can be saved with none
// selected; every strict (publish) schema still requires it.
function requireCommunityIds(data: { communityIds: string[]; allCommunities: boolean }, ctx: z.RefinementCtx) {
  if (!data.allCommunities && data.communityIds.length === 0) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["communityIds"], message: "Select at least one community, or All communities" });
  }
}

// Case Discussion's de-identification checkbox (§11's hard requirement, not
// optional) — enforced identically create and edit, so a host can't clear
// it by editing an existing Case Discussion event either.
function requireDeidentificationForCaseDiscussion(
  data: { type: EventType; deidentificationConfirmed: boolean },
  ctx: z.RefinementCtx,
) {
  if (data.type === EventType.case_discussion && !data.deidentificationConfirmed) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["deidentificationConfirmed"],
      message: "You must confirm no identifiable patient information will be shared.",
    });
  }
}

// Audience-Restricted Group Events, Objective 01. `invitedUserIds`/
// `meetLinkSource` only matter when visibility is `invited` — a community
// event ignores both (same manual-only meetingUrl behavior as before this
// objective), enforced by requireRestrictedEventInvariants below rather
// than by conditionally omitting the fields from the schema.
function requireRestrictedEventInvariants(
  data: {
    visibility: EventVisibility;
    invitedUserIds: string[];
    externalGuests: string;
    meetLinkSource: "manual" | "livekit";
    meetingUrl: string | null;
    open: boolean;
  },
  ctx: z.RefinementCtx,
) {
  if (data.visibility !== EventVisibility.invited) return;
  const externalGuestCount = splitGuestAddresses(data.externalGuests).length;

  // "Open to the public" gates the anonymous /events registration flow —
  // nonsensical for an event that's simultaneously restricted to a named
  // invite list, and a real bypass risk if combined: the public register
  // route only ever checked `open`, not `visibility` (fixed separately in
  // registerForEvent, but this is where a host would actually set it).
  if (data.open) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["open"],
      message: "Restricted events can't be open to the public.",
    });
  }
  // A restricted event can be just the host and outside guests — the
  // "meet privately with a non-member" case — so either list satisfies this.
  if (data.invitedUserIds.length === 0 && externalGuestCount === 0) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["invitedUserIds"],
      message: "Invite at least one member or external guest.",
    });
  }
  if (data.meetLinkSource === "manual" && !data.meetingUrl) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["meetingUrl"],
      message: "Enter a meeting link, or switch to auto-generate.",
    });
  }
}

// The create form's "External guests" box — offered for every audience
// (public, members-only and restricted); capped at one invite batch, with
// more added from the event page afterwards.
function requireExternalGuestLimit(data: { externalGuests: string }, ctx: z.RefinementCtx) {
  if (splitGuestAddresses(data.externalGuests).length > MAX_INVITES_PER_REQUEST) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["externalGuests"],
      message: `You can invite up to ${MAX_INVITES_PER_REQUEST} external guests here — add more from the event page afterwards.`,
    });
  }
}

// Repeat schedule (§4.6 "Recurring events") — null means "does not repeat".
// Shared by createEventSchema and updateEventSchema: editing an
// already-recurring series' rule (or adding/removing recurrence entirely)
// is the supported "whole series" edit, unlike the create-only
// invitedUserIds/meetLinkSource fields.
const recurrenceInputSchema = z
  .object({
    frequency: z.nativeEnum(RecurrenceFrequency),
    interval: z.coerce.number().int().min(1).max(52),
    byWeekday: z.array(z.number().int().min(0).max(6)).max(7),
    // ISO string like startsAt/endsAt — parsed to a Date in events-server.ts.
    until: z.string().trim().min(1).nullable(),
  })
  .nullable();

function requireRecurrenceInvariants(
  data: { startsAt: string; recurrence: z.infer<typeof recurrenceInputSchema> },
  ctx: z.RefinementCtx,
) {
  if (!data.recurrence) return;
  if (data.recurrence.frequency === RecurrenceFrequency.weekly && data.recurrence.byWeekday.length === 0) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["recurrence", "byWeekday"],
      message: "Select at least one day of the week.",
    });
  }
  if (data.recurrence.until) {
    const until = new Date(data.recurrence.until);
    const startsAt = new Date(data.startsAt);
    if (Number.isNaN(until.getTime())) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["recurrence", "until"], message: "Enter a valid end date." });
    } else if (until <= startsAt) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["recurrence", "until"],
        message: '"Repeat until" must be after the start date.',
      });
    }
  }
}

/**
 * POST /api/events body shape — "Submit Event" (§4.6). Shared between the
 * client form (zodResolver) and the API route's server-side parse.
 */
export const createEventSchema = eventFieldsSchema
  .extend({
    visibility: z.nativeEnum(EventVisibility),
    invitedUserIds: z.array(z.string()),
    // Restricted and public events: free text of email addresses (optionally
    // `Name <email>`), split by splitGuestAddresses. Invited by email once
    // the event is published (inviteGuestsByEmail) — never stored on a draft.
    externalGuests: z.string().max(10_000),
    // Recording Access initiative — who besides the host can start/stop
    // LiveKit recording and manage further co-hosts. Unlike invitedUserIds,
    // valid for any visibility and always optional — no invariant enforces
    // a minimum here.
    coHostUserIds: z.array(z.string()),
    meetLinkSource: z.enum(["manual", "livekit"]),
    recurrence: recurrenceInputSchema,
  })
  .superRefine(requireDeidentificationForCaseDiscussion)
  .superRefine(requireRestrictedEventInvariants)
  .superRefine(requireExternalGuestLimit)
  .superRefine(requireRecurrenceInvariants)
  .superRefine(requireCommunityIds);

export type CreateEventValues = z.infer<typeof createEventSchema>;

/**
 * PATCH /api/events/:id body shape — editing an event (§4.6), host or admin
 * only (enforced in updateEvent). The linked discussion thread (if any) is
 * untouched by an edit — starting one at all is the on-demand "Start a
 * Discussion" button on the event detail page, not a create/edit form field.
 */
export const updateEventSchema = eventFieldsSchema
  .extend({ meetLinkSource: z.enum(["manual", "livekit"]), recurrence: recurrenceInputSchema })
  .superRefine(requireDeidentificationForCaseDiscussion)
  .superRefine(requireRecurrenceInvariants)
  .superRefine(requireCommunityIds);

export type UpdateEventValues = z.infer<typeof updateEventSchema>;

/**
 * "Save Draft" (Save as Draft initiative) — only the fields
 * eventFieldsSchema already requires (`title`/`type`/`startsAt`) are
 * enforced; none of requireDeidentificationForCaseDiscussion,
 * requireRestrictedEventInvariants, or requireCommunityIds apply, so a
 * draft can be saved at any stage of being filled out. The
 * recurrence-consistency check stays — an internally-contradictory
 * recurrence rule is a data-integrity bug, not a completeness gate. Same
 * field set/types as createEventSchema (so it infers the same
 * CreateEventValues shape and can share one RHF form type) — just without
 * the extra superRefine passes. Publishing a draft reuses createEventSchema
 * as-is (see publishEventDraft in lib/events-server.ts) — a draft's publish
 * has exactly the same required-field shape as a brand-new create.
 */
export const draftEventSchema = eventFieldsSchema
  .extend({
    visibility: z.nativeEnum(EventVisibility),
    invitedUserIds: z.array(z.string()),
    externalGuests: z.string().max(10_000),
    coHostUserIds: z.array(z.string()),
    meetLinkSource: z.enum(["manual", "livekit"]),
    recurrence: recurrenceInputSchema,
  })
  .superRefine(requireRecurrenceInvariants);

export type DraftEventValues = z.infer<typeof draftEventSchema>;

/** POST /api/events/:id/cancel body (optional). */
export const cancelEventBodySchema = z.object({
  deleteRecordings: z.boolean().optional(),
});

/** POST /api/events/:id/open-to-members body (optional): `open: true` asks for Public and is refused — a restricted event only opens to members. */
export const openToMembersBodySchema = z.object({
  open: z.boolean().optional(),
});

/** POST /api/events/:id/guest-link body (optional): `regenerate` replaces the current link. */
export const guestLinkBodySchema = z.object({
  regenerate: z.boolean().optional(),
});
