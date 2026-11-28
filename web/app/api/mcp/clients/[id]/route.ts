import { NextResponse } from "next/server";
import { z } from "zod";
import { AuthError, authErrorResponse, requireUser } from "@/lib/auth";
import { setClientGrantRevoked } from "@/lib/mcp/grants-server";

const bodySchema = z.object({ revoked: z.boolean() });

/**
 * PATCH /api/mcp/clients/[id] — `{ revoked: true }` disconnects one of the
 * member's AI apps (its next /mcp call is refused); `{ revoked: false }`
 * allows it again. Both are written to the admin Activity Log. Only the
 * member's own grants can be changed; anything else is a 404.
 */
export async function PATCH(request: Request, { params }: { params: { id: string } }) {
  let user;
  try {
    user = await requireUser();
  } catch (error) {
    if (error instanceof AuthError) return authErrorResponse(error);
    throw error;
  }

  const parsed = bodySchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: "Expected { revoked: boolean }" }, { status: 400 });
  }

  const client = await setClientGrantRevoked(user.id, params.id, parsed.data.revoked);
  if (!client) return NextResponse.json({ error: "Not found" }, { status: 404 });
  return NextResponse.json({ client });
}
