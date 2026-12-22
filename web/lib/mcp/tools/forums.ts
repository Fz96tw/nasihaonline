import "server-only";
import { z } from "zod";
import { truncateText } from "@/lib/curated-article-parse";
import { CuratedArticleError, startCuratedArticleDiscussion } from "@/lib/curated-articles-server";
import { db } from "@/lib/db";
import { EventError, getMemberEventById, startEventDiscussion } from "@/lib/events-server";
import { ForumThreadVisibility } from "@/lib/generated/prisma/enums";
import { CLINICAL_DISCUSSIONS_SLUG, FROM_THE_WEB_FORUM_SLUG, type ForumPostNode, type ForumThreadListItem } from "@/lib/forums";
import { ForumError, createForumPost, createForumThread, getForumBySlug, getForumCategories, getForumThreadDetail } from "@/lib/forums-server";
import { KnowledgeItemError, getPublishedKnowledgeItemById, startKnowledgeItemDiscussion } from "@/lib/library-server";
import { searchForumDocuments } from "@/lib/meilisearch";
import { enqueueForumThreadIndexSync } from "@/lib/queues/search-index-queue";
import { QuickRecordingError } from "@/lib/quick-recordings-server";
import { skillsByName } from "@/lib/skills-server";
import { MAX_HELP_SKILLS } from "@/lib/validation/forum";
import { McpToolError, notFound } from "@/lib/mcp/runner";
import { defineTool, type McpToolContext } from "@/lib/mcp/tool";
import { isPrivileged, page, pageInput, pageOutput, plural } from "@/lib/mcp/tools/common";
import { confirmationInput, defineWriteTool } from "@/lib/mcp/write-tool";

// Forum + comment tools (objective 7, docs/mcp-design.md §4.3). Reads use the
// forum pages' own queries (getForumCategories / getForumBySlug /
// getForumThreadDetail — visibility, community gating, invited threads,
// Circles). Writes call createForumThread / createForumPost exactly as the
// web routes do, then enqueue the same Meilisearch sync, so moderation,
// mentions, notifications and emails are identical.
//
// "Comments" on items are their discussion threads: Library items (incl.
// blog posts), Events and From the Web articles each get an on-demand
// discussion thread (start*Discussion), and a comment is a post in it.
// Peer-review feedback is separate (objective 8).

export const COMMENTABLE_ITEM_TYPES = ["library_item", "event", "web_article"] as const;
type ItemType = (typeof COMMENTABLE_ITEM_TYPES)[number];

const postBody = z
  .string()
  .trim()
  .min(1)
  .max(10_000)
  .describe("Plain text; @Full Name mentions work as on the website. Never include identifiable patient or client details.");

function rethrow(error: unknown): never {
  if (error instanceof ForumError || error instanceof KnowledgeItemError || error instanceof EventError || error instanceof CuratedArticleError || error instanceof QuickRecordingError) {
    const status = (error as { status: number }).status;
    if (status === 404 || status === 403) throw new McpToolError("Not found or not visible to you.", "denied");
    throw new McpToolError(error.message, "invalid");
  }
  throw error;
}

async function threadForumSlug(threadId: string): Promise<string | null> {
  const thread = await db.forumThread.findUnique({ where: { id: threadId }, select: { forum: { select: { slug: true } } } });
  return thread?.forum.slug ?? null;
}

async function visibleThread(threadId: string, ctx: McpToolContext) {
  const slug = await threadForumSlug(threadId);
  if (!slug) return null;
  const { user } = ctx.member;
  const detail = await getForumThreadDetail(slug, threadId, user.id, isPrivileged(user));
  return detail ? { slug, detail } : null;
}

type FlatPost = { id: string; author: string | null; body: string; at: string; depth: number; replyToId: string | null; removed: boolean };

function flatten(posts: ForumPostNode[], depth = 0, parentId: string | null = null, out: FlatPost[] = []): FlatPost[] {
  for (const post of posts) {
    out.push({
      id: post.id,
      author: post.removed ? null : post.authorName,
      body: post.removed ? "[removed]" : post.body,
      at: post.createdAt,
      depth,
      replyToId: parentId,
      removed: post.removed,
    });
    flatten(post.replies, depth + 1, post.id, out);
  }
  return out;
}

const threadRow = z.object({
  id: z.string(),
  title: z.string(),
  forum: z.string(),
  author: z.string().nullable(),
  replies: z.number().int(),
  lastActivityAt: z.string(),
  url: z.string(),
});

export const listForumsTool = defineTool({
  name: "forum_list_forums",
  kind: "read",
  permission: "member",
  title: "List NASIHA discussion forums",
  description: "The discussion forums you can post in, with their slug, community and activity. Use a slug with forum_search_threads or forum_create_thread.",
  inputSchema: z.object({}),
  outputSchema: z.object({
    forums: z.array(z.object({ slug: z.string(), name: z.string(), description: z.string().nullable(), threads: z.number().int(), communityId: z.string().nullable() })),
  }),
  annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
  async handler(_args, ctx) {
    const { user } = ctx.member;
    const forums = (await getForumCategories(user.id, isPrivileged(user))).map((forum) => ({
      slug: forum.slug,
      name: forum.name,
      description: forum.description,
      threads: forum.threadCount,
      communityId: forum.communityId,
    }));
    return { data: { forums }, text: forums.map((forum) => `${forum.name} (${forum.slug})`).join("; ") };
  },
});

export const searchThreadsTool = defineTool({
  name: "forum_search_threads",
  kind: "read",
  permission: "member",
  title: "Find NASIHA forum threads",
  description:
    "Forum threads you can see: by keyword, and/or within one forum (slug from forum_list_forums). With neither, returns the most recently active threads across your forums.",
  inputSchema: z.object({
    query: z.string().trim().max(200).optional(),
    forumSlug: z.string().max(100).optional(),
    ...pageInput,
  }),
  outputSchema: z.object({ threads: z.array(threadRow), ...pageOutput }),
  annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
  async handler(args, ctx) {
    const { user } = ctx.member;
    const privileged = isPrivileged(user);
    let rows: z.infer<typeof threadRow>[];

    if (args.query) {
      const hits = await searchForumDocuments(args.query, { forumSlug: args.forumSlug, limit: 50 });
      const checked = await Promise.all(
        hits.map(async (hit) => {
          const detail = await getForumThreadDetail(hit.forumSlug, hit.id, user.id, privileged);
          return detail
            ? {
                id: detail.id,
                title: detail.title,
                forum: detail.forum.name,
                author: detail.authorName,
                replies: detail.replyCount,
                lastActivityAt: detail.createdAt,
                url: `${ctx.siteUrl}/forums/${detail.forum.slug}/${detail.id}`,
              }
            : null;
        }),
      );
      rows = checked.filter((row): row is NonNullable<typeof row> => row !== null);
    } else {
      const slugs = args.forumSlug ? [args.forumSlug] : (await getForumCategories(user.id, privileged)).map((forum) => forum.slug);
      const perForum = await Promise.all(
        slugs.map(async (slug) => {
          const result = await getForumBySlug(slug, user.id, privileged);
          return result ? result.threads.map((thread: ForumThreadListItem) => ({ thread, forum: result.forum })) : [];
        }),
      );
      if (args.forumSlug && perForum[0].length === 0 && !(await getForumBySlug(args.forumSlug, user.id, privileged))) throw notFound();
      rows = perForum
        .flat()
        .sort((a, b) => b.thread.lastActivityAt.localeCompare(a.thread.lastActivityAt))
        .map(({ thread, forum }) => ({
          id: thread.id,
          title: thread.title,
          forum: forum.name,
          author: thread.authorName,
          replies: thread.replyCount,
          lastActivityAt: thread.lastActivityAt,
          url: `${ctx.siteUrl}/forums/${forum.slug}/${thread.id}`,
        }));
    }

    const result = page(rows, args);
    return {
      data: { threads: result.items, nextCursor: result.nextCursor, total: result.total },
      text: result.items.length === 0 ? "No threads found." : `${plural(result.total, "thread")}: ${result.items.map((row) => `"${row.title}" in ${row.forum}`).join("; ")}.`,
    };
  },
});

const postsOutput = z.object({
  posts: z.array(
    z.object({ id: z.string(), author: z.string().nullable(), body: z.string(), at: z.string(), depth: z.number().int(), replyToId: z.string().nullable(), removed: z.boolean() }),
  ),
  ...pageOutput,
});

export const getThreadTool = defineTool({
  name: "forum_get_thread",
  kind: "read",
  permission: "member",
  title: "Read a NASIHA forum thread",
  description: "A thread you can see, with its posts in reading order (opening post first, nested replies after their parent), paginated.",
  inputSchema: z.object({ threadId: z.string().min(1).max(64), ...pageInput }),
  outputSchema: z.object({ thread: threadRow, ...postsOutput.shape }),
  annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
  async handler(args, ctx) {
    const found = await visibleThread(args.threadId, ctx);
    if (!found) throw notFound();
    const { detail } = found;
    const posts = flatten(detail.posts);
    const result = page(posts, args);
    return {
      data: {
        thread: {
          id: detail.id,
          title: detail.title,
          forum: detail.forum.name,
          author: detail.authorName,
          replies: detail.replyCount,
          lastActivityAt: detail.createdAt,
          url: `${ctx.siteUrl}/forums/${detail.forum.slug}/${detail.id}`,
        },
        posts: result.items,
        nextCursor: result.nextCursor,
        total: result.total,
      },
      text: `"${detail.title}" in ${detail.forum.name}: ${plural(result.total, "post")}.`,
      target: { type: "ForumThread", id: detail.id },
    };
  },
});

/** Checks the member can see the item, and returns its existing discussion thread id (if any) and a page URL. */
async function resolveItem(itemType: ItemType, itemId: string, ctx: McpToolContext): Promise<{ title: string; threadId: string | null; url: string }> {
  const { user } = ctx.member;
  if (itemType === "library_item") {
    const item = await getPublishedKnowledgeItemById(itemId, user.id, isPrivileged(user));
    if (!item) throw notFound();
    return { title: item.title, threadId: item.forumThreadId, url: `${ctx.siteUrl}/library/${item.id}` };
  }
  if (itemType === "event") {
    const event = await getMemberEventById(user.id, itemId.split("::")[0], undefined, isPrivileged(user));
    if (!event) throw notFound();
    return { title: event.title, threadId: event.forumThreadId, url: `${ctx.siteUrl}/calendar/${event.seriesId}` };
  }
  const article = await db.externalArticle.findUnique({
    where: { id: itemId },
    select: { id: true, title: true, status: true, forumThread: { select: { id: true } } },
  });
  if (!article || article.status !== "approved") throw notFound();
  // Articles have no page of their own: link their discussion thread if it
  // exists, else the From the Web view of What's New.
  const threadId = article.forumThread?.id ?? null;
  return {
    title: article.title,
    threadId,
    url: threadId ? `${ctx.siteUrl}/forums/${FROM_THE_WEB_FORUM_SLUG}/${threadId}` : `${ctx.siteUrl}/whats-new?type=article`,
  };
}

export const getCommentsTool = defineTool({
  name: "comments_get",
  kind: "read",
  permission: "member",
  title: "Read comments on a NASIHA item",
  description: `The discussion on a Library item, event or From the Web article (itemType: ${COMMENTABLE_ITEM_TYPES.join(", ")}). Empty if nobody has started one yet.`,
  inputSchema: z.object({ itemType: z.enum(COMMENTABLE_ITEM_TYPES), itemId: z.string().min(1).max(120), ...pageInput }),
  outputSchema: z.object({ item: z.object({ title: z.string(), url: z.string() }), threadId: z.string().nullable(), ...postsOutput.shape }),
  annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
  async handler(args, ctx) {
    const item = await resolveItem(args.itemType, args.itemId, ctx);
    const found = item.threadId ? await visibleThread(item.threadId, ctx) : null;
    const posts = found ? flatten(found.detail.posts) : [];
    const result = page(posts, args);
    return {
      data: { item: { title: item.title, url: item.url }, threadId: found?.detail.id ?? null, posts: result.items, nextCursor: result.nextCursor, total: result.total },
      text: found ? `${plural(result.total, "comment")} on "${item.title}".` : `No discussion on "${item.title}" yet.`,
    };
  },
});

function clinicalNote(slug: string) {
  return slug === CLINICAL_DISCUSSIONS_SLUG
    ? " This is Clinical Discussions: by confirming, the member also confirms all patient information has been de-identified."
    : "";
}

async function postAndIndex(threadId: string, ctx: McpToolContext, body: string, parentId: string | null, slug: string) {
  const { user } = ctx.member;
  const post = await createForumPost(
    threadId,
    user.id,
    { body, parentId, deidentificationConfirmed: slug === CLINICAL_DISCUSSIONS_SLUG },
    isPrivileged(user),
  );
  await enqueueForumThreadIndexSync(threadId);
  return post;
}

export const createThreadTool = defineWriteTool({
  name: "forum_create_thread",
  permission: "member",
  title: "Start a NASIHA forum thread",
  description: "Starts a new thread in a forum you can post in (slug from forum_list_forums), visible to that forum's usual audience.",
  inputSchema: z.object({
    forumSlug: z.string().min(1).max(100),
    title: z.string().trim().min(1).max(200),
    body: postBody,
    topicIds: z.array(z.string().max(64)).max(10).optional().describe("Optional topic (category) ids for the forum's community."),
    askingForHelp: z
      .boolean()
      .optional()
      .describe("Mark the thread as a request for help (Help wanted). Needs at least one topicId; to reach every member, post it in General."),
    skills: z
      .array(z.string().trim().min(1).max(100))
      .max(MAX_HELP_SKILLS)
      .optional()
      .describe("Optional, help requests only: skills the member needs, by name from NASIHA's skill list (e.g. \"Cardiology\"). Members with them see the request first; unknown names are left out."),
    ...confirmationInput,
  }),
  async prepare(args, ctx) {
    const { user } = ctx.member;
    const forum = await getForumBySlug(args.forumSlug, user.id, isPrivileged(user));
    if (!forum) throw notFound();
    const skills = args.askingForHelp ? await skillsByName(args.skills ?? []) : [];
    const skillNote = skills.length > 0 ? ` Skills needed: ${skills.map((skill) => skill.name).join(", ")}.` : "";
    const helpNote = args.askingForHelp ? ` It will be marked as a request for help (Help wanted).${skillNote}` : "";
    return {
      preview: `Start a thread in ${forum.forum.name} titled "${args.title}":\n"${truncateText(args.body, 600)}"${helpNote}${clinicalNote(forum.forum.slug)}`,
      details: { forumId: forum.forum.id, forumName: forum.forum.name, forumSlug: forum.forum.slug, skillIds: skills.map((skill) => skill.id) },
    };
  },
  async commit(args, ctx, prepared) {
    const { user } = ctx.member;
    const slug = prepared.details.forumSlug as string;
    try {
      const thread = await createForumThread(
        prepared.details.forumId as string,
        user.id,
        {
          title: args.title,
          body: args.body,
          deidentificationConfirmed: slug === CLINICAL_DISCUSSIONS_SLUG,
          visibility: ForumThreadVisibility.community,
          invitedUserIds: [],
          categoryIds: args.topicIds ?? [],
          isHelpRequest: args.askingForHelp === true,
          skillIds: (prepared.details.skillIds as string[] | undefined) ?? [],
        },
        isPrivileged(user),
      );
      await enqueueForumThreadIndexSync(thread.id);
      const url = `${ctx.siteUrl}/forums/${slug}/${thread.id}`;
      return { result: { threadId: thread.id, url }, text: `Thread posted in ${prepared.details.forumName}: ${url}`, target: { type: "ForumThread", id: thread.id } };
    } catch (error) {
      rethrow(error);
    }
  },
});

export const replyToThreadTool = defineWriteTool({
  name: "forum_reply",
  permission: "member",
  title: "Reply in a NASIHA forum thread",
  description: "Posts a reply in a thread you can see — to the thread, or to a specific post (replyToPostId from forum_get_thread).",
  inputSchema: z.object({
    threadId: z.string().min(1).max(64),
    body: postBody,
    replyToPostId: z.string().min(1).max(64).optional(),
    ...confirmationInput,
  }),
  async prepare(args, ctx) {
    const found = await visibleThread(args.threadId, ctx);
    if (!found) throw notFound();
    const posts = flatten(found.detail.posts);
    if (args.replyToPostId && !posts.some((post) => post.id === args.replyToPostId && !post.removed)) {
      throw new McpToolError("That post isn't in this thread (or was removed).");
    }
    const replyTo = args.replyToPostId ? posts.find((post) => post.id === args.replyToPostId) : null;
    return {
      preview: `Reply in "${found.detail.title}" (${found.detail.forum.name})${replyTo ? ` to ${replyTo.author ?? "a post"}` : ""}:\n"${truncateText(args.body, 600)}"${clinicalNote(found.slug)}`,
      details: { threadId: found.detail.id, forumSlug: found.slug, title: found.detail.title },
      target: { type: "ForumThread", id: found.detail.id },
    };
  },
  async commit(args, ctx, prepared) {
    try {
      const post = await postAndIndex(prepared.details.threadId as string, ctx, args.body, args.replyToPostId ?? null, prepared.details.forumSlug as string);
      const url = `${ctx.siteUrl}/forums/${prepared.details.forumSlug}/${prepared.details.threadId}`;
      return { result: { postId: post.id, threadId: prepared.details.threadId, url }, text: `Reply posted in "${prepared.details.title}".`, target: { type: "ForumPost", id: post.id } };
    } catch (error) {
      rethrow(error);
    }
  },
});

export const createCommentTool = defineWriteTool({
  name: "comment_create",
  permission: "member",
  title: "Comment on a NASIHA item",
  description: `Comments on a Library item (including blog posts), an event, or a From the Web article you can see (itemType: ${COMMENTABLE_ITEM_TYPES.join(", ")}), starting its discussion if needed. For peer-review feedback use the peer review tools.`,
  inputSchema: z.object({
    itemType: z.enum(COMMENTABLE_ITEM_TYPES),
    itemId: z.string().min(1).max(120),
    body: postBody,
    replyToPostId: z.string().min(1).max(64).optional(),
    ...confirmationInput,
  }),
  async prepare(args, ctx) {
    const item = await resolveItem(args.itemType, args.itemId, ctx);
    if (args.replyToPostId) {
      if (!item.threadId) throw new McpToolError("There's no discussion on that item yet, so there's nothing to reply to.");
      const exists = await db.forumPost.findFirst({ where: { id: args.replyToPostId, threadId: item.threadId }, select: { id: true } });
      if (!exists) throw new McpToolError("That comment isn't on this item.");
    }
    return {
      preview: `Comment on "${item.title}"${item.threadId ? "" : " (this starts its discussion)"}:\n"${truncateText(args.body, 600)}"`,
      details: { title: item.title, url: item.url, existingThreadId: item.threadId },
    };
  },
  async commit(args, ctx, prepared) {
    const { user } = ctx.member;
    try {
      let threadId = prepared.details.existingThreadId as string | null;
      if (!threadId) {
        if (args.itemType === "library_item") ({ threadId } = await startKnowledgeItemDiscussion(args.itemId, user));
        else if (args.itemType === "event") ({ threadId } = await startEventDiscussion(args.itemId.split("::")[0], user.id));
        else ({ threadId } = await startCuratedArticleDiscussion(args.itemId, user.id));
      }
      const slug = (await threadForumSlug(threadId!)) ?? "";
      const post = await postAndIndex(threadId!, ctx, args.body, args.replyToPostId ?? null, slug);
      const url = args.itemType === "web_article" ? `${ctx.siteUrl}/forums/${slug}/${threadId}` : (prepared.details.url as string);
      return {
        result: { postId: post.id, threadId, url },
        text: `Comment posted on "${prepared.details.title}".`,
        target: { type: "ForumPost", id: post.id },
      };
    } catch (error) {
      rethrow(error);
    }
  },
});
