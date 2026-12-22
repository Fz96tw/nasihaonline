import "server-only";
import { z } from "zod";
import { truncateText } from "@/lib/curated-article-parse";
import { enqueueReviewItemIndexSync } from "@/lib/queues/search-index-queue";
import type { ReviewCommentNode } from "@/lib/review";
import {
  ReviewItemError,
  getMySubmissions,
  getReviewComments,
  getReviewItemDetail,
  getSeekingReviewersFeed,
  getSharedWithMe,
  postReviewComment,
} from "@/lib/review-server";
import { McpToolError, notFound } from "@/lib/mcp/runner";
import { defineTool } from "@/lib/mcp/tool";
import { confirmationInput, defineWriteTool } from "@/lib/mcp/write-tool";

// Peer Review & Feedback tools (objective 8, docs/mcp-design.md §4.4). All
// access goes through review-server.ts: getReviewItemDetail grants full
// access only to the submitter, invited reviewers and Stewards/admins
// (canViewReviewItem); any other member sees an open community call's
// preview only — exactly what the web detail page shows — and never its
// attachments or feedback. Feedback is posted through postReviewComment,
// same as POST /api/review-feedback/:id/comments.

const reviewRow = z.object({
  id: z.string(),
  title: z.string(),
  role: z.enum(["submitter", "reviewer", "open_call"]),
  status: z.string().nullable(),
  contentType: z.string(),
  submitter: z.string().nullable(),
  feedbackCount: z.number().int().nullable(),
  needsMyFeedback: z.boolean().optional(),
  createdAt: z.string(),
  url: z.string(),
});

export const listMyReviewsTool = defineTool({
  name: "review_list_mine",
  kind: "read",
  permission: "member",
  title: "My NASIHA peer reviews",
  description:
    "Peer review items you submitted, items you're invited to review, and open community calls you could volunteer for (role: submitter / reviewer / open_call).",
  inputSchema: z.object({ role: z.enum(["submitter", "reviewer", "open_call"]).optional() }),
  outputSchema: z.object({ items: z.array(reviewRow) }),
  annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
  async handler(args, ctx) {
    const userId = ctx.member.user.id;
    const want = (role: string) => !args.role || args.role === role;
    const [submitted, shared, open] = await Promise.all([
      want("submitter") ? getMySubmissions(userId) : [],
      want("reviewer") ? getSharedWithMe(userId) : [],
      want("open_call") ? getSeekingReviewersFeed(userId) : [],
    ]);
    const url = (id: string) => `${ctx.siteUrl}/review-feedback/${id}`;
    const items: z.infer<typeof reviewRow>[] = [
      ...submitted.map((item) => ({
        id: item.id,
        title: item.title,
        role: "submitter" as const,
        status: item.status,
        contentType: item.contentType,
        submitter: ctx.member.user.name,
        feedbackCount: item.commentCount,
        createdAt: item.createdAt,
        url: url(item.id),
      })),
      ...shared.map((item) => ({
        id: item.id,
        title: item.title,
        role: "reviewer" as const,
        status: null,
        contentType: item.contentType,
        submitter: item.submitter.name,
        feedbackCount: item.commentCount,
        needsMyFeedback: item.needsMyFeedback,
        createdAt: item.createdAt,
        url: url(item.id),
      })),
      ...open
        .filter((item) => item.submitter.id !== userId)
        .map((item) => ({
          id: item.id,
          title: item.title,
          role: "open_call" as const,
          status: "open",
          contentType: item.contentType,
          submitter: item.submitter.name,
          feedbackCount: null,
          createdAt: item.createdAt,
          url: url(item.id),
        })),
    ];
    return {
      data: { items },
      text: items.length === 0 ? "No peer review items." : items.map((item) => `[${item.role}] "${item.title}"`).join("\n"),
    };
  },
});

type FlatFeedback = { id: string; author: string | null; body: string; at: string; depth: number; replyToId: string | null };

function flatten(nodes: ReviewCommentNode[], depth = 0, parent: string | null = null, out: FlatFeedback[] = []): FlatFeedback[] {
  for (const node of nodes) {
    out.push({
      id: node.id,
      author: node.removed ? null : node.authorName,
      body: node.removed ? "[removed]" : node.body,
      at: node.createdAt,
      depth,
      replyToId: parent,
    });
    flatten(node.replies, depth + 1, node.id, out);
  }
  return out;
}

export const getReviewItemTool = defineTool({
  name: "review_get_item",
  kind: "read",
  permission: "member",
  title: "Read a NASIHA peer review item and its feedback",
  description:
    "A peer review item with its threaded feedback — for its submitter, invited reviewers and Stewards. For an open community call you're not part of, only the call's summary is returned (as on the website).",
  inputSchema: z.object({ itemId: z.string().min(1).max(64) }),
  outputSchema: z.object({
    item: z.object({
      id: z.string(),
      title: z.string(),
      description: z.string(),
      contentType: z.string(),
      level: z.string(),
      status: z.string(),
      submitter: z.string().nullable(),
      categories: z.array(z.string()),
      tags: z.array(z.string()),
      expertiseWanted: z.array(z.string()),
      fullAccess: z.boolean(),
      youRole: z.enum(["submitter", "reviewer", "steward", "none"]),
      externalUrl: z.string().nullable(),
      youtubeUrl: z.string().nullable(),
      attachment: z.object({ name: z.string(), kind: z.string() }).nullable(),
      deidentificationConfirmed: z.boolean(),
      url: z.string(),
    }),
    feedback: z.array(
      z.object({ id: z.string(), author: z.string().nullable(), body: z.string(), at: z.string(), depth: z.number().int(), replyToId: z.string().nullable() }),
    ),
  }),
  annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
  async handler(args, ctx) {
    const detail = await getReviewItemDetail(args.itemId, ctx.member.user);
    if (!detail) throw notFound();
    const full = detail.hasFullAccess;
    const feedback = full ? flatten(await getReviewComments(detail.id)) : [];
    const youRole = detail.isSubmitter ? "submitter" : detail.isInvitee ? "reviewer" : full ? "steward" : "none";
    return {
      data: {
        item: {
          id: detail.id,
          title: detail.title,
          description: detail.description,
          contentType: detail.contentType,
          level: detail.level,
          status: detail.status,
          submitter: detail.submitter.name,
          categories: detail.categories.map((category) => category.name),
          tags: detail.tags.map((tag) => tag.name),
          expertiseWanted: detail.skills.map((skill) => skill.name),
          fullAccess: full,
          youRole,
          externalUrl: full ? detail.externalUrl : null,
          youtubeUrl: full ? detail.youtubeUrl : null,
          attachment: full && detail.attachment ? { name: detail.attachment.fileName, kind: detail.attachment.mimeType } : null,
          deidentificationConfirmed: detail.deidentificationConfirmed,
          url: `${ctx.siteUrl}/review-feedback/${detail.id}`,
        },
        feedback,
      },
      text: full
        ? `"${detail.title}" by ${detail.submitter.name ?? "a member"}: ${feedback.length} feedback comment${feedback.length === 1 ? "" : "s"}.`
        : `"${detail.title}" is an open call for reviewers. Only its summary is visible until you're invited; offer to review on NASIHA.`,
      target: { type: "ReviewItem", id: detail.id },
    };
  },
});

export const addReviewFeedbackTool = defineWriteTool({
  name: "review_add_feedback",
  permission: "member",
  title: "Post peer review feedback",
  description:
    "Adds a feedback comment (or a reply to one) on a peer review item you're the submitter or an invited reviewer of. Keep case material de-identified.",
  inputSchema: z.object({
    itemId: z.string().min(1).max(64),
    body: z.string().trim().min(1).max(4000).describe("The feedback. Never include identifiable patient or client details."),
    replyToCommentId: z.string().min(1).max(64).optional(),
    ...confirmationInput,
  }),
  async prepare(args, ctx) {
    const detail = await getReviewItemDetail(args.itemId, ctx.member.user);
    if (!detail || !detail.hasFullAccess) throw notFound();
    if (args.replyToCommentId) {
      const all = flatten(await getReviewComments(detail.id));
      if (!all.some((comment) => comment.id === args.replyToCommentId)) throw new McpToolError("That feedback comment isn't on this item.");
    }
    return {
      preview:
        `Post feedback on "${detail.title}"${args.replyToCommentId ? " (as a reply)" : ""}:\n"${truncateText(args.body, 600)}"\n` +
        "The submitter and invited reviewers are notified. As on the website, a reviewer's first feedback may log pending Knowledge Hours that the submitter confirms.",
      details: { itemId: detail.id, title: detail.title },
      target: { type: "ReviewItem", id: detail.id },
    };
  },
  async commit(args, ctx, prepared) {
    try {
      const comment = await postReviewComment(prepared.details.itemId as string, ctx.member.user.id, {
        body: args.body,
        parentId: args.replyToCommentId ?? null,
      });
      await enqueueReviewItemIndexSync(prepared.details.itemId as string);
      return {
        result: { commentId: comment.id, url: `${ctx.siteUrl}/review-feedback/${prepared.details.itemId}#comment-${comment.id}` },
        text: `Feedback posted on "${prepared.details.title}".`,
        target: { type: "ReviewComment", id: comment.id },
      };
    } catch (error) {
      if (error instanceof ReviewItemError) {
        throw new McpToolError(error.status === 404 || error.status === 403 ? "Not found or not visible to you." : error.message, error.status === 400 ? "invalid" : "denied");
      }
      throw error;
    }
  },
});
