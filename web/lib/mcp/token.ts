// Verifies Clerk-issued OAuth access tokens for /mcp (docs/mcp-design.md §3.3,
// option B): JWT signature against Clerk's JWKS, issuer, expiry, audience =
// our resource URL, and required scopes. Fails closed — an opaque (non-JWT)
// token, or a JWT without our audience, is rejected, because without the
// audience check any OAuth token our Clerk instance ever issued would pass.
//
// No db/redis imports, so it's unit-tested with a locally generated key set.
import { createRemoteJWKSet, errors as joseErrors, jwtVerify, type JWTPayload, type JWTVerifyGetKey } from "jose";

export type VerifiedAccessToken = {
  /** Clerk user ID (`sub`). */
  clerkUserId: string;
  /** OAuth client_id the token was issued to. */
  clientId: string;
  scopes: string[];
  /** Seconds since epoch. */
  expiresAt: number;
};

export type TokenFailure = {
  ok: false;
  /** RFC 6750 error code for the WWW-Authenticate header. */
  error: "invalid_token" | "insufficient_scope";
  description: string;
};

export type TokenResult = ({ ok: true } & VerifiedAccessToken) | TokenFailure;

export type VerifyOptions = {
  issuer: string;
  audience: string;
  requiredScopes: string[];
  keys: JWTVerifyGetKey;
  /** Allowed clock skew in seconds. */
  clockToleranceSeconds?: number;
};

const remoteKeySets = new Map<string, JWTVerifyGetKey>();

/**
 * jose caches fetched keys inside the returned function (with its own
 * cooldown/refresh). That cache is a pure performance cache of public keys,
 * not request or user state, so it's safe on any number of instances.
 */
export function remoteKeys(jwksUrl: string): JWTVerifyGetKey {
  let keys = remoteKeySets.get(jwksUrl);
  if (!keys) {
    keys = createRemoteJWKSet(new URL(jwksUrl));
    remoteKeySets.set(jwksUrl, keys);
  }
  return keys;
}

export function readBearerToken(authorization: string | null): string | null {
  if (!authorization) return null;
  const match = /^Bearer\s+([A-Za-z0-9\-._~+/]+=*)\s*$/i.exec(authorization);
  return match ? match[1] : null;
}

function scopesOf(payload: JWTPayload): string[] {
  const scope = payload.scope ?? payload.scp;
  if (typeof scope === "string") return scope.split(/\s+/).filter(Boolean);
  if (Array.isArray(scope)) return scope.filter((value): value is string => typeof value === "string");
  return [];
}

function clientIdOf(payload: JWTPayload): string | null {
  for (const claim of ["client_id", "azp", "cid"]) {
    const value = payload[claim];
    if (typeof value === "string" && value) return value;
  }
  return null;
}

/** Audience values compare with any trailing slash ignored. */
function normalizeAudience(value: string): string {
  return value.replace(/\/+$/, "");
}

export async function verifyAccessToken(token: string, options: VerifyOptions): Promise<TokenResult> {
  if (token.split(".").length !== 3) {
    return { ok: false, error: "invalid_token", description: "Access token must be a JWT" };
  }

  let payload: JWTPayload;
  try {
    ({ payload } = await jwtVerify(token, options.keys, {
      issuer: options.issuer,
      clockTolerance: options.clockToleranceSeconds ?? 5,
      requiredClaims: ["sub", "exp", "aud"],
    }));
  } catch (error) {
    const description =
      error instanceof joseErrors.JWTExpired
        ? "Access token expired"
        : error instanceof joseErrors.JWTClaimValidationFailed
          ? `Invalid access token claim: ${error.claim}`
          : "Invalid access token";
    return { ok: false, error: "invalid_token", description };
  }

  const audiences = (Array.isArray(payload.aud) ? payload.aud : [payload.aud]).filter(
    (value): value is string => typeof value === "string",
  );
  if (!audiences.map(normalizeAudience).includes(normalizeAudience(options.audience))) {
    return { ok: false, error: "invalid_token", description: "Access token was not issued for this server" };
  }

  const clientId = clientIdOf(payload);
  if (!clientId) {
    return { ok: false, error: "invalid_token", description: "Access token has no client_id" };
  }

  const scopes = scopesOf(payload);
  const missing = options.requiredScopes.filter((scope) => !scopes.includes(scope));
  if (missing.length > 0) {
    return { ok: false, error: "insufficient_scope", description: `Missing scope: ${missing.join(" ")}` };
  }

  return {
    ok: true,
    clerkUserId: payload.sub as string,
    clientId,
    scopes,
    expiresAt: payload.exp as number,
  };
}

function quote(value: string): string {
  return `"${value.replace(/["\\]/g, "")}"`;
}

/** RFC 6750 + RFC 9728 challenge for a 401/403 from /mcp. */
export function wwwAuthenticate(params: {
  resourceMetadataUrl: string;
  requiredScopes: string[];
  error?: TokenFailure["error"];
  description?: string;
}): string {
  const parts = [`resource_metadata=${quote(params.resourceMetadataUrl)}`];
  if (params.requiredScopes.length > 0) parts.push(`scope=${quote(params.requiredScopes.join(" "))}`);
  if (params.error) parts.push(`error=${quote(params.error)}`);
  if (params.description) parts.push(`error_description=${quote(params.description)}`);
  return `Bearer ${parts.join(", ")}`;
}
