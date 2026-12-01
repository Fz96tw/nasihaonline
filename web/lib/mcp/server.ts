import "server-only";
import { McpServer, createMcpHandler } from "@modelcontextprotocol/server";
import { db } from "@/lib/db";
import { EDUCATIONAL_DISCLAIMER } from "@/lib/legal";
import { rateLimit } from "@/lib/rate-limit";
import { SITE_URL } from "@/lib/site";
import type { McpMember } from "@/lib/mcp/authenticate-server";
import { runTool, type RunnerDeps } from "@/lib/mcp/runner";
import type { McpToolDefinition } from "@/lib/mcp/tool";
import { MCP_TOOLS } from "@/lib/mcp/tools";

// Builds one McpServer per request for the acting member (spec 2026-07-28 is
// stateless; createMcpHandler calls the factory per request). The member
// travels in AuthInfo.extra — set by app/mcp/route.ts after authentication.

export const MCP_SERVER_INFO = { name: "nasiha", title: "NASIHA", version: "1.0.0" };

export const MCP_INSTRUCTIONS = [
  "NASIHA is a members-only knowledge-sharing and expert-networking community.",
  "Every tool acts as the signed-in member and only returns what that member can see on nasihaforyou.org.",
  "Each result includes a `url` to the item on the site — share it so the member can open it.",
  "Write tools use two steps: the first call returns a preview and a confirmationToken; show the preview to the member and only call again with the token after they explicitly agree.",
  "Never include identifiable patient or client details in anything you write to NASIHA.",
  EDUCATIONAL_DISCLAIMER,
].join("\n");

export const runnerDeps: RunnerDeps = {
  rateLimit: (rule) => rateLimit(rule.key, { limit: rule.limit, windowSeconds: rule.windowSeconds }),
  log: async (entry) => {
    await db.mcpCallLog.create({ data: entry });
  },
};

/** Tools this member may call (whoami lists these). */
export function permittedToolNames(member: McpMember, tools: McpToolDefinition[] = MCP_TOOLS): string[] {
  return tools.filter((tool) => member.permissions.includes(tool.permission)).map((tool) => tool.name);
}

export function buildMcpServer(member: McpMember, options: { deps?: RunnerDeps; tools?: McpToolDefinition[] } = {}) {
  const tools = options.tools ?? MCP_TOOLS;
  const deps = options.deps ?? runnerDeps;
  const server = new McpServer(MCP_SERVER_INFO, { instructions: MCP_INSTRUCTIONS });
  const ctx = { member, permittedTools: permittedToolNames(member, tools), siteUrl: SITE_URL.replace(/\/+$/, "") };
  const callCtx = { userId: member.user.id, clientId: member.clientId, permissions: member.permissions };

  // Tools are listed in a fixed order (spec SHOULD). Member-level tools are
  // listed to everyone (a refused call gets a clear message from the
  // runner); admin/Steward tools are disabled — hidden from tools/list and
  // refused if called — for members without that role (objective 9). The
  // role is re-read from Postgres on every request, so this tracks role
  // changes immediately.
  for (const tool of tools) {
    const registered = server.registerTool(
      tool.name,
      {
        title: tool.title,
        description: tool.description,
        inputSchema: tool.inputSchema,
        ...(tool.outputSchema ? { outputSchema: tool.outputSchema } : {}),
        annotations: tool.annotations,
      },
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (async (args: any) => runTool(tool, callCtx, () => tool.handler(args, ctx), deps)) as never,
    );
    const roleGated = tool.permission === "admin" || tool.permission === "steward";
    if (roleGated && !member.permissions.includes(tool.permission)) registered.disable();
  }
  return server;
}

/** The web-standard handler `/mcp` delegates to (modern 2026-07-28 + stateless 2025 fallback). */
export const mcpHttpHandler = createMcpHandler(
  ({ authInfo }) => {
    const member = authInfo?.extra?.member as McpMember | undefined;
    if (!member) throw new Error("MCP request reached the server without an authenticated member");
    return buildMcpServer(member);
  },
  {
    legacy: "stateless",
    responseMode: "auto",
    maxRequestBodySize: 1024 * 1024,
    onerror: (error) => console.error("[mcp]", error.message),
  },
);
