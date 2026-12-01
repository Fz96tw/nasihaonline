import "server-only";
import type { McpToolDefinition } from "@/lib/mcp/tool";
import { whatsNewTool } from "@/lib/mcp/tools/activity";
import { kpiReportTool, moderationItemTool, moderationQueueTool, pendingApplicationsTool } from "@/lib/mcp/tools/admin";
import { addReviewFeedbackTool, getReviewItemTool, listMyReviewsTool } from "@/lib/mcp/tools/review";
import {
  createCommentTool,
  createThreadTool,
  getCommentsTool,
  getThreadTool,
  listForumsTool,
  replyToThreadTool,
  searchThreadsTool,
} from "@/lib/mcp/tools/forums";
import { getConversationTool, listConversationsTool, replyTool, sendMessageTool } from "@/lib/mcp/tools/inbox";
import { createEventDraftTool, libraryDraftTool, logContributionTool, requestMeetingTool, rsvpTool } from "@/lib/mcp/tools/writes";
import { getMemberTool, searchMembersTool } from "@/lib/mcp/tools/directory";
import { getEventTool, listEventsTool } from "@/lib/mcp/tools/events";
import { hoursBalanceTool, hoursLedgerTool } from "@/lib/mcp/tools/hours";
import { getLibraryItemTool, searchLibraryTool } from "@/lib/mcp/tools/library";
import { whoamiTool } from "@/lib/mcp/tools/whoami";

/**
 * Every NASIHA MCP tool, in the fixed order `tools/list` returns them
 * (docs/mcp-design.md §4). Add new tools here.
 */
export const MCP_TOOLS = [
  whoamiTool,
  searchMembersTool,
  getMemberTool,
  searchLibraryTool,
  getLibraryItemTool,
  listEventsTool,
  getEventTool,
  hoursBalanceTool,
  hoursLedgerTool,
  whatsNewTool,
  listConversationsTool,
  getConversationTool,
  sendMessageTool,
  replyTool,
  requestMeetingTool,
  libraryDraftTool,
  rsvpTool,
  createEventDraftTool,
  logContributionTool,
  listForumsTool,
  searchThreadsTool,
  getThreadTool,
  getCommentsTool,
  createThreadTool,
  replyToThreadTool,
  createCommentTool,
  listMyReviewsTool,
  getReviewItemTool,
  addReviewFeedbackTool,
  pendingApplicationsTool,
  moderationQueueTool,
  moderationItemTool,
  kpiReportTool,
] as unknown as McpToolDefinition[];
