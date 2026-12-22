import "server-only";
import { db } from "@/lib/db";
import type { Prisma } from "@/lib/generated/prisma/client";
import { recordAdminAction } from "@/lib/audit-server";
import { computeWrapStats } from "@/lib/wrap-stats-server";
import {
  assertWrapFields,
  canViewWrap,
  canViewWrapStats,
  getWrapWith,
  planWrapAction,
  planWrapEdit,
  WrapError,
  type WrapAction,
  type WrapFields,
  type WrapResult,
  type WrapStats,
  type WrapStatsDeps,
  type WrapViewer,
  type WrapWindow,
} from "@/lib/wrap";

export { WrapError };

const ENTITY = "Wrap";

/** The real database behind getWrapWith (lib/wrap.ts). */
export const wrapStatsDeps: WrapStatsDeps = {
  loadWrap: (wrapId) =>
    db.wrap.findUnique({ where: { id: wrapId }, select: { id: true, activityStart: true, activityEnd: true } }),
  async readCache(wrapId, userId) {
    const row = await db.wrapMemberStats.findUnique({ where: { wrapId_userId: { wrapId, userId } } });
    return row ? { stats: row.stats as unknown as WrapStats, computedAt: row.computedAt } : null;
  },
  async writeCache(wrapId, userId, stats, computedAt) {
    await db.wrapMemberStats.createMany({
      data: [{ wrapId, userId, stats: stats as unknown as Prisma.InputJsonValue, computedAt }],
      skipDuplicates: true,
    });
  },
  compute: computeWrapStats,
};

/** A member's stats for a wrap, computed once and then cached. Callers check access first (canViewWrapStats / getWrapForViewer). */
export function getWrap(userId: string, wrapId: string, deps: WrapStatsDeps = wrapStatsDeps): Promise<WrapResult> {
  return getWrapWith(deps, userId, wrapId);
}

async function isPilotMember(wrapId: string, userId: string | undefined): Promise<boolean> {
  if (!userId) return false;
  const row = await db.wrapPilotMember.findUnique({ where: { wrapId_userId: { wrapId, userId } }, select: { wrapId: true } });
  return row !== null;
}

/** The wrap if `viewer` may see it, otherwise null (the same as a wrap that doesn't exist). */
export async function loadWrapForViewer(viewer: WrapViewer, wrapId: string, now = new Date()) {
  if (!viewer) return null;
  const wrap = await db.wrap.findUnique({ where: { id: wrapId } });
  if (!wrap) return null;
  const pilot = wrap.status === "pilot" ? await isPilotMember(wrap.id, viewer.id) : false;
  return canViewWrap(viewer, wrap, { isPilotMember: pilot }, now) ? wrap : null;
}

/**
 * `targetUserId`'s stats for a wrap, for `viewer`: refused (null) unless the
 * viewer may see that wrap and those stats (admins anyone's, members only
 * their own), without computing anything.
 */
export async function getWrapForViewer(
  viewer: WrapViewer,
  wrapId: string,
  targetUserId: string,
  now = new Date(),
): Promise<WrapResult | null> {
  if (!viewer) return null;
  const wrap = await db.wrap.findUnique({ where: { id: wrapId } });
  if (!wrap) return null;
  const pilot = wrap.status === "pilot" ? await isPilotMember(wrap.id, viewer.id) : false;
  if (!canViewWrapStats(viewer, wrap, targetUserId, { isPilotMember: pilot }, now)) return null;
  return getWrap(targetUserId, wrapId);
}

// --- Admin ----------------------------------------------------------------

export function listWraps() {
  return db.wrap.findMany({
    orderBy: { createdAt: "desc" },
    include: { _count: { select: { pilotMembers: true, memberStats: true } } },
  });
}

export function getWrapForAdmin(wrapId: string) {
  return db.wrap.findUnique({
    where: { id: wrapId },
    include: {
      pilotMembers: {
        orderBy: { addedAt: "asc" },
        include: { user: { select: { id: true, name: true, profile: { select: { avatarUrl: true } } } } },
      },
      _count: { select: { memberStats: true } },
    },
  });
}

async function requireWrap(tx: Prisma.TransactionClient, wrapId: string) {
  const wrap = await tx.wrap.findUnique({ where: { id: wrapId } });
  if (!wrap) throw new WrapError("Wrap not found.", 404);
  return wrap;
}

export async function createWrap(adminId: string, fields: WrapFields) {
  assertWrapFields(fields);
  return db.$transaction(async (tx) => {
    const wrap = await tx.wrap.create({ data: { ...fields, status: "draft", createdById: adminId } });
    await recordAdminAction(
      { actorId: adminId, action: "wrap.create", entityType: ENTITY, entityId: wrap.id, metadata: { title: wrap.title } },
      tx,
    );
    return wrap;
  });
}

export async function updateWrap(adminId: string, wrapId: string, fields: WrapFields) {
  return db.$transaction(async (tx) => {
    const wrap = await requireWrap(tx, wrapId);
    const { clearCache } = planWrapEdit(wrap, fields);
    const updated = await tx.wrap.update({ where: { id: wrapId }, data: fields });
    if (clearCache) await tx.wrapMemberStats.deleteMany({ where: { wrapId } });
    await recordAdminAction(
      { actorId: adminId, action: "wrap.update", entityType: ENTITY, entityId: wrapId, metadata: { clearedStats: clearCache } },
      tx,
    );
    return updated;
  });
}

/**
 * Runs a lifecycle action: Start pilot (with `memberIds`, which replace the
 * pilot list), Launch to everyone / Relaunch, End now, or Withdraw. Rules
 * are in planWrapAction; a refused action changes nothing.
 */
export async function runWrapAction(
  adminId: string,
  wrapId: string,
  action: WrapAction,
  opts: { memberIds?: string[]; now?: Date } = {},
) {
  const now = opts.now ?? new Date();
  return db.$transaction(
    async (tx) => {
      const wrap = await requireWrap(tx, wrapId);
      let memberIds: string[] = [];
      if (action === "pilot") {
        const requested = Array.from(new Set(opts.memberIds ?? []));
        const found = requested.length
          ? await tx.user.findMany({
              where: { id: { in: requested }, suspended: false, role: { in: ["member", "moderator", "admin"] } },
              select: { id: true },
            })
          : [];
        memberIds = found.map((u) => u.id);
      }
      const others: WrapWindow[] =
        action === "launch"
          ? await tx.wrap.findMany({
              where: { id: { not: wrapId }, status: "live" },
              select: { id: true, title: true, status: true, showStart: true, showEnd: true },
            })
          : [];

      const next = planWrapAction(wrap, action, { now, others, pilotMemberCount: memberIds.length });

      const updated = await tx.wrap.update({
        where: { id: wrapId },
        data: {
          status: next.status,
          ...(next.showStart ? { showStart: next.showStart } : {}),
          ...(next.showEnd ? { showEnd: next.showEnd } : {}),
          ...(next.launchedAt ? { launchedAt: next.launchedAt } : {}),
        },
      });
      if (action === "pilot") {
        await tx.wrapPilotMember.deleteMany({ where: { wrapId, userId: { notIn: memberIds } } });
        await tx.wrapPilotMember.createMany({
          data: memberIds.map((userId) => ({ wrapId, userId })),
          skipDuplicates: true,
        });
      }
      if (next.clearCache) await tx.wrapMemberStats.deleteMany({ where: { wrapId } });

      await recordAdminAction(
        {
          actorId: adminId,
          action: action === "launch" && wrap.status === "withdrawn" ? "wrap.relaunch" : `wrap.${action}`,
          entityType: ENTITY,
          entityId: wrapId,
          metadata: { from: wrap.status, to: next.status, ...(action === "pilot" ? { pilotMembers: memberIds.length } : {}) },
        },
        tx,
      );
      return updated;
    },
    // Two admins launching overlapping wraps at once must not both succeed.
    { isolationLevel: "Serializable" },
  );
}
