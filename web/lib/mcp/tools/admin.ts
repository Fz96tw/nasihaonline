import "server-only";
import { z } from "zod";
import { recordAdminAction } from "@/lib/audit-server";
import { htmlToPlainText, truncateText } from "@/lib/curated-article-parse";
import { db } from "@/lib/db";
import { ApplicationStatus, KnowledgeStatus } from "@/lib/generated/prisma/enums";
import { getReviewQueue } from "@/lib/library-server";
import { searchLibraryDocuments } from "@/lib/meilisearch";
import { getFlaggedContent } from "@/lib/moderation-server";
import { getCommunityHealthReport, getKnowledgeExchangeReport, getOrganizationalHealthReport } from "@/lib/reports-server";
import { notFound } from "@/lib/mcp/runner";
import { defineTool, type McpToolContext } from "@/lib/mcp/tool";
import { page, pageInput, pageOutput } from "@/lib/mcp/tools/common";

// Admin + Library Steward prep tools (objective 9, docs/mcp-design.md §4.5).
// READ-ONLY by construction: nothing here approves, rejects, publishes,
// removes or adjusts anything — those decisions stay in the admin UI. The
// role is re-read from Postgres on every request (authenticate-server.ts),
// so a demoted admin loses these on their next call; members without the
// role don't even see them in tools/list (server.ts disables them).
// Every call is also written to the admin Activity Log as `mcp.admin_read`.

const BODY_MAX_CHARS = 20_000;

async function auditAdminRead(ctx: McpToolContext, tool: string, entity?: { type: string; id: string }) {
  await recordAdminAction({
    actorId: ctx.member.user.id,
    action: "mcp.admin_read",
    entityType: entity?.type ?? "McpTool",
    entityId: entity?.id ?? tool,
    metadata: { tool, clientId: ctx.member.clientId },
  });
}

export const pendingApplicationsTool = defineTool({
  name: "admin_list_pending_applications",
  kind: "admin",
  permission: "admin",
  title: "Pending NASIHA membership applications (admins)",
  description:
    "Membership applications waiting for a Board decision (submitted or under review), with the fields the Board reviews and which are missing. Read-only: approve or reject on the admin Applications page.",
  inputSchema: z.object({ ...pageInput }),
  outputSchema: z.object({
    applications: z.array(
      z.object({
        id: z.string(),
        name: z.string(),
        professionalTitle: z.string().nullable(),
        countryRegion: z.string(),
        linkedinUrl: z.string().nullable(),
        howHeard: z.string().nullable(),
        referredBy: z.string().nullable(),
        whyJoin: z.string().nullable(),
        status: z.string(),
        submittedAt: z.string(),
        missingFields: z.array(z.string()),
        url: z.string(),
      }),
    ),
    ...pageOutput,
  }),
  annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
  async handler(args, ctx) {
    const rows = await db.membershipApplication.findMany({
      where: { status: { in: [ApplicationStatus.submitted, ApplicationStatus.under_review] } },
      orderBy: { createdAt: "asc" },
      include: { referredBy: { select: { name: true } }, referredViaEvent: { select: { title: true } } },
    });
    const applications = rows.map((row) => {
      const missing = [
        !row.professionalTitle && "professional title",
        !row.linkedinUrl && "LinkedIn",
        !row.howHeardSource && "how they heard about NASIHA",
      ].filter((value): value is string => Boolean(value));
      return {
        id: row.id,
        name: `${row.firstName} ${row.lastName}`.trim(),
        professionalTitle: row.professionalTitle,
        countryRegion: row.countryRegion,
        linkedinUrl: row.linkedinUrl,
        howHeard: row.howHeardSource
          ? [row.howHeardSource, row.howHeardMemberName, row.howHeardOtherDetail].filter(Boolean).join(" — ")
          : null,
        referredBy: row.referredBy?.name ?? (row.referredViaEvent ? `event: ${row.referredViaEvent.title}` : null),
        whyJoin: row.whyJoin ? truncateText(row.whyJoin, 600) : null,
        status: row.status,
        submittedAt: row.createdAt.toISOString(),
        missingFields: missing,
        url: `${ctx.siteUrl}/admin/applications/${row.id}`,
      };
    });
    const result = page(applications, args);
    await auditAdminRead(ctx, "admin_list_pending_applications");
    return {
      data: { applications: result.items, nextCursor: result.nextCursor, total: result.total },
      text: `${result.total} pending application${result.total === 1 ? "" : "s"}. Decide on the admin Applications page.`,
    };
  },
});

export const moderationQueueTool = defineTool({
  name: "steward_list_queue",
  kind: "admin",
  permission: "steward",
  title: "Library Steward review queue and flagged content (Stewards)",
  description:
    "Knowledge Library submissions waiting for Steward review, plus member-flagged content, for pre-reading. Read-only: publish, reject or remove on the admin Library/Content pages.",
  inputSchema: z.object({ include: z.enum(["review_queue", "flagged", "both"]).optional() }),
  outputSchema: z.object({
    reviewQueue: z.array(
      z.object({
        id: z.string(),
        title: z.string(),
        contentType: z.string(),
        contributor: z.string().nullable(),
        visibility: z.string(),
        deidentificationConfirmed: z.boolean(),
        attachments: z.array(z.object({ name: z.string(), kind: z.string() })),
        submittedAt: z.string(),
        url: z.string(),
      }),
    ),
    flagged: z.array(z.object({ id: z.string(), kind: z.string(), title: z.string(), reason: z.string().nullable(), url: z.string().nullable() })),
  }),
  annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
  async handler(args, ctx) {
    const include = args.include ?? "both";
    const [queue, flagged] = await Promise.all([
      include === "flagged" ? [] : getReviewQueue(),
      include === "review_queue" ? [] : getFlaggedContent(),
    ]);
    const data = {
      reviewQueue: queue.map((item) => ({
        id: item.id,
        title: item.title,
        contentType: item.contentType,
        contributor: item.contributor.name,
        visibility: item.visibility,
        deidentificationConfirmed: item.deidentificationConfirmed,
        attachments: item.attachments.map((attachment) => ({ name: attachment.fileName, kind: attachment.mimeType })),
        submittedAt: item.createdAt,
        url: `${ctx.siteUrl}/admin/library`,
      })),
      flagged: flagged.map((item) => ({
        id: item.id,
        kind: item.type,
        title: item.title,
        reason: item.flagReason,
        url: item.href ? `${ctx.siteUrl}${item.href}` : `${ctx.siteUrl}/admin/content`,
      })),
    };
    await auditAdminRead(ctx, "steward_list_queue");
    return {
      data,
      text: `${data.reviewQueue.length} submission(s) awaiting review, ${data.flagged.length} flagged item(s). Decide in the admin UI.`,
    };
  },
});

export const moderationItemTool = defineTool({
  name: "steward_get_pending_item",
  kind: "admin",
  permission: "steward",
  title: "Pre-read a pending Library submission (Stewards)",
  description:
    "The full text of a Knowledge Library submission awaiting review, plus possible duplicates already in the Library — for checking quality and spotting identifying patient information. Read-only.",
  inputSchema: z.object({ itemId: z.string().min(1).max(64) }),
  outputSchema: z.object({
    item: z.object({
      id: z.string(),
      title: z.string(),
      contentType: z.string(),
      contributor: z.string().nullable(),
      description: z.string(),
      body: z.string().nullable(),
      deidentificationConfirmed: z.boolean(),
      externalUrl: z.string().nullable(),
      youtubeUrl: z.string().nullable(),
      attachments: z.array(z.object({ name: z.string(), kind: z.string() })),
      submittedAt: z.string(),
      url: z.string(),
    }),
    possibleDuplicates: z.array(z.object({ id: z.string(), title: z.string(), url: z.string() })),
  }),
  annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
  async handler(args, ctx) {
    const item = await db.knowledgeItem.findFirst({
      where: { id: args.itemId, status: KnowledgeStatus.pending_review },
      select: {
        id: true,
        title: true,
        contentType: true,
        description: true,
        body: true,
        deidentificationConfirmed: true,
        externalUrl: true,
        youtubeUrl: true,
        createdAt: true,
        contributor: { select: { name: true } },
        attachments: { select: { fileName: true, mimeType: true } },
      },
    });
    if (!item) throw notFound();
    const body = item.body ? htmlToPlainText(item.body) : null;
    let duplicates: { id: string; title: string; url: string }[] = [];
    try {
      duplicates = (await searchLibraryDocuments(item.title, {}))
        .filter((hit) => hit.id !== item.id)
        .slice(0, 5)
        .map((hit) => ({ id: hit.id, title: hit.title, url: `${ctx.siteUrl}/library/${hit.id}` }));
    } catch {
      duplicates = [];
    }
    await auditAdminRead(ctx, "steward_get_pending_item", { type: "KnowledgeItem", id: item.id });
    return {
      data: {
        item: {
          id: item.id,
          title: item.title,
          contentType: item.contentType,
          contributor: item.contributor.name,
          description: item.description ?? "",
          body: body && body.length > BODY_MAX_CHARS ? `${body.slice(0, BODY_MAX_CHARS)}…` : body,
          deidentificationConfirmed: item.deidentificationConfirmed,
          externalUrl: item.externalUrl,
          youtubeUrl: item.youtubeUrl,
          attachments: item.attachments.map((attachment) => ({ name: attachment.fileName, kind: attachment.mimeType })),
          submittedAt: item.createdAt.toISOString(),
          url: `${ctx.siteUrl}/admin/library`,
        },
        possibleDuplicates: duplicates,
      },
      text: `"${item.title}" by ${item.contributor.name ?? "a member"}, awaiting review.${duplicates.length ? ` ${duplicates.length} similar item(s) already in the Library.` : ""}`,
      target: { type: "KnowledgeItem", id: item.id },
    };
  },
});

export const kpiReportTool = defineTool({
  name: "admin_kpi_report",
  kind: "admin",
  permission: "admin",
  title: "NASIHA KPI report (admins)",
  description:
    "The Admin Reports KPIs — community health, knowledge exchange and organizational health — as shown on /admin/reports, for preparing Board summaries. Each metric uses the same fixed window as that page.",
  inputSchema: z.object({}),
  outputSchema: z.object({
    generatedAt: z.string(),
    communityHealth: z.record(z.string(), z.unknown()),
    knowledgeExchange: z.record(z.string(), z.unknown()),
    organizationalHealth: z.record(z.string(), z.unknown()),
    url: z.string(),
  }),
  annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
  async handler(_args, ctx) {
    const [communityHealth, knowledgeExchange, organizationalHealth] = await Promise.all([
      getCommunityHealthReport(),
      getKnowledgeExchangeReport(),
      getOrganizationalHealthReport(),
    ]);
    await auditAdminRead(ctx, "admin_kpi_report");
    return {
      data: {
        generatedAt: new Date().toISOString(),
        communityHealth: JSON.parse(JSON.stringify(communityHealth)),
        knowledgeExchange: JSON.parse(JSON.stringify(knowledgeExchange)),
        organizationalHealth: JSON.parse(JSON.stringify(organizationalHealth)),
        url: `${ctx.siteUrl}/admin/reports`,
      },
      text: "KPI report generated (same figures as /admin/reports).",
    };
  },
});
