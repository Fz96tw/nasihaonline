import type { z } from "zod";
import type { McpMember } from "@/lib/mcp/authenticate-server";
import type { ToolOutput, ToolSpec } from "@/lib/mcp/runner";

// The shape every NASIHA MCP tool is declared with (docs/mcp-design.md §4).
// Tools live in lib/mcp/tools/*, call shared lib/*-server.ts domain helpers
// with the acting member, and never import page or UI code (§8 rule 3).

export type McpToolContext = {
  member: McpMember;
  /** Names of every tool this member may call (for whoami). */
  permittedTools: string[];
  /** Absolute site origin for building item URLs. */
  siteUrl: string;
};

export type ToolAnnotations = {
  readOnlyHint?: boolean;
  destructiveHint?: boolean;
  idempotentHint?: boolean;
  openWorldHint?: boolean;
};

export type McpToolDefinition<Input extends z.ZodObject = z.ZodObject> = ToolSpec & {
  title: string;
  description: string;
  inputSchema: Input;
  outputSchema?: z.ZodType;
  annotations?: ToolAnnotations;
  handler: (args: z.infer<Input>, ctx: McpToolContext) => Promise<ToolOutput>;
};

export function defineTool<Input extends z.ZodObject>(definition: McpToolDefinition<Input>): McpToolDefinition<Input> {
  return definition;
}
