import "server-only";
import { z } from "zod";
import { truncateText } from "@/lib/curated-article-parse";
import { ContributionError, getContributionSummary, logSelfReportedContribution } from "@/lib/contributions-server";
import { db } from "@/lib/db";
import { EVENT_SUBMISSION_TIERS, EVENT_TYPE_LABELS, canTargetAllCommunities } from "@/lib/events";
import { EventError, createEvent, getMemberEventById, rsvpGoingToEvent, rsvpToEvent } from "@/lib/events-server";
import { DEFAULT_EVENT_TIME_ZONE, formatEventDateTime } from "@/lib/format-date";
import {
  EventType,
  EventVisibility,
  KnowledgeContentType,
  KnowledgeVisibility,
  LedgerTransactionType,
  RecurrenceFrequency,
} from "@/lib/generated/prisma/enums";
import type { UserModel } from "@/lib/generated/prisma/models/User";
import { KnowledgeItemError, createKnowledgeItem } from "@/lib/library-server";
import { MeetingRequestError, createMeetingRequest } from "@/lib/meeting-requests-server";
import { McpToolError, notFound } from "@/lib/mcp/runner";
import { isPrivileged } from "@/lib/mcp/tools/common";
import { assertCanUseInbox, resolveRecipient } from "@/lib/mcp/tools/recipient";
import { confirmationInput, defineWriteTool, type WritePreview } from "@/lib/mcp/write-tool";
import { draftEventSchema } from "@/lib/validation/event";

// Confirmed write tools for meetings, Library and event drafts, RSVPs and
// contribution logging (objective 6). Each commit calls the exact lib/*-server.ts function
// the web route calls. None of them can confirm, approve or post Knowledge
// Hours: a meeting's hours move only when the *recipient* accepts in the web
// app, and a logged contribution stays pending until the counterpart or an
// admin confirms it there (docs/mcp-design.md §4.6).

const EXPERT_CONSULTATION_ACTIVITY_KEY = "expert_consultation";

function rethrow(error: unknown): never {
  if (error instanceof MeetingRequestError || error instanceof EventError || error instanceof KnowledgeItemError || error instanceof ContributionError) {
    throw new McpToolError(error.message, error.status === 403 || error.status === 404 ? "denied" : "invalid");
  }
  throw error;
}

export const requestMeetingTool = defineWriteTool({
  name: "meeting_request_create",
  permission: "member",
  title: "Request a 1:1 meeting with a NASIHA member",
  description:
    "Sends one member a consultation request with a topic and 1–5 proposed times. The preview shows the Knowledge Hours it will cost you if they accept; nothing is charged until they accept on NASIHA.",
  inputSchema: z.object({
    recipient: z.string().trim().min(1).max(120).describe("The member's name, or their id from directory_search_members."),
    topic: z.string().trim().min(1).max(200),
    proposedTimes: z.array(z.string().trim().min(1).max(40)).min(1).max(5).describe("ISO 8601 date-times with time zone, e.g. 2026-12-03T15:00:00-05:00."),
    message: z.string().trim().max(1000).optional(),
    ...confirmationInput,
  }),
  async prepare(args, ctx) {
    assertCanUseInbox(ctx.member.user);
    for (const time of args.proposedTimes) {
      const date = new Date(time);
      if (Number.isNaN(date.getTime())) throw new McpToolError(`"${time}" isn't a valid date/time.`);
      if (date.getTime() < Date.now()) throw new McpToolError(`${time} is in the past.`);
    }
    const recipient = await resolveRecipient(ctx.member.user.id, args.recipient);
    const [rule, summary] = await Promise.all([
      db.contributionRule.findUnique({ where: { activityKey: EXPERT_CONSULTATION_ACTIVITY_KEY } }),
      getContributionSummary(ctx.member.user.id),
    ]);
    const cost = rule && rule.active && rule.type === LedgerTransactionType.spent ? Math.abs(rule.hours.toNumber()) : null;
    return {
      preview:
        `Request a meeting with ${recipient.name}${recipient.titleSpecialty ? ` (${recipient.titleSpecialty})` : ""} about "${args.topic}", ` +
        `proposing ${args.proposedTimes.join(", ")}.` +
        (cost !== null
          ? ` If ${recipient.name} accepts, ${cost} Knowledge Hours will be spent from your balance (currently ${summary.balance}).`
          : " The Knowledge Hours cost isn't configured right now.") +
        ` ${recipient.name} will get a notification and an email.`,
      details: {
        recipientId: recipient.id,
        recipientName: recipient.name,
        hoursCostIfAccepted: cost,
        yourBalance: summary.balance,
        proposedTimes: args.proposedTimes,
      },
      coldOutreach: recipient.coldOutreach,
      target: { type: "User", id: recipient.id },
    };
  },
  async commit(args, ctx, prepared) {
    try {
      const created = await createMeetingRequest(ctx.member.user.id, {
        recipientId: prepared.details.recipientId as string,
        topic: args.topic,
        proposedTimes: args.proposedTimes,
        message: args.message ?? null,
      });
      return {
        result: { meetingRequestId: created.id, status: created.status, url: `${ctx.siteUrl}/inbox?item=${created.id}` },
        text: `Meeting request sent to ${prepared.details.recipientName}. No hours move unless they accept.`,
        target: { type: "MeetingRequest", id: created.id },
      };
    } catch (error) {
      rethrow(error);
    }
  },
});

function plainTextToHtml(text: string): string {
  const escape = (value: string) => value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  return text
    .split(/\n{2,}/)
    .map((paragraph) => paragraph.trim())
    .filter(Boolean)
    .map((paragraph) => `<p>${escape(paragraph).replace(/\n/g, "<br>")}</p>`)
    .join("");
}

const draftContentTypes = [
  KnowledgeContentType.article,
  KnowledgeContentType.case_study,
  KnowledgeContentType.guideline,
  KnowledgeContentType.blog_post,
  KnowledgeContentType.recorded_lecture,
] as [string, ...string[]];

export const libraryDraftTool = defineWriteTool({
  name: "library_create_draft",
  permission: "member",
  title: "Save a NASIHA Knowledge Library draft",
  description:
    "Saves a Knowledge Library submission as a private draft in your account. It is NOT submitted for Steward review — you finish it (attachments, licence, de-identification) and submit it yourself on NASIHA.",
  inputSchema: z.object({
    title: z.string().trim().min(1).max(200),
    contentType: z.enum(draftContentTypes),
    body: z.string().trim().max(50_000).optional().describe("Plain text; blank lines separate paragraphs. No identifiable patient or client details."),
    externalUrl: z.string().trim().url().max(500).optional(),
    youtubeUrl: z.string().trim().url().max(500).optional(),
    communityIds: z.array(z.string().max(64)).max(6).optional(),
    ...confirmationInput,
  }),
  async prepare(args) {
    if (args.communityIds?.length) {
      const found = await db.community.count({ where: { id: { in: args.communityIds } } });
      if (found !== args.communityIds.length) throw new McpToolError("One of those communities doesn't exist.");
    }
    return {
      preview: `Save a ${args.contentType.replace(/_/g, " ")} draft titled "${args.title}" to your Library drafts${
        args.body ? ` (${args.body.length} characters)` : ""
      }. It stays private and is not submitted for review.`,
      details: { title: args.title, contentType: args.contentType },
    };
  },
  async commit(args, ctx) {
    try {
      const item = await createKnowledgeItem(
        ctx.member.user.id,
        {
          title: args.title,
          body: args.body ? plainTextToHtml(args.body) : null,
          contentType: args.contentType as KnowledgeContentType,
          level: null,
          communityIds: args.communityIds ?? [],
          categoryIds: [],
          tagIds: [],
          youtubeUrl: args.youtubeUrl ?? null,
          externalUrl: args.externalUrl ?? null,
          deidentificationConfirmed: false,
          showTitleOverlay: false,
          licenseConsented: false,
          visibility: KnowledgeVisibility.public,
          invitedUserIds: [],
          file: null,
          heroImage: null,
        },
        "draft",
      );
      return {
        result: { itemId: item.id, status: "draft", editUrl: `${ctx.siteUrl}/library/${item.id}/edit`, draftsUrl: `${ctx.siteUrl}/library/mine` },
        text: `Saved as a draft. Finish and submit it at ${ctx.siteUrl}/library/${item.id}/edit`,
        target: { type: "KnowledgeItem", id: item.id },
      };
    } catch (error) {
      rethrow(error);
    }
  },
});

export const rsvpTool = defineWriteTool({
  name: "events_rsvp",
  permission: "member",
  title: "RSVP to a NASIHA event (or cancel)",
  description: "Sets your RSVP for an event you can see: going=true to RSVP, going=false to cancel an existing RSVP.",
  inputSchema: z.object({
    eventId: z.string().min(1).max(120).describe("`seriesId` from events_list."),
    going: z.boolean(),
    ...confirmationInput,
  }),
  annotations: { idempotentHint: true },
  async prepare(args, ctx) {
    const { user } = ctx.member;
    const seriesId = args.eventId.split("::")[0];
    const event = await getMemberEventById(user.id, seriesId, undefined, isPrivileged(user));
    if (!event) throw notFound();
    if (event.cancelled) throw new McpToolError("That event was cancelled.");
    if (event.hostId === user.id) throw new McpToolError("You're the host, so there's nothing to RSVP to.");
    if (!args.going && !event.rsvped) throw new McpToolError("You haven't RSVP'd to that event.");
    return {
      preview: args.going
        ? event.rsvped
          ? `You're already going to "${event.title}" (${event.startsAt}). Confirming changes nothing.`
          : `RSVP "going" to "${event.title}" on ${event.startsAt}${event.hostName ? `, hosted by ${event.hostName}` : ""}.`
        : `Cancel your RSVP to "${event.title}" on ${event.startsAt}.`,
      details: { eventId: seriesId, title: event.title, startsAt: event.startsAt, currentlyGoing: event.rsvped },
      target: { type: "Event", id: seriesId },
    };
  },
  async commit(args, ctx, prepared) {
    const seriesId = prepared.details.eventId as string;
    try {
      // rsvpGoingToEvent is idempotent; the web's toggle is only used to cancel
      // an RSVP prepare() just confirmed is currently `going`.
      const result = args.going ? await rsvpGoingToEvent(ctx.member.user, seriesId) : await rsvpToEvent(ctx.member.user, seriesId);
      return {
        result: { eventId: seriesId, going: result.rsvped, attendeeCount: result.attendeeCount, url: `${ctx.siteUrl}/calendar/${seriesId}` },
        text: result.rsvped ? `You're going to "${prepared.details.title}".` : `Your RSVP to "${prepared.details.title}" is cancelled.`,
        target: { type: "Event", id: seriesId },
      };
    } catch (error) {
      rethrow(error);
    }
  },
});

const WEEKDAY_NAMES = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

function isValidTimeZone(zone: string): boolean {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: zone });
    return true;
  } catch {
    return false;
  }
}

/** 0 = Sunday … 6 = Saturday, as the start falls in the event's own zone (the web form's default "repeat on" day). */
function weekdayIn(date: Date, timeZone: string): number {
  const short = new Intl.DateTimeFormat("en-US", { timeZone, weekday: "short" }).format(date);
  return ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].indexOf(short);
}

type DraftRecurrence = { frequency: RecurrenceFrequency; interval: number; byWeekday: number[]; until: string | null };

function describeRecurrence(recurrence: DraftRecurrence, timeZone: string | null): string {
  const unit = { daily: "day", weekly: "week", monthly: "month" }[recurrence.frequency];
  let text = recurrence.interval === 1 ? `every ${unit}` : `every ${recurrence.interval} ${unit}s`;
  if (recurrence.frequency === RecurrenceFrequency.weekly && recurrence.byWeekday.length) {
    text += ` on ${[...recurrence.byWeekday].sort().map((day) => WEEKDAY_NAMES[day]).join(", ")}`;
  }
  if (recurrence.until) text += ` until ${formatEventDateTime(new Date(recurrence.until), timeZone)}`;
  return text;
}

const eventDraftInput = z.object({
  title: z.string().trim().min(1).max(200),
  type: z
    .enum(Object.values(EventType) as [EventType, ...EventType[]])
    .describe(`One of: ${Object.entries(EVENT_TYPE_LABELS).map(([key, label]) => `${key} (${label})`).join(", ")}.`),
  startsAt: z.string().trim().min(1).max(40).describe("ISO 8601 date-time with offset, e.g. 2026-12-03T15:00:00-05:00. Must be in the future."),
  endsAt: z.string().trim().min(1).max(40).optional().describe("ISO 8601 date-time with offset, after startsAt."),
  timezone: z
    .string()
    .trim()
    .min(1)
    .max(64)
    .optional()
    .describe("The member's IANA time zone, e.g. America/New_York — used to show the time on NASIHA."),
  subtitle: z.string().trim().max(150).optional(),
  description: z.string().trim().max(2000).optional().describe("Plain text. No identifiable patient or client details."),
  communities: z
    .array(z.string().trim().min(1).max(120))
    .max(10)
    .optional()
    .describe('Community names (nasiha_whoami lists the member\'s). ["all"] tags every community, for admins and moderators only. Needed before publishing, optional for a draft.'),
  openToPublic: z.boolean().optional().describe("List it on the public /events page so non-members can register. Default false (members only)."),
  meetingUrl: z
    .string()
    .trim()
    .url()
    .max(500)
    .optional()
    .describe("An external meeting link (Zoom, Teams…). Leave empty to use NASIHA's built-in conference room."),
  recurrence: z
    .object({
      frequency: z.enum(Object.values(RecurrenceFrequency) as [RecurrenceFrequency, ...RecurrenceFrequency[]]),
      interval: z.number().int().min(1).max(52).optional().describe("Repeat every N days/weeks/months. Default 1."),
      byWeekday: z
        .array(z.number().int().min(0).max(6))
        .max(7)
        .optional()
        .describe("Weekly only: 0 = Sunday … 6 = Saturday. Default: the start date's weekday."),
      until: z.string().trim().min(1).max(40).optional().describe("ISO 8601 date-time the series ends."),
    })
    .optional()
    .describe("Omit for a one-off event."),
  ...confirmationInput,
});

type EventDraftArgs = Omit<z.infer<typeof eventDraftInput>, "confirmationToken" | "idempotencyKey">;

/**
 * Validates exactly like the web's "Save Draft" button (draftEventSchema, as
 * POST /api/events with action=draft does) and builds createEvent's input.
 * Writes nothing; runs on the preview call and again at commit.
 */
async function resolveEventDraft(
  args: EventDraftArgs,
  user: UserModel,
): Promise<{ prepared: WritePreview; values: z.infer<typeof draftEventSchema> }> {
  if (!user.tier || !EVENT_SUBMISSION_TIERS.includes(user.tier)) {
    throw new McpToolError("Creating events is available to Active, Associate and Student members.", "denied");
  }

  const startsAt = new Date(args.startsAt);
  if (Number.isNaN(startsAt.getTime())) throw new McpToolError(`"${args.startsAt}" isn't a valid date/time.`);
  if (startsAt.getTime() < Date.now()) throw new McpToolError(`${args.startsAt} is in the past.`);
  if (args.endsAt) {
    const endsAt = new Date(args.endsAt);
    if (Number.isNaN(endsAt.getTime())) throw new McpToolError(`"${args.endsAt}" isn't a valid date/time.`);
    if (endsAt <= startsAt) throw new McpToolError("The end time must be after the start time.");
  }
  if (args.timezone && !isValidTimeZone(args.timezone)) {
    throw new McpToolError(`"${args.timezone}" isn't a recognised time zone. Use an IANA name like America/New_York.`);
  }
  const timeZone = args.timezone ?? null;

  const requested = args.communities ?? [];
  const allCommunities = requested.some((name) => name.toLowerCase() === "all");
  if (allCommunities && !canTargetAllCommunities(user.role)) {
    throw new McpToolError("Only admins and moderators can tag an event for all communities.", "denied");
  }
  const communities: { id: string; name: string }[] = [];
  if (!allCommunities && requested.length) {
    const known = await db.community.findMany({ select: { id: true, name: true, slug: true }, orderBy: { name: "asc" } });
    for (const wanted of requested) {
      const key = wanted.toLowerCase();
      const match = known.find((community) => community.id === wanted || community.slug === key || community.name.toLowerCase() === key);
      if (!match) {
        throw new McpToolError(`There's no community called "${wanted}". Communities: ${known.map((community) => community.name).join(", ")}.`);
      }
      if (!communities.some((community) => community.id === match.id)) communities.push({ id: match.id, name: match.name });
    }
  }

  const recurrence: DraftRecurrence | null = args.recurrence
    ? {
        frequency: args.recurrence.frequency,
        interval: args.recurrence.interval ?? 1,
        byWeekday:
          args.recurrence.frequency !== RecurrenceFrequency.weekly
            ? []
            : args.recurrence.byWeekday?.length
              ? args.recurrence.byWeekday
              : [weekdayIn(startsAt, timeZone ?? DEFAULT_EVENT_TIME_ZONE)],
        until: args.recurrence.until ?? null,
      }
    : null;

  const parsed = draftEventSchema.safeParse({
    title: args.title,
    subtitle: args.subtitle || null,
    description: args.description || null,
    type: args.type,
    startsAt: args.startsAt,
    endsAt: args.endsAt || null,
    open: args.openToPublic ?? false,
    guestLinkEnabled: false,
    meetingUrl: args.meetingUrl || null,
    deidentificationConfirmed: false,
    timezone: timeZone,
    visibility: EventVisibility.community,
    invitedUserIds: [],
    externalGuests: "",
    coHostUserIds: [],
    communityIds: communities.map((community) => community.id),
    allCommunities,
    categoryIds: [],
    meetLinkSource: args.meetingUrl ? "manual" : "livekit",
    recurrence,
  });
  if (!parsed.success) throw new McpToolError(parsed.error.issues.map((issue) => issue.message).join(" "));

  const when = formatEventDateTime(startsAt, timeZone);
  const audience = allCommunities
    ? "all communities"
    : communities.length
      ? communities.map((community) => community.name).join(", ")
      : "no community yet (one is needed before publishing)";
  return {
    prepared: {
      preview:
        `Save a draft ${EVENT_TYPE_LABELS[args.type]} "${args.title}" on ${when}` +
        `${recurrence ? `, repeating ${describeRecurrence(recurrence, timeZone)}` : ""}, hosted by you, for ${audience}` +
        `${args.openToPublic ? ", open to the public" : ""}, ` +
        `${args.meetingUrl ? `meeting at ${args.meetingUrl}` : "in NASIHA's built-in conference room"}. ` +
        "It stays private: nobody is notified and it isn't on the calendar until you publish it on NASIHA." +
        (args.type === EventType.case_discussion
          ? " Publishing a Case Discussion will ask you to confirm no identifiable patient information will be shared."
          : ""),
      details: {
        title: args.title,
        type: args.type,
        startsAt: startsAt.toISOString(),
        when,
        communities: allCommunities ? "all" : communities.map((community) => community.name),
        openToPublic: args.openToPublic ?? false,
        recurring: Boolean(recurrence),
      },
    },
    values: parsed.data,
  };
}

export const createEventDraftTool = defineWriteTool({
  name: "events_create_draft",
  permission: "member",
  title: "Save a new NASIHA event as a draft",
  description:
    "Saves a new calendar event, hosted by you, as a private DRAFT. Nobody is notified or emailed and it isn't on the calendar until you review and publish it on NASIHA, where you can also add a banner, categories, co-hosts or make it invite-only. Available to Active, Associate and Student members.",
  inputSchema: eventDraftInput,
  async prepare(args, ctx) {
    return (await resolveEventDraft(args, ctx.member.user)).prepared;
  },
  async commit(args, ctx, prepared) {
    // Re-resolved rather than carried in `details`, which is shown to the assistant.
    const { values } = await resolveEventDraft(args, ctx.member.user);
    try {
      const event = await createEvent(
        ctx.member.user.id,
        { ...values, heroImage: null, meetingOrganizerMessage: null, meetingOrganizerMessageImage: null },
        "draft",
      );
      return {
        result: {
          eventId: event.id,
          status: "draft",
          editUrl: `${ctx.siteUrl}/calendar/${event.id}/edit`,
          url: `${ctx.siteUrl}/calendar/${event.id}`,
        },
        text: `Saved "${prepared.details.title}" as a draft. Review and publish it at ${ctx.siteUrl}/calendar/${event.id}/edit`,
        target: { type: "Event", id: event.id },
      };
    } catch (error) {
      rethrow(error);
    }
  },
});

export const logContributionTool = defineWriteTool({
  name: "hours_log_contribution",
  permission: "member",
  title: "Log a Knowledge Hours contribution (stays pending)",
  description:
    "Records a contribution you made (e.g. a knowledge discussion) as a PENDING Knowledge Hours entry. It never changes your balance by itself: the member you name, or an admin, confirms it on NASIHA. Call without activityKey to see the activities you can log.",
  inputSchema: z.object({
    activityKey: z.string().trim().max(100).optional().describe("Activity from the list this tool returns when called without one."),
    counterpart: z.string().trim().max(120).optional().describe("The member who can confirm it (name or id), if any."),
    note: z.string().trim().max(1000).optional(),
    ...confirmationInput,
  }),
  async prepare(args, ctx) {
    const rules = await db.contributionRule.findMany({
      where: { active: true, type: LedgerTransactionType.earned },
      select: { activityKey: true, label: true, hours: true },
      orderBy: { label: "asc" },
    });
    const rule = rules.find((candidate) => candidate.activityKey === args.activityKey);
    if (!rule) {
      throw new McpToolError(
        `Pick an activityKey: ${rules.map((candidate) => `${candidate.activityKey} ("${candidate.label}", ${candidate.hours.toNumber()} h)`).join("; ")}.`,
      );
    }
    const counterpart = args.counterpart ? await resolveRecipient(ctx.member.user.id, args.counterpart) : null;
    return {
      preview:
        `Log "${rule.label}" (${rule.hours.toNumber()} Knowledge Hours) as a pending entry` +
        (counterpart ? ` and ask ${counterpart.name} to confirm it.` : ". An admin will review it.") +
        ` It won't count toward your balance until it's confirmed on NASIHA.${args.note ? ` Note: "${truncateText(args.note, 200)}"` : ""}`,
      details: { activityKey: rule.activityKey, label: rule.label, hours: rule.hours.toNumber(), counterpartId: counterpart?.id ?? null, counterpartName: counterpart?.name ?? null },
    };
  },
  async commit(args, ctx, prepared) {
    try {
      const entry = await logSelfReportedContribution(ctx.member.user, {
        activityKey: prepared.details.activityKey as string,
        counterpartUserId: (prepared.details.counterpartId as string | null) ?? null,
        note: args.note ?? null,
      });
      return {
        result: { ledgerEntryId: entry.id, status: "pending", hours: entry.hours, url: `${ctx.siteUrl}/contributions` },
        text: `Logged "${entry.label}" as pending${prepared.details.counterpartName ? `; ${prepared.details.counterpartName} has been asked to confirm` : ""}.`,
        target: { type: "ContributionLedger", id: entry.id },
      };
    } catch (error) {
      rethrow(error);
    }
  },
});
