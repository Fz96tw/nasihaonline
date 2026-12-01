// No "server-only" guard: scripts/worker.ts imports this (same reason as
// lib/db.ts). McpCallLog retention (docs/mcp-design.md §7.3): rows older than
// 90 days are deleted by a daily sweep in the worker.
import { db } from "@/lib/db";

export const MCP_CALL_LOG_RETENTION_DAYS = 90;

export async function pruneOldMcpCallLogs(now = new Date()): Promise<number> {
  const cutoff = new Date(now.getTime() - MCP_CALL_LOG_RETENTION_DAYS * 86_400_000);
  const { count } = await db.mcpCallLog.deleteMany({ where: { createdAt: { lt: cutoff } } });
  return count;
}
