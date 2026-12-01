// Usage summary for /admin/ai-assistants (objective 10). Pure aggregation
// over grouped McpCallLog counts so it's unit-tested without a database;
// usage-server.ts supplies the rows.

export type ToolOutcomeCount = { tool: string; outcome: string; count: number };

export type McpUsageSummary = {
  windowDays: number;
  connectedMembers: number;
  activeMembers: number;
  totalCalls: number;
  /** Server-side failures only ("error"); refusals and limits are reported separately. */
  errorRate: number;
  refusedRate: number;
  rateLimitedRate: number;
  tools: { tool: string; calls: number; errors: number; refused: number; rateLimited: number; pendingConfirmation: number }[];
};

const REFUSED = new Set(["denied", "invalid"]);

export function summarizeMcpUsage(input: {
  windowDays: number;
  connectedMembers: number;
  activeMembers: number;
  counts: ToolOutcomeCount[];
}): McpUsageSummary {
  const byTool = new Map<string, McpUsageSummary["tools"][number]>();
  let total = 0;
  let errors = 0;
  let refused = 0;
  let limited = 0;
  for (const row of input.counts) {
    const entry = byTool.get(row.tool) ?? { tool: row.tool, calls: 0, errors: 0, refused: 0, rateLimited: 0, pendingConfirmation: 0 };
    entry.calls += row.count;
    total += row.count;
    if (row.outcome === "error") {
      entry.errors += row.count;
      errors += row.count;
    } else if (REFUSED.has(row.outcome)) {
      entry.refused += row.count;
      refused += row.count;
    } else if (row.outcome === "rate_limited") {
      entry.rateLimited += row.count;
      limited += row.count;
    } else if (row.outcome === "needs_confirmation") {
      entry.pendingConfirmation += row.count;
    }
    byTool.set(row.tool, entry);
  }
  const rate = (value: number) => (total === 0 ? 0 : value / total);
  return {
    windowDays: input.windowDays,
    connectedMembers: input.connectedMembers,
    activeMembers: input.activeMembers,
    totalCalls: total,
    errorRate: rate(errors),
    refusedRate: rate(refused),
    rateLimitedRate: rate(limited),
    tools: Array.from(byTool.values()).sort((a, b) => b.calls - a.calls || a.tool.localeCompare(b.tool)),
  };
}
