import "server-only";
import { z } from "zod";
import { truncateText } from "@/lib/curated-article-parse";
import type { EventWithRsvp } from "@/lib/events";
import { getEventsForViewer, getMemberEventById } from "@/lib/events-server";
import { McpToolError, notFound } from "@/lib/mcp/runner";
import { defineTool } from "@/lib/mcp/tool";
import { isPrivileged, page, pageInput, pageOutput, plural } from "@/lib/mcp/tools/common";

// Events tools (docs/mcp-design.md §4.1): the events this member can see on
// /calendar, via getEventsForViewer / getMemberEventById (community gating,
// invited-only events, drafts excluded). Meeting links, LiveKit rooms,
// recordings and rosters never leave NASIHA — members join from the site.

const MAX_RANGE_DAYS = 180;
const DAY_MS = 86_400_000;

const eventCard = z.object({
  id: z.string(),
  seriesId: z.string(),
  title: z.string(),
  subtitle: z.string().nullable(),
  type: z.string(),
  startsAt: z.string(),
  endsAt: z.string().nullable(),
  host: z.string().nullable(),
  visibility: z.string(),
  openToNonMembers: z.boolean(),
  recurring: z.string().nullable(),
  communities: z.array(z.string()),
  rsvpedGoing: z.boolean(),
  url: z.string(),
});

function occurrenceUrl(event: Pick<EventWithRsvp, "seriesId" | "isRecurring" | "startsAt">, siteUrl: string): string {
  const base = `${siteUrl}/calendar/${event.seriesId}`;
  return event.isRecurring ? `${base}?occurrence=${encodeURIComponent(event.startsAt)}` : base;
}

function toCard(event: EventWithRsvp, siteUrl: string): z.infer<typeof eventCard> {
  return {
    id: event.id,
    seriesId: event.seriesId,
    title: event.title,
    subtitle: event.subtitle,
    type: event.type,
    startsAt: event.startsAt,
    endsAt: event.endsAt,
    host: event.hostName,
    visibility: event.visibility,
    openToNonMembers: event.open,
    recurring: event.recurrenceSummary,
    communities: event.communities.map((community) => community.name),
    rsvpedGoing: event.rsvped,
    url: occurrenceUrl(event, siteUrl),
  };
}

function parseDate(value: string | undefined, fallback: Date): Date {
  if (!value) return fallback;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) throw new McpToolError(`"${value}" isn't a valid date. Use ISO 8601, e.g. 2026-12-01.`);
  return date;
}

export const listEventsTool = defineTool({
  name: "events_list",
  kind: "read",
  permission: "member",
  title: "List upcoming NASIHA events",
  description:
    "Upcoming NASIHA events you can see (webinars, workshops, case discussions, lectures, group meetings), soonest first. Includes events you're invited to. Join links are only on the event page.",
  inputSchema: z.object({
    from: z.string().max(40).optional().describe("ISO date/time; default now."),
    to: z.string().max(40).optional().describe(`ISO date/time; default 30 days from 'from', max ${MAX_RANGE_DAYS} days.`),
    communityId: z.string().max(64).optional(),
    scope: z.enum(["all", "mine"]).optional().describe("'mine' = only events you've RSVP'd going to."),
    ...pageInput,
  }),
  outputSchema: z.object({ events: z.array(eventCard), ...pageOutput }),
  annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
  async handler(args, ctx) {
    const from = parseDate(args.from, new Date());
    const to = parseDate(args.to, new Date(from.getTime() + 30 * DAY_MS));
    if (to <= from) throw new McpToolError("'to' must be after 'from'.");
    if (to.getTime() - from.getTime() > MAX_RANGE_DAYS * DAY_MS) {
      throw new McpToolError(`Pick a date range of ${MAX_RANGE_DAYS} days or less.`);
    }

    const events = await getEventsForViewer(ctx.member.user.id, args.communityId ? { communityIds: [args.communityId] } : undefined);
    const inRange = events.filter((event) => {
      const start = new Date(event.startsAt).getTime();
      const end = event.endsAt ? new Date(event.endsAt).getTime() : start;
      return end >= from.getTime() && start <= to.getTime() && (args.scope !== "mine" || event.rsvped);
    });
    const result = page(inRange, args);
    const cards = result.items.map((event) => toCard(event, ctx.siteUrl));
    return {
      data: { events: cards, nextCursor: result.nextCursor, total: result.total },
      text:
        cards.length === 0
          ? "No events in that range."
          : `${plural(result.total, "event")}: ${cards.map((card) => `"${card.title}" on ${card.startsAt}`).join("; ")}.`,
    };
  },
});

export const getEventTool = defineTool({
  name: "events_get",
  kind: "read",
  permission: "member",
  title: "Get a NASIHA event",
  description: "Details of one event you can see, including its description, your RSVP and your role. Join from the event page.",
  inputSchema: z.object({
    eventId: z.string().min(1).max(120).describe("`seriesId` (or `id`) from events_list."),
    occurrence: z.string().max(40).optional().describe("For a recurring event: the occurrence's startsAt."),
  }),
  outputSchema: z.object({
    event: eventCard.extend({
      description: z.string().nullable(),
      myRole: z.enum(["host", "attendee", "none"]),
      cancelled: z.boolean(),
      attendeeCount: z.number().int(),
    }),
  }),
  annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
  async handler(args, ctx) {
    const { user } = ctx.member;
    const [seriesId, occurrenceFromId] = args.eventId.split("::");
    const event = await getMemberEventById(user.id, seriesId, args.occurrence ?? occurrenceFromId, isPrivileged(user));
    if (!event) throw notFound();

    const myRole = event.hostId === user.id ? "host" : event.rsvped ? "attendee" : "none";
    const card = toCard(event, ctx.siteUrl);
    return {
      data: {
        event: {
          ...card,
          description: event.description ? truncateText(event.description, 4000) : null,
          myRole,
          cancelled: event.cancelled,
          attendeeCount: event.attendeeCount,
        },
      },
      text: `"${event.title}" — ${event.startsAt}${event.hostName ? `, hosted by ${event.hostName}` : ""}. ${
        event.rsvped ? "You're going." : "You haven't RSVP'd."
      } ${card.url}`,
      target: { type: "Event", id: event.seriesId },
    };
  },
});
