// The NASIHA MCP server endpoint (docs/mcp-design.md, objective 3):
// Streamable HTTP, stateless, Bearer-token auth via Clerk OAuth. Everything
// MCP-specific lives in lib/mcp/**; this file only wires HTTP to it.
import { authenticateMcpRequest } from "@/lib/mcp/authenticate-server";
import { getMcpConfig, isMcpRouteEnabled } from "@/lib/mcp/config";
import { json, notFound, preflight, withCors } from "@/lib/mcp/http";
import { unauthenticatedRule } from "@/lib/mcp/limits";
import { mcpHttpHandler } from "@/lib/mcp/server";
import { clientIp, rateLimit } from "@/lib/rate-limit";

export const dynamic = "force-dynamic";
// Streamed (SSE) tool responses can outlive the default; keep in step with
// the proxy's read timeout (vps/nginx/mcp-location.conf).
export const maxDuration = 300;

const METHODS = "GET, POST, DELETE, OPTIONS";
const MAX_BODY_BYTES = 1024 * 1024;

/** Best-effort MCP client name: 2026-07-28 `_meta` clientInfo, or a 2025 `initialize`'s clientInfo. */
async function readClientName(request: Request): Promise<string | null> {
  if (request.method !== "POST") return null;
  try {
    const body = (await request.clone().json()) as { params?: Record<string, unknown> } | unknown[];
    const message = Array.isArray(body) ? body[0] : body;
    const params = (message as { params?: Record<string, unknown> } | undefined)?.params;
    const meta = params?._meta as Record<string, { name?: unknown }> | undefined;
    const info = meta?.["io.modelcontextprotocol/clientInfo"] ?? (params?.clientInfo as { name?: unknown } | undefined);
    return typeof info?.name === "string" ? info.name : null;
  } catch {
    return null;
  }
}

async function handle(request: Request): Promise<Response> {
  if (!isMcpRouteEnabled()) return notFound();

  const length = Number(request.headers.get("content-length") ?? "0");
  if (length > MAX_BODY_BYTES) {
    return withCors(json({ error: "payload_too_large" }, { status: 413 }), METHODS);
  }

  const clientName = await readClientName(request);
  const auth = await authenticateMcpRequest(request, { clientName, config: getMcpConfig() });
  if (!auth.ok) {
    if (auth.response.status === 401) {
      // Throttle unauthenticated probing per IP (§7.2) — but still answer the
      // first ones with the challenge clients need to discover OAuth.
      const limited = await rateLimit(unauthenticatedRule(clientIp(request)).key, {
        limit: unauthenticatedRule("").limit,
        windowSeconds: unauthenticatedRule("").windowSeconds,
      });
      if (!limited.success) {
        return withCors(json({ error: "rate_limited" }, { status: 429, headers: { "Retry-After": "60" } }), METHODS);
      }
    }
    return withCors(auth.response, METHODS);
  }

  const { member } = auth;
  const response = await mcpHttpHandler.fetch(request, {
    authInfo: {
      token: member.token,
      clientId: member.clientId,
      scopes: member.scopes,
      expiresAt: member.expiresAt,
      resource: new URL(getMcpConfig().resourceUrl),
      extra: { member },
    },
  });
  const headers = new Headers(response.headers);
  // Tell nginx not to buffer streamed (SSE) responses.
  headers.set("X-Accel-Buffering", "no");
  return withCors(new Response(response.body, { status: response.status, headers }), METHODS);
}

export const GET = handle;
export const POST = handle;
export const DELETE = handle;

export function OPTIONS() {
  return preflight(METHODS);
}
