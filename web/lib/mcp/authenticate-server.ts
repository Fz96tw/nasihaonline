import "server-only";
import { db } from "@/lib/db";
import type { UserModel } from "@/lib/generated/prisma/models/User";
import { decideMcpAccess, type McpPermission } from "@/lib/mcp/access";
import { getMcpConfig, type McpConfig } from "@/lib/mcp/config";
import { getClientGrant, recordClientUse } from "@/lib/mcp/grants-server";
import { readBearerToken, remoteKeys, verifyAccessToken, wwwAuthenticate } from "@/lib/mcp/token";
import type { JWTVerifyGetKey } from "jose";

// The single entry point that turns an incoming /mcp request into an acting
// NASIHA member, or a 401/403 Response (docs/mcp-design.md §3.3–3.4).

export type McpMember = {
  user: UserModel;
  permissions: McpPermission[];
  clientId: string;
  scopes: string[];
  token: string;
  expiresAt: number;
};

export type McpAuthResult = { ok: true; member: McpMember } | { ok: false; response: Response };

export async function isMcpEnabledSiteWide(): Promise<boolean> {
  const settings = await db.siteSettings.findUnique({ where: { id: 1 }, select: { mcpEnabled: true } });
  return settings?.mcpEnabled ?? false;
}

function jsonError(status: number, body: Record<string, unknown>, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", ...headers },
  });
}

export function unauthorizedResponse(
  config: McpConfig,
  error?: "invalid_token" | "insufficient_scope",
  description?: string,
): Response {
  const status = error === "insufficient_scope" ? 403 : 401;
  return jsonError(
    status,
    { error: error ?? "unauthorized", error_description: description ?? "Authorization required" },
    {
      "WWW-Authenticate": wwwAuthenticate({
        resourceMetadataUrl: config.resourceMetadataUrl,
        requiredScopes: config.requiredScopes,
        error,
        description,
      }),
    },
  );
}

export async function authenticateMcpRequest(
  request: Request,
  options: { clientName?: string | null; config?: McpConfig; keys?: JWTVerifyGetKey } = {},
): Promise<McpAuthResult> {
  const config = options.config ?? getMcpConfig();
  const token = readBearerToken(request.headers.get("authorization"));
  if (!token) return { ok: false, response: unauthorizedResponse(config) };

  const verified = await verifyAccessToken(token, {
    issuer: config.issuer,
    audience: config.resourceUrl,
    requiredScopes: config.requiredScopes,
    keys: options.keys ?? remoteKeys(config.jwksUrl),
  });
  if (!verified.ok) {
    return { ok: false, response: unauthorizedResponse(config, verified.error, verified.description) };
  }

  // Never sync/create from Clerk here: only an existing NASIHA member row counts.
  const [mcpEnabled, user] = await Promise.all([
    isMcpEnabledSiteWide(),
    db.user.findUnique({ where: { clerkUserId: verified.clerkUserId } }),
  ]);
  const grant = user ? await getClientGrant(user.id, verified.clientId) : null;

  const decision = decideMcpAccess({ mcpEnabled, user, grant });
  if (!decision.ok) {
    return { ok: false, response: jsonError(403, { error: decision.reason, error_description: decision.message }) };
  }

  await recordClientUse({
    userId: user!.id,
    clientId: verified.clientId,
    clientName: options.clientName,
    existing: grant,
  });

  return {
    ok: true,
    member: {
      user: user!,
      permissions: decision.permissions,
      clientId: verified.clientId,
      scopes: verified.scopes,
      token,
      expiresAt: verified.expiresAt,
    },
  };
}
