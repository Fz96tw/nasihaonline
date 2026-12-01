import "server-only";
import { db } from "@/lib/db";
import { touchLastActive } from "@/lib/last-active";
import type { UserModel } from "@/lib/generated/prisma/models/User";
import { decideMcpAccess, type McpPermission } from "@/lib/mcp/access";
import { getMcpConfig, type McpConfig } from "@/lib/mcp/config";
import { getClientGrant, recordClientUse } from "@/lib/mcp/grants-server";
import { readBearerToken, remoteKeys, verifyAccessToken, wwwAuthenticate } from "@/lib/mcp/token";
import { decodeJwt, type JWTVerifyGetKey } from "jose";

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

/**
 * Non-secret facts about a refused token for the server log, so a failed
 * client connection can be diagnosed: its format and (for a JWT) the
 * unverified iss/aud/scope/expiry claims. Never the token or signature.
 */
function describeTokenForLog(token: string, config: McpConfig) {
  if (token.split(".").length !== 3) return { format: "opaque", length: token.length };
  try {
    const claims = decodeJwt(token);
    return {
      format: "jwt",
      iss: claims.iss,
      aud: claims.aud ?? null,
      expectedAud: config.resourceUrl,
      scope: claims.scope ?? claims.scp ?? null,
      exp: claims.exp ? new Date(claims.exp * 1000).toISOString() : null,
    };
  } catch {
    return { format: "malformed" };
  }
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
    console.warn("[mcp] token refused:", verified.description, describeTokenForLog(token, config));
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
    console.warn("[mcp] member refused:", decision.reason, { userId: user?.id ?? null, clientId: verified.clientId });
    return { ok: false, response: jsonError(403, { error: decision.reason, error_description: decision.message }) };
  }

  // AI assistant use counts as activity, same as a website visit: keeps
  // "Last seen" accurate and stops lapsed-member digest emails going to
  // members who use NASIHA through their assistant. Throttled to 5 minutes.
  void touchLastActive(user!);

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
