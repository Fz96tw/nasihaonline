import "server-only";
import { z } from "zod";
import { truncateText } from "@/lib/curated-article-parse";
import { db } from "@/lib/db";
import type { InboxListItem } from "@/lib/inbox";
import { InboxAccessError, SendMessageError, getInboxList, getThreadForUser, sendMessage } from "@/lib/inbox-server";
import { McpToolError, notFound } from "@/lib/mcp/runner";
import { defineTool } from "@/lib/mcp/tool";
import { page, pageInput, pageOutput } from "@/lib/mcp/tools/common";
import { assertCanUseInbox, resolveRecipient } from "@/lib/mcp/tools/recipient";
import { confirmationInput, defineWriteTool } from "@/lib/mcp/write-tool";

// Inbox tools (objective 6). Reads are the member's own conversations only
// (getInboxList / getThreadForUser enforce it); sends go through the web
// Inbox's sendMessage, so the recipient gets the same notification + email.

const conversationRow = z.object({
  id: z.string(),
  kind: z.enum(["message", "meeting_request", "group_message"]),
  with: z.string(),
  subject: z.string().nullable(),
  snippet: z.string(),
  unread: z.boolean(),
  lastActivityAt: z.string(),
  status: z.string().nullable(),
  url: z.string(),
});

function toRow(item: InboxListItem, siteUrl: string): z.infer<typeof conversationRow> {
  const subject = item.kind === "meeting_request" ? item.topic : item.subject;
  return {
    id: item.id,
    kind: item.kind,
    with: item.kind === "group_message" ? item.participants.map((participant) => participant.name).join(", ") : item.otherPartyName,
    subject: subject ?? null,
    snippet: truncateText("snippet" in item ? (item.snippet ?? "") : "", 200),
    unread: item.unread,
    lastActivityAt: item.lastActivityAt,
    status: item.kind === "meeting_request" ? item.status : null,
    url: `${siteUrl}/inbox?item=${item.id}`,
  };
}

export const listConversationsTool = defineTool({
  name: "inbox_list_conversations",
  kind: "read",
  permission: "self",
  title: "List my NASIHA Inbox conversations",
  description: "Your own Inbox: direct messages, meeting requests and group messages, most recent activity first.",
  inputSchema: z.object({ unreadOnly: z.boolean().optional(), ...pageInput }),
  outputSchema: z.object({ conversations: z.array(conversationRow), ...pageOutput }),
  annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
  async handler(args, ctx) {
    assertCanUseInbox(ctx.member.user);
    const items = await getInboxList(ctx.member.user.id);
    const filtered = args.unreadOnly ? items.filter((item) => item.unread) : items;
    const result = page(filtered, args);
    const conversations = result.items.map((item) => toRow(item, ctx.siteUrl));
    return {
      data: { conversations, nextCursor: result.nextCursor, total: result.total },
      text:
        conversations.length === 0
          ? "No conversations."
          : conversations.map((row) => `${row.unread ? "• " : ""}${row.with}: ${row.subject ?? row.snippet}`).join("\n"),
    };
  },
});

export const getConversationTool = defineTool({
  name: "inbox_get_conversation",
  kind: "read",
  permission: "self",
  title: "Read one of my NASIHA Inbox conversations",
  description: "The messages in one of your own direct-message conversations (id from inbox_list_conversations, kind 'message'). Opening it marks it read, as on the website.",
  inputSchema: z.object({ conversationId: z.string().min(1).max(64) }),
  outputSchema: z.object({
    conversation: z.object({
      id: z.string(),
      subject: z.string().nullable(),
      with: z.object({ id: z.string(), name: z.string() }),
      messages: z.array(z.object({ from: z.string(), mine: z.boolean(), body: z.string(), at: z.string() })),
      url: z.string(),
    }),
  }),
  annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
  async handler(args, ctx) {
    assertCanUseInbox(ctx.member.user);
    let thread;
    try {
      thread = await getThreadForUser(args.conversationId, ctx.member.user.id);
    } catch (error) {
      if (error instanceof InboxAccessError) throw notFound();
      throw error;
    }
    const conversation = {
      id: thread.id,
      subject: thread.subject,
      with: { id: thread.otherPartyId, name: thread.otherPartyName },
      messages: thread.messages.map((message) => ({ from: message.senderName, mine: message.isOwn, body: message.body, at: message.createdAt })),
      url: `${ctx.siteUrl}/inbox?item=${thread.id}`,
    };
    return {
      data: { conversation },
      text: `Conversation with ${thread.otherPartyName}${thread.subject ? ` — "${thread.subject}"` : ""}: ${thread.messages.length} messages.`,
      target: { type: "InboxMessage", id: thread.id },
    };
  },
});

const body = z.string().trim().min(1).max(5000).describe("The message text. Never include identifiable patient or client details.");

export const sendMessageTool = defineWriteTool({
  name: "inbox_send_message",
  permission: "member",
  title: "Send a NASIHA Inbox message to one member",
  description:
    "Starts a new conversation with exactly one NASIHA member, by name or member id. If several members match a name you'll be asked which one. The member sees who it goes to before it's sent.",
  inputSchema: z.object({
    recipient: z.string().trim().min(1).max(120).describe("The member's name, or their id from directory_search_members."),
    subject: z.string().trim().max(200).optional(),
    body,
    ...confirmationInput,
  }),
  async prepare(args, ctx) {
    assertCanUseInbox(ctx.member.user);
    const recipient = await resolveRecipient(ctx.member.user.id, args.recipient);
    return {
      preview: `Send a NASIHA message to ${recipient.name}${recipient.titleSpecialty ? ` (${recipient.titleSpecialty})` : ""}${
        args.subject ? ` with subject "${args.subject}"` : ""
      }:\n"${truncateText(args.body, 600)}"\n${recipient.name} will get a notification and an email.`,
      details: { recipientId: recipient.id, recipientName: recipient.name, subject: args.subject ?? null, bodyLength: args.body.length },
      coldOutreach: recipient.coldOutreach,
      target: { type: "User", id: recipient.id },
    };
  },
  async commit(args, ctx, prepared) {
    const recipientId = prepared.details.recipientId as string;
    try {
      const sent = await sendMessage(ctx.member.user.id, { recipientId, subject: args.subject ?? null, body: args.body, parentId: null });
      return {
        result: { conversationId: sent.threadId, messageId: sent.id, url: `${ctx.siteUrl}/inbox?item=${sent.threadId}` },
        text: `Sent to ${prepared.details.recipientName}.`,
        target: { type: "InboxMessage", id: sent.id },
      };
    } catch (error) {
      if (error instanceof SendMessageError) throw new McpToolError(error.message, error.status === 400 ? "invalid" : "denied");
      throw error;
    }
  },
});

export const replyTool = defineWriteTool({
  name: "inbox_reply",
  permission: "self",
  title: "Reply in one of my NASIHA Inbox conversations",
  description: "Replies in an existing direct-message conversation you're part of (id from inbox_list_conversations).",
  inputSchema: z.object({ conversationId: z.string().min(1).max(64), body, ...confirmationInput }),
  async prepare(args, ctx) {
    assertCanUseInbox(ctx.member.user);
    const userId = ctx.member.user.id;
    const target = await db.inboxMessage.findUnique({
      where: { id: args.conversationId },
      select: { id: true, parentId: true, senderId: true, recipientId: true, subject: true },
    });
    const root = target?.parentId
      ? await db.inboxMessage.findUnique({ where: { id: target.parentId }, select: { id: true, parentId: true, senderId: true, recipientId: true, subject: true } })
      : target;
    if (!root || (root.senderId !== userId && root.recipientId !== userId)) throw notFound();
    const otherId = root.senderId === userId ? root.recipientId : root.senderId;
    const other = await db.user.findUnique({ where: { id: otherId }, select: { name: true, suspended: true } });
    if (!other || other.suspended) throw new McpToolError(`${other?.name ?? "That member"} can't receive messages right now.`, "denied");
    return {
      preview: `Reply to ${other.name ?? "the other member"}${root.subject ? ` in "${root.subject}"` : ""}:\n"${truncateText(args.body, 600)}"`,
      details: { conversationId: root.id, recipientName: other.name, bodyLength: args.body.length },
      target: { type: "InboxMessage", id: root.id },
    };
  },
  async commit(args, ctx, prepared) {
    try {
      const sent = await sendMessage(ctx.member.user.id, { recipientId: null, subject: null, body: args.body, parentId: prepared.details.conversationId as string });
      return {
        result: { conversationId: sent.threadId, messageId: sent.id, url: `${ctx.siteUrl}/inbox?item=${sent.threadId}` },
        text: `Replied to ${prepared.details.recipientName ?? "the conversation"}.`,
        target: { type: "InboxMessage", id: sent.id },
      };
    } catch (error) {
      if (error instanceof SendMessageError) throw new McpToolError(error.message, error.status === 400 ? "invalid" : "denied");
      throw error;
    }
  },
});
