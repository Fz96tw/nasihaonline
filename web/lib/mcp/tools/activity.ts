import "server-only";
import { z } from "zod";
import { truncateText } from "@/lib/curated-article-parse";
import { db } from "@/lib/db";
import type { FeedCursor, FeedItem, FeedItemType } from "@/lib/feed";
import { getFeedPage } from "@/lib/feed-server";
import { McpToolError } from "@/lib/mcp/runner";
import { defineTool } from "@/lib/mcp/tool";

// "What did I miss" (objective 5, docs/mcp-design.md §4.1). Two existing,
// already-visibility-filtered sources, merged:
//   - the member's own notifications (inbox messages, meeting requests,
//     mentions, invitations, Knowledge Hours…) — personal by construction;
//   - the What's New feed (getFeedPage with the member as viewer) —
//     announcements, Library, events, forum threads, peer reviews, surveys,
//     From the Web — with every domain's audience restriction applied.
// Returns structured, linked items; the AI client writes the prose.

export const ACTIVITY_TOOL_NAME = "activity_whats_new";

const DAY_MS = 86_400_000;
const DEFAULT_LOOKBACK_DAYS = 7;
const MAX_LOOKBACK_DAYS = 30;
/** Don't treat a web visit this recent as "last time" — they'd have missed nothing. */
const RECENT_VISIT_MS = 12 * 3_600_000;
const FEED_PAGE_SIZE = 50;
const FEED_MAX_PAGES = 6;

const GROUP_ORDER = ["for_you", "announcement", "event", "forum_thread", "library", "peer_review", "survey", "article", "inbox"] as const;
type GroupKey = (typeof GROUP_ORDER)[number];

const GROUP_LABELS: Record<GroupKey, string> = {
  for_you: "For you (messages, meeting requests, mentions, invitations)",
  announcement: "Board announcements",
  event: "Events",
  forum_thread: "Forum discussions",
  library: "New in the Knowledge Library",
  peer_review: "Peer review",
  survey: "Surveys",
  article: "From the Web",
  inbox: "Group messages",
};

const activityItem = z.object({
  title: z.string(),
  summary: z.string(),
  at: z.string(),
  url: z.string(),
  author: z.string().nullable(),
  unread: z.boolean().optional(),
  startsAt: z.string().optional(),
});

const outputSchema = z.object({
  since: z.string(),
  sinceSource: z.enum(["argument", "last_catch_up", "last_web_visit", "default_7_days"]),
  groups: z.array(
    z.object({
      key: z.string(),
      label: z.string(),
      total: z.number().int(),
      shown: z.number().int(),
      truncated: z.boolean(),
      items: z.array(activityItem),
    }),
  ),
  totalItems: z.number().int(),
  scannedAllActivity: z.boolean(),
});

function absolute(href: string | null | undefined, siteUrl: string): string {
  if (!href) return siteUrl;
  return href.startsWith("/") ? `${siteUrl}${href}` : href;
}

async function resolveSince(
  userId: string,
  lastActiveAt: Date | null,
  explicit: string | undefined,
  now: number,
): Promise<{ since: Date; source: z.infer<typeof outputSchema>["sinceSource"] }> {
  const floor = new Date(now - MAX_LOOKBACK_DAYS * DAY_MS);
  if (explicit) {
    const date = new Date(explicit);
    if (Number.isNaN(date.getTime())) throw new McpToolError(`"${explicit}" isn't a valid date. Use ISO 8601, e.g. 2026-11-21.`);
    if (date.getTime() > now) throw new McpToolError("'since' can't be in the future.");
    return { since: date < floor ? floor : date, source: "argument" };
  }
  // This call isn't logged yet (the runner logs after the handler), so the
  // newest row is the previous catch-up.
  const previous = await db.mcpCallLog.findFirst({
    where: { userId, tool: ACTIVITY_TOOL_NAME, outcome: "ok", createdAt: { gte: floor } },
    orderBy: { createdAt: "desc" },
    select: { createdAt: true },
  });
  if (previous) return { since: previous.createdAt, source: "last_catch_up" };
  if (lastActiveAt && lastActiveAt >= floor && now - lastActiveAt.getTime() > RECENT_VISIT_MS) {
    return { since: lastActiveAt, source: "last_web_visit" };
  }
  return { since: new Date(now - DEFAULT_LOOKBACK_DAYS * DAY_MS), source: "default_7_days" };
}

export const whatsNewTool = defineTool({
  name: ACTIVITY_TOOL_NAME,
  kind: "read",
  permission: "member",
  title: "What did I miss on NASIHA",
  description:
    "Catch up on NASIHA since a given time (default: your last catch-up, else your last visit, else 7 days): messages and requests for you, Board announcements, events, forum discussions, new Library resources, peer reviews. Grouped and linked, newest first, with totals when a group is truncated. Summarize it for the member in your own words.",
  inputSchema: z.object({
    since: z.string().max(40).optional().describe(`ISO date/time to catch up from (at most ${MAX_LOOKBACK_DAYS} days back).`),
    types: z
      .array(z.enum(GROUP_ORDER))
      .max(GROUP_ORDER.length)
      .optional()
      .describe("Only these groups. 'for_you' = personal notifications."),
    maxPerGroup: z.number().int().min(1).max(25).optional().describe("Items shown per group (default 8, max 25)."),
  }),
  outputSchema,
  annotations: { readOnlyHint: true, idempotentHint: false, openWorldHint: false },
  async handler(args, ctx) {
    const { user } = ctx.member;
    const now = Date.now();
    const { since, source } = await resolveSince(user.id, user.lastActiveAt ?? null, args.since, now);
    const wanted = new Set<GroupKey>(args.types ?? GROUP_ORDER);
    const maxPerGroup = args.maxPerGroup ?? 8;
    const buckets = new Map<GroupKey, z.infer<typeof activityItem>[]>();

    if (wanted.has("for_you")) {
      const notifications = await db.notification.findMany({
        where: { recipientId: user.id, createdAt: { gte: since } },
        orderBy: { createdAt: "desc" },
        take: 200,
        select: { message: true, link: true, createdAt: true, readAt: true, type: true },
      });
      // Relevance: unread first, then newest.
      notifications.sort((a, b) => Number(a.readAt !== null) - Number(b.readAt !== null) || b.createdAt.getTime() - a.createdAt.getTime());
      buckets.set(
        "for_you",
        notifications.map((notification) => ({
          title: notification.type.replace(/_/g, " "),
          summary: truncateText(notification.message, 280),
          at: notification.createdAt.toISOString(),
          url: absolute(notification.link, ctx.siteUrl),
          author: null,
          unread: notification.readAt === null,
        })),
      );
    }

    const feedTypes = GROUP_ORDER.filter((key): key is Exclude<GroupKey, "for_you"> => key !== "for_you" && wanted.has(key));
    let scannedAll = true;
    if (feedTypes.length > 0) {
      let cursor: FeedCursor | null = null;
      for (let pageIndex = 0; pageIndex < FEED_MAX_PAGES; pageIndex += 1) {
        const page: { items: FeedItem[]; nextCursor: FeedCursor | null; hasMore: boolean } = await getFeedPage({
          cursor,
          pageSize: FEED_PAGE_SIZE,
          types: feedTypes as FeedItemType[],
          viewerId: user.id,
          viewerRole: user.role,
        });
        let reachedOlder = false;
        for (const item of page.items) {
          if (new Date(item.timestamp) < since) {
            reachedOlder = true;
            break;
          }
          const key = item.type as GroupKey;
          const list = buckets.get(key) ?? [];
          list.push({
            title: item.title,
            summary: truncateText(item.excerpt ?? "", 280),
            at: item.timestamp,
            url: absolute(item.href, ctx.siteUrl),
            author: item.author?.name ?? null,
            ...(item.eventStartsAt ? { startsAt: item.eventStartsAt } : {}),
          });
          buckets.set(key, list);
        }
        if (reachedOlder || !page.hasMore || !page.nextCursor) break;
        cursor = page.nextCursor;
        if (pageIndex === FEED_MAX_PAGES - 1) scannedAll = false;
      }
    }

    const groups = GROUP_ORDER.filter((key) => wanted.has(key) && (buckets.get(key)?.length ?? 0) > 0).map((key) => {
      const all = buckets.get(key)!;
      const items = all.slice(0, maxPerGroup);
      return { key, label: GROUP_LABELS[key], total: all.length, shown: items.length, truncated: all.length > items.length, items };
    });
    const totalItems = groups.reduce((sum, group) => sum + group.total, 0);

    return {
      data: { since: since.toISOString(), sinceSource: source, groups, totalItems, scannedAllActivity: scannedAll },
      text:
        totalItems === 0
          ? `Nothing new on NASIHA since ${since.toISOString()}.`
          : `Since ${since.toISOString()}: ${groups.map((group) => `${group.total} ${group.label.toLowerCase()}`).join(", ")}.`,
    };
  },
});
