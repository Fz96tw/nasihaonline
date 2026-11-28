// Relay of Clerk's OAuth authorization-server metadata (RFC 8414) on our own
// origin, for older MCP clients that look for it on the resource server
// instead of following `authorization_servers` from the protected-resource
// metadata (docs/mcp-design.md §3.3). Clerk includes `registration_endpoint`
// only once Dynamic Client Registration is enabled in the Clerk Dashboard —
// see web/README.md "NASIHA MCP server: Clerk Dashboard setup".
import { getMcpConfig, isMcpRouteEnabled } from "@/lib/mcp/config";
import { json, notFound, preflight, withCors } from "@/lib/mcp/http";

export const dynamic = "force-dynamic";

export async function GET() {
  if (!isMcpRouteEnabled()) return notFound();
  const { issuer } = getMcpConfig();
  try {
    const upstream = await fetch(`${issuer}/.well-known/oauth-authorization-server`, {
      headers: { Accept: "application/json" },
      next: { revalidate: 3600 },
    });
    if (!upstream.ok) {
      return withCors(json({ error: "authorization_server_unavailable" }, { status: 502 }), "GET, OPTIONS");
    }
    const metadata = await upstream.json();
    return withCors(json(metadata, { headers: { "Cache-Control": "public, max-age=3600" } }), "GET, OPTIONS");
  } catch {
    return withCors(json({ error: "authorization_server_unavailable" }, { status: 502 }), "GET, OPTIONS");
  }
}

export function OPTIONS() {
  return preflight("GET, OPTIONS");
}
