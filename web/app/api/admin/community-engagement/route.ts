import { NextResponse } from "next/server";
import { z } from "zod";
import { AuthError, authErrorResponse, requireRole } from "@/lib/auth";
import { recordAdminAction } from "@/lib/audit-server";
import { db } from "@/lib/db";
import { Role } from "@/lib/generated/prisma/enums";

const bodySchema = z.object({ helpButtonsLaunched: z.boolean() });

/**
 * PATCH /api/admin/community-engagement — starts (now) or stops the Your
 * Nasiha "New: Need help / Can help" launch tile (SiteSettings.
 * helpButtonsLaunchedAt, PRD §4.19). The tile runs for 60 days from the
 * launch time, so the window starts when an admin switches it on, not when
 * the code ships. Logged to the admin Activity Log.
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
  if (!parsed.success) return NextResponse.json({ error: "Expected { helpButtonsLaunched: boolean }" }, { status: 400 });

  const helpButtonsLaunchedAt = parsed.data.helpButtonsLaunched ? new Date() : null;
  await db.$transaction(async (tx) => {
    await tx.siteSettings.upsert({
      where: { id: 1 },
      create: { id: 1, helpButtonsLaunchedAt },
      update: { helpButtonsLaunchedAt },
    });
    await recordAdminAction(
      {
        actorId: admin.id,
        action: helpButtonsLaunchedAt ? "engagement.launch_tile_started" : "engagement.launch_tile_stopped",
        entityType: "SiteSettings",
        entityId: "1",
      },
      tx,
    );
  });
  return NextResponse.json({ helpButtonsLaunchedAt: helpButtonsLaunchedAt?.toISOString() ?? null });
}
