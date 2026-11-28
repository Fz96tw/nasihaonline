import { NextResponse } from "next/server";
import { z } from "zod";
import { AuthError, authErrorResponse, requireRole } from "@/lib/auth";
import { recordAdminAction } from "@/lib/audit-server";
import { db } from "@/lib/db";
import { Role } from "@/lib/generated/prisma/enums";

const bodySchema = z.object({ mcpEnabled: z.boolean() });

/**
 * PATCH /api/admin/ai-assistants — the site-wide switch for members' AI
 * assistant (MCP) access (SiteSettings.mcpEnabled, docs/mcp-design.md §5.4).
 * Off refuses every /mcp call immediately; members' connections stay in
 * place for when it's turned back on. Logged to the admin Activity Log.
 */
export async function PATCH(request: Request) {
  let admin;
  try {
    admin = await requireRole([Role.admin]);
  } catch (error) {
    if (error instanceof AuthError) return authErrorResponse(error);
    throw error;
  }

  const parsed = bodySchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Expected { mcpEnabled: boolean }" }, { status: 400 });

  await db.$transaction(async (tx) => {
    await tx.siteSettings.upsert({
      where: { id: 1 },
      create: { id: 1, mcpEnabled: parsed.data.mcpEnabled },
      update: { mcpEnabled: parsed.data.mcpEnabled },
    });
    await recordAdminAction(
      {
        actorId: admin.id,
        action: parsed.data.mcpEnabled ? "mcp.enabled" : "mcp.disabled",
        entityType: "SiteSettings",
        entityId: "1",
      },
      tx,
    );
  });
  return NextResponse.json({ mcpEnabled: parsed.data.mcpEnabled });
}
