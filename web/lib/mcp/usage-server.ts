import "server-only";
import { db } from "@/lib/db";
import { summarizeMcpUsage, type McpUsageSummary } from "@/lib/mcp/usage";

/** Connected members, active members and calls per tool/outcome over the last `windowDays`. */
export async function getMcpUsage(windowDays = 30): Promise<McpUsageSummary> {
  const since = new Date(Date.now() - windowDays * 86_400_000);
  const [connected, active, grouped] = await Promise.all([
    db.mcpClientGrant.findMany({ where: { revokedAt: null }, select: { userId: true }, distinct: ["userId"] }),
    db.mcpCallLog.findMany({ where: { createdAt: { gte: since } }, select: { userId: true }, distinct: ["userId"] }),
    db.mcpCallLog.groupBy({ by: ["tool", "outcome"], where: { createdAt: { gte: since } }, _count: { _all: true } }),
  ]);
  return summarizeMcpUsage({
    windowDays,
    connectedMembers: connected.length,
    activeMembers: active.length,
    counts: grouped.map((row) => ({ tool: row.tool, outcome: row.outcome, count: row._count._all })),
  });
}
