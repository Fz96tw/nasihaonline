// Rate limits for the NASIHA MCP server (docs/mcp-design.md §7.2). Constants,
// tuned after launch. Every counter lives in Redis (lib/rate-limit.ts), never
// in process memory, so any number of instances share one budget.

export type LimitRule = { key: string; limit: number; windowSeconds: number };

export const MCP_LIMITS = {
  /** Requests to /mcp that fail authentication, per client IP. */
  unauthenticatedPerIpPerMinute: 30,
  /** All tool calls, per member. */
  callsPerMemberPerMinute: 60,
  callsPerMemberPerDay: 1000,
  /** All tool calls from one OAuth client across every member it serves. */
  callsPerClientPerMinute: 600,
  /** Committed writes (the second step of a confirmed write), per member. */
  writesPerMemberPerHour: 30,
  /** Messages/meeting requests to members with no prior conversation, per member. */
  coldOutreachPerMemberPerDay: 10,
  /** Admin/Steward tools, per member. */
  adminCallsPerMemberPerHour: 120,
} as const;

export type ToolKind = "read" | "write" | "admin";

/** The Redis buckets one tool call is counted against. All must have room. */
export function limitRulesForCall(params: { userId: string; clientId: string; kind: ToolKind }): LimitRule[] {
  const { userId, clientId, kind } = params;
  const rules: LimitRule[] = [
    { key: `mcp:member:${userId}:min`, limit: MCP_LIMITS.callsPerMemberPerMinute, windowSeconds: 60 },
    { key: `mcp:member:${userId}:day`, limit: MCP_LIMITS.callsPerMemberPerDay, windowSeconds: 86_400 },
    { key: `mcp:client:${clientId}:min`, limit: MCP_LIMITS.callsPerClientPerMinute, windowSeconds: 60 },
  ];
  if (kind === "admin") {
    rules.push({ key: `mcp:member:${userId}:admin:hour`, limit: MCP_LIMITS.adminCallsPerMemberPerHour, windowSeconds: 3_600 });
  }
  return rules;
}

export function writeCommitRule(userId: string): LimitRule {
  return { key: `mcp:member:${userId}:writes:hour`, limit: MCP_LIMITS.writesPerMemberPerHour, windowSeconds: 3_600 };
}

export function coldOutreachRule(userId: string): LimitRule {
  return { key: `mcp:member:${userId}:outreach:day`, limit: MCP_LIMITS.coldOutreachPerMemberPerDay, windowSeconds: 86_400 };
}

export function unauthenticatedRule(ip: string): LimitRule {
  return { key: `mcp:ip:${ip}:unauth:min`, limit: MCP_LIMITS.unauthenticatedPerIpPerMinute, windowSeconds: 60 };
}
