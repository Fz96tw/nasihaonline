import "server-only";
import { db } from "@/lib/db";
import { recordAdminAction } from "@/lib/audit-server";
import { Prisma } from "@/lib/generated/prisma/client";

// App-side record of which AI assistants (OAuth clients) each member has
// connected — Settings → Connected AI apps (docs/mcp-design.md §7.3,
// objective 2). Clerk exposes no per-user consent list/revoke API, so
// revocation is enforced here, on every /mcp call.

export type McpClientGrantView = {
  id: string;
  clientId: string;
  clientName: string | null;
  firstUsedAt: string;
  lastUsedAt: string;
  revokedAt: string | null;
};

export const MCP_AUDIT_ACTIONS = {
  connected: "mcp.client_connected",
  revoked: "mcp.client_revoked",
  restored: "mcp.client_restored",
} as const;

const ENTITY_TYPE = "McpClientGrant";

/** Only update lastUsedAt this often, so busy assistants don't write a row per call. */
const TOUCH_INTERVAL_MS = 5 * 60 * 1000;

export async function getClientGrant(userId: string, clientId: string) {
  return db.mcpClientGrant.findUnique({ where: { userId_clientId: { userId, clientId } } });
}

function trimClientName(name: string | null | undefined): string | null {
  const trimmed = name?.trim().slice(0, 100);
  return trimmed ? trimmed : null;
}

/**
 * Records a successful call from `clientId` for `userId`. The first call per
 * (member, client) creates the grant and writes `mcp.client_connected` to the
 * admin Activity Log in the same transaction. Callers must have already
 * refused a revoked grant (decideMcpAccess); this never un-revokes.
 */
export async function recordClientUse(params: {
  userId: string;
  clientId: string;
  clientName?: string | null;
  existing?: { id: string; lastUsedAt: Date; clientName: string | null } | null;
}): Promise<void> {
  const clientName = trimClientName(params.clientName);
  const existing = params.existing;

  if (existing) {
    const stale = Date.now() - existing.lastUsedAt.getTime() > TOUCH_INTERVAL_MS;
    const nameChanged = clientName !== null && clientName !== existing.clientName;
    if (stale || nameChanged) {
      await db.mcpClientGrant.update({
        where: { id: existing.id },
        data: { lastUsedAt: new Date(), ...(nameChanged ? { clientName } : {}) },
      });
    }
    return;
  }

  try {
    await db.$transaction(async (tx) => {
      const grant = await tx.mcpClientGrant.create({
        data: { userId: params.userId, clientId: params.clientId, clientName },
      });
      await recordAdminAction(
        {
          actorId: params.userId,
          action: MCP_AUDIT_ACTIONS.connected,
          entityType: ENTITY_TYPE,
          entityId: grant.id,
          metadata: { clientId: params.clientId, clientName },
        },
        tx,
      );
    });
  } catch (error) {
    // Two first calls racing: the other one created the grant (and its log row).
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") return;
    throw error;
  }
}

function toView(grant: {
  id: string;
  clientId: string;
  clientName: string | null;
  firstUsedAt: Date;
  lastUsedAt: Date;
  revokedAt: Date | null;
}): McpClientGrantView {
  return {
    id: grant.id,
    clientId: grant.clientId,
    clientName: grant.clientName,
    firstUsedAt: grant.firstUsedAt.toISOString(),
    lastUsedAt: grant.lastUsedAt.toISOString(),
    revokedAt: grant.revokedAt ? grant.revokedAt.toISOString() : null,
  };
}

export async function listClientGrants(userId: string): Promise<McpClientGrantView[]> {
  const grants = await db.mcpClientGrant.findMany({
    where: { userId },
    orderBy: [{ revokedAt: { sort: "asc", nulls: "first" } }, { lastUsedAt: "desc" }],
  });
  return grants.map(toView);
}

/**
 * Revokes (or restores) one of the member's own grants. Returns null when the
 * grant doesn't exist or belongs to someone else, so callers answer 404
 * without revealing which.
 */
export async function setClientGrantRevoked(
  userId: string,
  grantId: string,
  revoked: boolean,
): Promise<McpClientGrantView | null> {
  return db.$transaction(async (tx) => {
    const grant = await tx.mcpClientGrant.findFirst({ where: { id: grantId, userId } });
    if (!grant) return null;
    if (Boolean(grant.revokedAt) === revoked) return toView(grant);

    const updated = await tx.mcpClientGrant.update({
      where: { id: grant.id },
      data: { revokedAt: revoked ? new Date() : null },
    });
    await recordAdminAction(
      {
        actorId: userId,
        action: revoked ? MCP_AUDIT_ACTIONS.revoked : MCP_AUDIT_ACTIONS.restored,
        entityType: ENTITY_TYPE,
        entityId: grant.id,
        metadata: { clientId: grant.clientId, clientName: grant.clientName },
      },
      tx,
    );
    return toView(updated);
  });
}
