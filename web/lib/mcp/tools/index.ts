import "server-only";
import type { McpToolDefinition } from "@/lib/mcp/tool";
import { whoamiTool } from "@/lib/mcp/tools/whoami";

/**
 * Every NASIHA MCP tool, in the fixed order `tools/list` returns them
 * (docs/mcp-design.md §4). Add new tools here.
 */
export const MCP_TOOLS: McpToolDefinition[] = [whoamiTool as unknown as McpToolDefinition];
