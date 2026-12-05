// DB-backed guard tests for the Knowledge Hours ledger rules (Planwright
// invariants ledger-append-only, ledger-no-transfer-adjust-audited,
// hours-no-self-confirm and hours-survive-content-deletion). Run with
//   REFLECTION_TEST_DATABASE_URL=postgresql://…/some_scratch_db npm run test:db
// against a migrated, otherwise-disposable database (same variable and
// "scratch"/"test" name guard as the other *.db.test.ts suites).
import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";

const url = process.env.REFLECTION_TEST_DATABASE_URL;
const dbName = url ? new URL(url).pathname.slice(1) : "";
const skip = !url
  ? "set REFLECTION_TEST_DATABASE_URL to a scratch database to run"
  : !/scratch|test/i.test(dbName)
    ? `refusing to run against "${dbName}": database name must contain "scratch" or "test"`
    : false;

if (url && !skip) {
  process.env.DATABASE_URL = url;
  delete process.env.RESEND_API_KEY;
}

describe("Knowledge Hours ledger rules (DB-backed)", { skip }, () => {
  let db: typeof import("@/lib/db").db;
  let contributions: typeof import("@/lib/contributions-server");
  let enums: typeof import("@/lib/generated/prisma/enums");
  let adjustLedgerSchema: typeof import("@/lib/validation/ledger-adjustment").adjustLedgerSchema;
  type User = Awaited<ReturnType<typeof db.user.create>>;
  let admin: User;
  let member: User;
  let counterpart: User;
  let bystander: User;
  let ruleId: string;
  const itemIds: string[] = [];
  const suffix = `${Date.now()}`;
  const prefix = `test_ledger_rules_${suffix}`;

  const makeUser = (key: string, role: "admin" | "member") =>
    db.user.create({
      data: {
        clerkUserId: `${prefix}_${key}`,
        email: `${prefix}_${key}@ledger.test`,
        name: `Ledger ${key} ${suffix}`,
        role,
        tier: "active",
      },
    });

  const rowsOf = (userId: string) =>
    db.contributionLedger.findMany({
      where: { userId },
      orderBy: { createdAt: "asc" },
      select: { id: true, userId: true, type: true, hours: true, status: true },
    });

  before(async () => {
    ({ db } = await import("@/lib/db"));
    contributions = await import("@/lib/contributions-server");
    enums = await import("@/lib/generated/prisma/enums");
    ({ adjustLedgerSchema } = await import("@/lib/validation/ledger-adjustment"));
    admin = await makeUser("admin", "admin");
    member = await makeUser("member", "member");
    counterpart = await makeUser("counterpart", "member");
    bystander = await makeUser("bystander", "member");
    const rule = await db.contributionRule.create({
      data: { activityKey: `${prefix}_rule`, label: "Ledger rules test", type: enums.LedgerTransactionType.earned, hours: 1 },
    });
    ruleId = rule.id;
  });

  after(async () => {
    const userIds = [admin?.id, member?.id, counterpart?.id, bystander?.id].filter(Boolean) as string[];
    await db.adminActionLog.deleteMany({ where: { actorId: { in: userIds } } });
    await db.notification.deleteMany({ where: { recipientId: { in: userIds } } });
    await db.contributionLedger.deleteMany({ where: { userId: { in: userIds } } });
    await db.contributionEvent.deleteMany({ where: { actorId: { in: userIds } } });
    await db.knowledgeItem.deleteMany({ where: { id: { in: itemIds } } });
    if (ruleId) await db.contributionRule.delete({ where: { id: ruleId } });
    await db.user.deleteMany({ where: { id: { in: userIds } } });
    const { redis } = await import("@/lib/redis");
    await redis.quit().catch(() => {});
    await db.$disconnect();
  });

  it("[INV:ledger-no-transfer-adjust-audited] no transfer type exists; an adjustment needs a reason and records its admin actor", async () => {
    assert.deepEqual(Object.keys(enums.LedgerTransactionType).sort(), ["adjusted", "earned", "spent"]);

    assert.equal(adjustLedgerSchema.safeParse({ userId: member.id, hours: 2, reason: "   " }).success, false);
    assert.equal(adjustLedgerSchema.safeParse({ userId: member.id, hours: 2 }).success, false);

    const entry = await contributions.createLedgerAdjustment(admin, member.id, 2, "  Correcting a missed session  ");
    const stored = await db.contributionLedger.findUniqueOrThrow({ where: { id: entry.id } });
    assert.equal(stored.type, enums.LedgerTransactionType.adjusted);
    assert.equal(stored.userId, member.id);
    assert.equal(stored.createdByUserId, admin.id);
    assert.equal(stored.reason, "Correcting a missed session");

    const audit = await db.adminActionLog.findFirst({ where: { action: "ledger.adjusted", entityId: entry.id } });
    assert.equal(audit?.actorId, admin.id);
  });

  it("[INV:ledger-append-only] adjusting and resolving add or settle rows; no row is deleted or has its hours, type or owner changed", async () => {
    const pending = await db.contributionLedger.create({
      data: { userId: member.id, type: enums.LedgerTransactionType.earned, status: enums.LedgerStatus.pending, hours: 1.5 },
    });
    const confirmed = await db.contributionLedger.create({
      data: { userId: member.id, type: enums.LedgerTransactionType.earned, status: enums.LedgerStatus.confirmed, hours: 3 },
    });
    const before = await rowsOf(member.id);

    // A negative correction is a new row, not an edit of the confirmed one.
    await contributions.createLedgerAdjustment(admin, member.id, -1, "Duplicate credit");
    await contributions.resolveContribution(pending.id, admin, enums.LedgerStatus.confirmed);

    const afterRows = await rowsOf(member.id);
    assert.equal(afterRows.length, before.length + 1);
    for (const row of before) {
      const now = afterRows.find((candidate) => candidate.id === row.id);
      assert.ok(now, `row ${row.id} still exists`);
      assert.equal(now.userId, row.userId);
      assert.equal(now.type, row.type);
      assert.equal(now.hours.toString(), row.hours.toString());
    }
    assert.equal(afterRows.find((row) => row.id === confirmed.id)?.status, enums.LedgerStatus.confirmed);
    assert.equal(afterRows.find((row) => row.id === pending.id)?.status, enums.LedgerStatus.confirmed);

    // Resolution happens once: a resolved row can't be resolved again.
    await assert.rejects(
      contributions.resolveContribution(pending.id, admin, enums.LedgerStatus.rejected, "Changed my mind"),
      (error: { status?: number }) => error.status === 409,
    );
  });

  /** A pending self-reported entry for `owner`, naming `named` as the counterpart who should confirm it. */
  const pendingFor = async (owner: User, named: User) => {
    const event = await db.contributionEvent.create({
      data: { ruleId, actorId: owner.id, counterpartId: named.id, source: enums.ContributionSource.self_reported },
    });
    return db.contributionLedger.create({
      data: { userId: owner.id, eventId: event.id, type: enums.LedgerTransactionType.earned, status: enums.LedgerStatus.pending, hours: 1 },
    });
  };
  const statusOf = async (id: string) => (await db.contributionLedger.findUniqueOrThrow({ where: { id } })).status;

  it("[INV:hours-no-self-confirm] a member can't confirm their own pending contribution; only the named counterpart or an admin can", async () => {
    const own = await pendingFor(member, counterpart);
    await assert.rejects(contributions.resolveContribution(own.id, member, enums.LedgerStatus.confirmed), (error: { status?: number }) => error.status === 403);
    await assert.rejects(contributions.resolveContribution(own.id, bystander, enums.LedgerStatus.confirmed), (error: { status?: number }) => error.status === 403);
    assert.equal(await statusOf(own.id), enums.LedgerStatus.pending);

    await contributions.resolveContribution(own.id, counterpart, enums.LedgerStatus.confirmed);
    assert.equal(await statusOf(own.id), enums.LedgerStatus.confirmed);

    const another = await pendingFor(member, counterpart);
    await contributions.resolveContribution(another.id, admin, enums.LedgerStatus.confirmed);
    assert.equal(await statusOf(another.id), enums.LedgerStatus.confirmed);

    // Naming yourself as the counterpart doesn't get around it.
    const selfNamed = await pendingFor(bystander, bystander);
    await assert.rejects(contributions.resolveContribution(selfNamed.id, bystander, enums.LedgerStatus.confirmed), (error: { status?: number }) => error.status === 403);
    assert.equal(await statusOf(selfNamed.id), enums.LedgerStatus.pending);
  });

  it("[INV:hours-survive-content-deletion] deleting a Library item keeps the hours earned for it, and the balance", async () => {
    const balance = async () =>
      (await db.contributionLedger.aggregate({ where: { userId: counterpart.id, status: enums.LedgerStatus.confirmed }, _sum: { hours: true } }))._sum.hours?.toString() ?? "0";
    const item = await db.knowledgeItem.create({
      data: { title: `Ledger item ${suffix}`, contentType: "article", contributorId: counterpart.id, status: "published", visibility: "public" },
    });
    itemIds.push(item.id);
    const event = await db.contributionEvent.create({
      data: { ruleId, actorId: counterpart.id, knowledgeItemId: item.id, source: enums.ContributionSource.library_submission },
    });
    const earned = await db.contributionLedger.create({
      data: { userId: counterpart.id, eventId: event.id, type: enums.LedgerTransactionType.earned, status: enums.LedgerStatus.confirmed, hours: 2 },
    });
    const before = await balance();

    await db.knowledgeItem.delete({ where: { id: item.id } });

    const row = await db.contributionLedger.findUniqueOrThrow({ where: { id: earned.id } });
    assert.equal(row.hours.toString(), "2");
    assert.equal(row.status, enums.LedgerStatus.confirmed);
    assert.equal(row.eventId, event.id);
    assert.equal((await db.contributionEvent.findUniqueOrThrow({ where: { id: event.id } })).knowledgeItemId, null);
    assert.equal(await balance(), before);
  });
});
