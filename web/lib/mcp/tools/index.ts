import "server-only";
import type { McpToolDefinition } from "@/lib/mcp/tool";
import { whatsNewTool } from "@/lib/mcp/tools/activity";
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
] as unknown as McpToolDefinition[];
