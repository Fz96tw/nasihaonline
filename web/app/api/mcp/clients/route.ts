import { NextResponse } from "next/server";
import { AuthError, authErrorResponse, requireUser } from "@/lib/auth";
import { listClientGrants } from "@/lib/mcp/grants-server";

/**
 * GET /api/mcp/clients — the signed-in member's connected AI apps (MCP OAuth
 * clients), for Settings → Connected AI apps (docs/mcp-design.md §7.3).
 */
export async function GET() {
  let user;
  try {
    user = await requireUser();
  } catch (error) {
    if (error instanceof AuthError) return authErrorResponse(error);
    throw error;
  }

  return NextResponse.json({ clients: await listClientGrants(user.id) });
}
