// RFC 9728 protected-resource metadata for the NASIHA MCP server
// (docs/mcp-design.md §3). Served at both this root path and
// /.well-known/oauth-protected-resource/mcp (the path-suffixed form the
// 401 challenge from /mcp advertises), for clients that probe either.
import { getMcpConfig, isMcpRouteEnabled, protectedResourceMetadata } from "@/lib/mcp/config";
import { json, notFound, preflight, withCors } from "@/lib/mcp/http";

export const dynamic = "force-dynamic";

export function GET() {
  if (!isMcpRouteEnabled()) return notFound();
  return withCors(
    json(protectedResourceMetadata(getMcpConfig()), { headers: { "Cache-Control": "public, max-age=3600" } }),
    "GET, OPTIONS",
  );
}

export function OPTIONS() {
  return preflight("GET, OPTIONS");
}
