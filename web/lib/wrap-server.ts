import "server-only";
import { db } from "@/lib/db";
import { Prisma } from "@/lib/generated/prisma/client";
import { recordAdminAction } from "@/lib/audit-server";
import { computeCommunityStats, computeWrapStats } from "@/lib/wrap-stats-server";
import { getProfileAvatarUrl } from "@/lib/storage";
import {
  assertWrapFields,
  canViewWrap,
  canViewWrapStats,
  decideWrapView,
  getCommunityWith,
  getWrapWith,
  planWrapAction,
  planWrapEdit,
  selectWrapPrompt,
  wrapCardKey,
  wrapsForActivity,
  assertCardResettable,
  isDismissalActive,
  personalizeCard,
  WrapError,
  WRAP_STATS_VERSION,
  type WrapAction,
  type WrapCommunityDeps,
  type WrapCommunityStats,
  type WrapPrompt,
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
    const data = stats as unknown as Prisma.InputJsonValue;
    // Replace a row from an earlier stats version; a current one another request stored first is kept.
    await db.wrapMemberStats.updateMany({
      where: { wrapId, userId, NOT: { stats: { path: ["version"], equals: WRAP_STATS_VERSION } } },
      data: { stats: data, computedAt },
    });
    await db.wrapMemberStats.createMany({
      data: [{ wrapId, userId, stats: data, computedAt }],
      skipDuplicates: true,
    });
  },
  compute: computeWrapStats,
};

/** The real database behind getCommunityWith (lib/wrap.ts): totals cached on the wrap row. */
export const wrapCommunityDeps: WrapCommunityDeps = {
  loadWrap: (wrapId) =>
    db.wrap.findUnique({
      where: { id: wrapId },
      select: { id: true, activityStart: true, activityEnd: true, communityStats: true, communityComputedAt: true },
    }),
  async writeCache(wrapId, stats, computedAt) {
    // Only fills an empty cache, so totals another request stored first stay.
    await db.wrap.updateMany({
      where: { id: wrapId, communityComputedAt: null },
      data: { communityStats: stats as unknown as Prisma.InputJsonValue, communityComputedAt: computedAt },
    });
  },
  compute: computeCommunityStats,
};

/** A wrap's community totals, computed once and cached; null if they can't be computed right now. */
export function getWrapCommunity(wrapId: string, deps: WrapCommunityDeps = wrapCommunityDeps): Promise<WrapCommunityStats | null> {
  return getCommunityWith(deps, wrapId);
}

/** What clearing a wrap's stats does to its own row: the community totals go too. */
const CLEARED_COMMUNITY = { communityStats: Prisma.DbNull, communityComputedAt: null };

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

export type WrapView =
  | { kind: "signin" }
  | { kind: "not_found" }
  | { kind: "not_ready"; wrap: { id: string; title: string } }
  | {
      kind: "ready";
      wrap: { id: string; title: string; closingMessage: string | null };
      member: { id: string; name: string; avatarUrl: string | null };
      /** Current photos of the stats' top people, by id: looked up on each open, never cached with the stats. */
      avatars: Record<string, string | null>;
      stats: WrapStats;
      /** The wrap's community totals for the "Together, we…" slide; null if they couldn't be computed. */
      community: WrapCommunityStats | null;
    };

/**
 * Everything /wrap/[id] and /wrap/[id]/image need for one request. The
 * viewer sees their own wrap; `memberParam` (another member's id) is honoured
 * only for admins previewing a member's slides. Access goes through
 * decideWrapView before any stats are read or computed.
 */
export async function resolveWrapView(
  viewer: WrapViewer,
  wrapId: string,
  memberParam?: string | null,
  deps: WrapStatsDeps = wrapStatsDeps,
  now = new Date(),
  communityDeps: WrapCommunityDeps = wrapCommunityDeps,
): Promise<WrapView> {
  if (!viewer) return { kind: "signin" };
  const wrap = await db.wrap.findUnique({ where: { id: wrapId } });
  const targetUserId = memberParam || viewer.id;
  const pilot = wrap?.status === "pilot" ? await isPilotMember(wrap.id, viewer.id) : false;
  const decision = decideWrapView(viewer, wrap, targetUserId, { isPilotMember: pilot }, now);
  if (decision !== "ok" || !wrap) return { kind: decision === "signin" ? "signin" : "not_found" };

  const member = await db.user.findUnique({
    where: { id: targetUserId },
    select: { id: true, name: true, profile: { select: { avatarUrl: true } } },
  });
  if (!member) return { kind: "not_found" };

  const result = await getWrapWith(deps, targetUserId, wrapId);
  if (result.status === "not_found") return { kind: "not_found" };
  if (result.status !== "ready") return { kind: "not_ready", wrap: { id: wrap.id, title: wrap.title } };
  const peopleIds = result.stats.topPeople.map((p) => p.id);
  const community = await getCommunityWith(communityDeps, wrapId);
  const people = peopleIds.length
    ? await db.user.findMany({ where: { id: { in: peopleIds } }, select: { id: true, profile: { select: { avatarUrl: true } } } })
    : [];
  return {
    kind: "ready",
    wrap: { id: wrap.id, title: wrap.title, closingMessage: wrap.closingMessage },
    member: { id: member.id, name: member.name ?? "NASIHA member", avatarUrl: getProfileAvatarUrl(member.profile?.avatarUrl ?? null) },
    avatars: Object.fromEntries(people.map((p) => [p.id, getProfileAvatarUrl(p.profile?.avatarUrl ?? null)])),
    stats: result.stats,
    community,
  };
}

// --- Discovery: dashboard card, What's New row, All My Activity ----------------

/**
 * The wrap card due for `user` (selectWrapPrompt), or null: a few small
 * queries, run by the card and by the onboarding card that yields to it.
 */
export async function getWrapPrompt(
  user: NonNullable<WrapViewer> & { name?: string | null },
  now: Date = new Date(),
): Promise<WrapPrompt | null> {
  const wraps = await db.wrap.findMany({
    where: { status: { in: ["pilot", "live"] }, showEnd: { gt: now } },
    select: {
      id: true,
      title: true,
      cardGreeting: true,
      cardBody: true,
      cardSignoff: true,
      cardResetAt: true,
      status: true,
      showStart: true,
      showEnd: true,
    },
    orderBy: { showStart: "desc" },
  });
  if (wraps.length === 0) return null;
  const ids = wraps.map((w) => w.id);
  const [pilotRows, dismissed] = await Promise.all([
    db.wrapPilotMember.findMany({ where: { userId: user.id, wrapId: { in: ids } }, select: { wrapId: true } }),
    db.engagementCardState.findMany({
      where: { userId: user.id, cardKey: { in: ids.map(wrapCardKey) } },
      select: { cardKey: true, updatedAt: true },
    }),
  ]);
  const pilotIds = new Set(pilotRows.map((r) => r.wrapId));
  // A dismissal made before the admin's "Show the card again" no longer counts.
  const resetAt = new Map(wraps.map((w) => [wrapCardKey(w.id), w.cardResetAt]));
  const activeDismissals = dismissed.filter((d) => isDismissalActive(d.updatedAt, resetAt.get(d.cardKey)));
  const prompt = selectWrapPrompt(
    user,
    wraps.map((w) => ({ ...w, isPilotMember: pilotIds.has(w.id) })),
    new Set(activeDismissals.map((d) => d.cardKey)),
    now,
  );
  // "Hello {name}!": the member's first name (and the title) go in here, not in the shared template.
  return prompt && { ...prompt, card: personalizeCard(prompt.card, user.name, prompt.title) };
}

/**
 * "Show the card again": brings the wrap's card back on the dashboard and
 * What's New for every member who dismissed it, by ignoring dismissals made
 * before now. Members' own dismissal rows are left untouched; dismissing again
 * afterwards hides it again. Only for a pilot or a live wrap that hasn't ended.
 */
export async function resetWrapCard(adminId: string, wrapId: string, now: Date = new Date()) {
  return db.$transaction(async (tx) => {
    const wrap = await requireWrap(tx, wrapId);
    assertCardResettable(wrap, now);
    const updated = await tx.wrap.update({ where: { id: wrapId }, data: { cardResetAt: now } });
    await recordAdminAction({ actorId: adminId, action: "wrap.card_reset", entityType: ENTITY, entityId: wrapId }, tx);
    return updated;
  });
}

/** The wraps All My Activity lists for `user`, newest first (wrapsForActivity). */
export async function getActivityWraps(user: NonNullable<WrapViewer>, now: Date = new Date()) {
  const wraps = await db.wrap.findMany({
    where: { status: { in: ["live", "ended"] }, showStart: { lte: now } },
    select: { id: true, title: true, status: true, showStart: true, showEnd: true },
    orderBy: { showStart: "desc" },
  });
  return wrapsForActivity(user, wraps, now);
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
    const others: WrapWindow[] =
      wrap.status === "live"
        ? await tx.wrap.findMany({
            where: { id: { not: wrapId }, status: "live" },
            select: { id: true, title: true, status: true, showStart: true, showEnd: true },
          })
        : [];
    const { clearCache } = planWrapEdit(wrap, fields, { others });
    const updated = await tx.wrap.update({ where: { id: wrapId }, data: { ...fields, ...(clearCache ? CLEARED_COMMUNITY : {}) } });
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
          ...(next.clearCache ? CLEARED_COMMUNITY : {}),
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
