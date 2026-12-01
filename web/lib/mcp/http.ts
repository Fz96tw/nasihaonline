// Shared HTTP helpers for /mcp and its OAuth metadata routes
// (docs/mcp-design.md §8, rule 7). Pure — no db/redis imports.

/** Request headers browser-based MCP clients send under spec 2026-07-28 (plus 2025-era ones). */
const ALLOWED_HEADERS = [
  "Authorization",
  "Content-Type",
  "Accept",
  "Mcp-Method",
  "Mcp-Name",
  "MCP-Protocol-Version",
  "Mcp-Session-Id",
  "Last-Event-ID",
].join(", ");

export function corsHeaders(methods = "GET, POST, OPTIONS"): Record<string, string> {
  return {
    // Bearer-token auth only (no cookies), so a wildcard origin is safe.
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": methods,
    "Access-Control-Allow-Headers": ALLOWED_HEADERS,
    "Access-Control-Expose-Headers": "WWW-Authenticate, Mcp-Session-Id, MCP-Protocol-Version",
    "Access-Control-Max-Age": "86400",
  };
}

export function withCors(response: Response, methods?: string): Response {
  const headers = new Headers(response.headers);
  for (const [key, value] of Object.entries(corsHeaders(methods))) headers.set(key, value);
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}

export function preflight(methods?: string): Response {
  return new Response(null, { status: 204, headers: corsHeaders(methods) });
}

export function notFound(): Response {
  return new Response("Not Found", { status: 404 });
}

export function json(body: unknown, init: { status?: number; headers?: Record<string, string> } = {}): Response {
  return new Response(JSON.stringify(body), {
    status: init.status ?? 200,
    headers: { "Content-Type": "application/json", ...init.headers },
  });
}
