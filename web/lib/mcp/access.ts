// Who may use the NASIHA MCP server (docs/mcp-design.md §3.4, §5.4) and with
// which permission levels (§4). Pure — the caller loads the user, the
// client grant and the kill switch, so every rule here is unit-testable.

export type McpRole = "guest" | "applicant" | "member" | "moderator" | "admin";

export type McpUserFacts = {
  id: string;
  role: McpRole;
  suspended: boolean;
};

export type McpGrantFacts = {
  revokedAt: Date | null;
} | null;

/** §4 permission levels. `self` is `member` restricted to the caller's own data. */
export type McpPermission = "member" | "self" | "steward" | "admin";

export type McpAccessDecision =
  | { ok: true; permissions: McpPermission[] }
  | { ok: false; status: 403; reason: McpDenyReason; message: string };

export type McpDenyReason = "no_account" | "suspended" | "not_member" | "client_revoked" | "disabled";

const MEMBER_ROLES: ReadonlySet<McpRole> = new Set<McpRole>(["member", "moderator", "admin"]);

export function permissionsForRole(role: McpRole): McpPermission[] {
  if (!MEMBER_ROLES.has(role)) return [];
  const permissions: McpPermission[] = ["member", "self"];
  // Library Stewards are the moderator role (same gate as the web review queue).
  if (role === "moderator" || role === "admin") permissions.push("steward");
  if (role === "admin") permissions.push("admin");
  return permissions;
}

/**
 * Order matters: the kill switch first (it's site-wide, and says nothing about
 * the caller), then account checks, then this client's grant. Every denial is
 * a 403, not a 401: the token itself is valid, and a 401 would only send the
 * client round the OAuth flow again in a loop. A missing local User row is a
 * denial too — the flow never creates accounts, so a Clerk identity with no
 * NASIHA member record behind it simply can't use MCP.
 */
export function decideMcpAccess(input: {
  mcpEnabled: boolean;
  user: McpUserFacts | null;
  grant: McpGrantFacts;
}): McpAccessDecision {
  if (!input.mcpEnabled) {
    return { ok: false, status: 403, reason: "disabled", message: "AI assistant access to NASIHA is currently turned off." };
  }
  if (!input.user) {
    return { ok: false, status: 403, reason: "no_account", message: "This account isn't a NASIHA member account." };
  }
  if (input.user.suspended) {
    return { ok: false, status: 403, reason: "suspended", message: "This NASIHA account is suspended." };
  }
  if (!MEMBER_ROLES.has(input.user.role)) {
    return { ok: false, status: 403, reason: "not_member", message: "Only approved NASIHA members can connect an AI assistant." };
  }
  if (input.grant?.revokedAt) {
    return {
      ok: false,
      status: 403,
      reason: "client_revoked",
      message: "You disconnected this app in NASIHA Settings → Connected AI apps. Allow it again there to reconnect.",
    };
  }
  return { ok: true, permissions: permissionsForRole(input.user.role) };
}
