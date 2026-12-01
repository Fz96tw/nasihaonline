import "server-only";
import { z } from "zod";
import { htmlToPlainText, truncateText } from "@/lib/curated-article-parse";
import { KnowledgeContentType, KnowledgeLevel } from "@/lib/generated/prisma/enums";
import { EDUCATIONAL_DISCLAIMER } from "@/lib/legal";
import type { LibraryCard } from "@/lib/library";
import { getPublishedKnowledgeItemById, getPublishedKnowledgeItems } from "@/lib/library-server";
import { notFound } from "@/lib/mcp/runner";
import { defineTool } from "@/lib/mcp/tool";
import { isPrivileged, page, pageInput, pageOutput, plural } from "@/lib/mcp/tools/common";

// Knowledge Library tools (docs/mcp-design.md §4.1, §5.1): published (and
// flagged-but-not-removed) items the member can see on the web — public
// items, items they contributed or were invited to, everything for
// Stewards/admins — via the same library-server.ts queries the pages use.
// Attachments are named only; files, recordings and images stay behind the
// item's page (no signed storage URLs leave NASIHA).

const BODY_MAX_CHARS = 20_000;

const itemCard = z.object({
  id: z.string(),
  title: z.string(),
  contentType: z.string(),
  level: z.string(),
  summary: z.string(),
  contributor: z.object({ id: z.string(), name: z.string().nullable() }),
  categories: z.array(z.string()),
  visibility: z.string(),
  publishedAt: z.string().nullable(),
  url: z.string(),
});

function toCard(item: LibraryCard, siteUrl: string): z.infer<typeof itemCard> {
  return {
    id: item.id,
    title: item.title,
    contentType: item.contentType,
    level: item.level,
    summary: truncateText(item.description, 300),
    contributor: item.contributor,
    categories: item.categories.map((category) => category.name),
    visibility: item.visibility,
    publishedAt: item.publishedAt ?? item.createdAt,
    url: `${siteUrl}/library/${item.id}`,
  };
}

const contentTypes = Object.values(KnowledgeContentType) as [string, ...string[]];
const levels = Object.values(KnowledgeLevel) as [string, ...string[]];

export const searchLibraryTool = defineTool({
  name: "library_search",
  kind: "read",
  permission: "member",
  title: "Search the NASIHA Knowledge Library",
  description:
    "Search Knowledge Library resources (lectures, articles, case studies, guidelines, blog posts) you can access on NASIHA. Returns summaries; use library_get_item for the full text.",
  inputSchema: z.object({
    query: z.string().trim().max(200).optional().describe("Free-text search. Omit to list the most recent resources."),
    contentType: z.enum(contentTypes).optional(),
    level: z.enum(levels).optional(),
    communityId: z.string().max(64).optional().describe("Limit to one community (id from nasiha_whoami or the site)."),
    categorySlug: z.string().max(100).optional(),
    sort: z.enum(["recent", "viewed", "commented"]).optional().describe("recent (default), most viewed, or most discussed."),
    ...pageInput,
  }),
  outputSchema: z.object({ items: z.array(itemCard), ...pageOutput }),
  annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
  async handler(args, ctx) {
    const { user } = ctx.member;
    const items = await getPublishedKnowledgeItems({
      q: args.query,
      contentType: args.contentType as KnowledgeContentType | undefined,
      level: args.level as KnowledgeLevel | undefined,
      categorySlug: args.categorySlug,
      communityIds: args.communityId ? [args.communityId] : undefined,
      sort: args.sort,
      userId: user.id,
      isPrivileged: isPrivileged(user),
    });
    const result = page(items, args);
    const cards = result.items.map((item) => toCard(item, ctx.siteUrl));
    return {
      data: { items: cards, nextCursor: result.nextCursor, total: result.total },
      text:
        cards.length === 0
          ? "No Library resources matched."
          : `Found ${plural(result.total, "resource")}${result.nextCursor ? ` (showing ${cards.length})` : ""}: ${cards
              .map((card) => `"${card.title}" (${card.contentType})`)
              .join("; ")}.`,
    };
  },
});

export const getLibraryItemTool = defineTool({
  name: "library_get_item",
  kind: "read",
  permission: "member",
  title: "Read a NASIHA Knowledge Library resource",
  description:
    "The full text and details of one Knowledge Library resource you can access. Educational content only — not a substitute for professional advice.",
  inputSchema: z.object({ itemId: z.string().min(1).max(64).describe("Resource id from library_search.") }),
  outputSchema: z.object({
    item: itemCard.extend({
      description: z.string(),
      body: z.string().nullable(),
      bodyTruncated: z.boolean(),
      tags: z.array(z.string()),
      communities: z.array(z.string()),
      youtubeUrl: z.string().nullable(),
      externalUrl: z.string().nullable(),
      attachments: z.array(z.object({ name: z.string(), kind: z.string() })),
      hasDiscussion: z.boolean(),
    }),
    disclaimer: z.string(),
  }),
  annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
  async handler(args, ctx) {
    const { user } = ctx.member;
    const item = await getPublishedKnowledgeItemById(args.itemId, user.id, isPrivileged(user));
    if (!item) throw notFound();

    const fullBody = item.body ? htmlToPlainText(item.body) : null;
    const body = fullBody && fullBody.length > BODY_MAX_CHARS ? `${fullBody.slice(0, BODY_MAX_CHARS)}…` : fullBody;
    const card = toCard({ ...item, categories: item.categories.map(({ name, slug }) => ({ name, slug })) }, ctx.siteUrl);
    const data = {
      item: {
        ...card,
        description: item.description,
        body,
        bodyTruncated: !!fullBody && fullBody.length > BODY_MAX_CHARS,
        tags: item.tags.map((tag) => tag.name),
        communities: Array.from(new Set(item.categories.map((category) => category.communityName))),
        youtubeUrl: item.youtubeUrl,
        externalUrl: item.externalUrl,
        attachments: item.attachment ? [{ name: item.attachment.fileName, kind: item.attachment.mimeType }] : [],
        hasDiscussion: item.forumThreadId !== null,
      },
      disclaimer: EDUCATIONAL_DISCLAIMER,
    };
    return {
      data,
      text: `"${item.title}" by ${item.contributor.name ?? "a NASIHA member"} (${item.contentType}). ${truncateText(
        item.description,
        400,
      )} Open it on NASIHA: ${card.url}`,
      target: { type: "KnowledgeItem", id: item.id },
    };
  },
});
