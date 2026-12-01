// NASIHA MCP Server configuration (docs/mcp-design.md §3, §8). Pure env
// reads — no db/redis imports — so every value is unit-testable and an
// MCP-only instance of the same image needs nothing beyond these env vars.

export type McpConfig = {
  /** RFC 8707 resource identifier; access tokens must carry it in `aud`. */
  resourceUrl: string;
  /** Clerk Frontend API origin — the OAuth authorization server's issuer. */
  issuer: string;
  /** Where Clerk publishes the keys its OAuth JWT access tokens are signed with. */
  jwksUrl: string;
  /** RFC 9728 protected-resource metadata URL advertised in 401 challenges. */
  resourceMetadataUrl: string;
  /** OAuth scopes every token must carry (§3.2: only `profile`). */
  requiredScopes: string[];
};

export const MCP_REQUIRED_SCOPES = ["profile"];

/**
 * Clerk publishable keys are `pk_(test|live)_<base64("<frontend-api-host>$")>`.
 * The Frontend API host is the OAuth issuer for Clerk's OAuth provider.
 */
export function frontendApiFromPublishableKey(publishableKey: string): string | null {
  const match = /^pk_(?:test|live)_(.+)$/.exec(publishableKey.trim());
  if (!match) return null;
  let decoded: string;
  try {
    decoded = Buffer.from(match[1], "base64").toString("utf8");
  } catch {
    return null;
  }
  const host = decoded.replace(/\$$/, "");
  return /^[a-z0-9.-]+$/i.test(host) ? host : null;
}

function stripTrailingSlash(value: string): string {
  return value.replace(/\/+$/, "");
}

/** Resolves the MCP config from env. Throws if the issuer can't be determined. */
export function getMcpConfig(env: Record<string, string | undefined> = process.env): McpConfig {
  const appUrl = stripTrailingSlash(env.NEXT_PUBLIC_APP_URL || "http://localhost:3000");
  const resourceUrl = stripTrailingSlash(env.MCP_RESOURCE_URL || `${appUrl}/mcp`);

  let issuer = env.MCP_OAUTH_ISSUER ? stripTrailingSlash(env.MCP_OAUTH_ISSUER) : "";
  if (!issuer) {
    const host = frontendApiFromPublishableKey(env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY ?? "");
    if (!host) {
      throw new Error("MCP: set MCP_OAUTH_ISSUER or a valid NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY");
    }
    issuer = `https://${host}`;
  }

  const resource = new URL(resourceUrl);
  return {
    resourceUrl,
    issuer,
    jwksUrl: env.MCP_OAUTH_JWKS_URL || `${issuer}/.well-known/jwks.json`,
    // RFC 9728 §3.1: insert the well-known segment before the resource path.
    resourceMetadataUrl: `${resource.origin}/.well-known/oauth-protected-resource${resource.pathname === "/" ? "" : resource.pathname}`,
    requiredScopes: MCP_REQUIRED_SCOPES,
  };
}

/**
 * Per-instance on/off switch (objective 3). Unset = on; "0"/"false"/"off" = the
 * /mcp and MCP .well-known routes answer 404 on this instance.
 */
export function isMcpRouteEnabled(env: Record<string, string | undefined> = process.env): boolean {
  const value = (env.MCP_ENABLED ?? "").trim().toLowerCase();
  return !["0", "false", "off", "no"].includes(value);
}

/** The RFC 9728 protected-resource metadata document for /mcp. */
export function protectedResourceMetadata(config: McpConfig) {
  return {
    resource: config.resourceUrl,
    authorization_servers: [config.issuer],
    scopes_supported: config.requiredScopes,
    bearer_methods_supported: ["header"],
    resource_name: "NASIHA",
  };
}
