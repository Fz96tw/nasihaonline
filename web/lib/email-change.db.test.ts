// DB-backed test for sign-in email changes (PRD §4.11): the real User row,
// the real uniqueness check and the admin audit log, with Clerk, Redis and
// email swapped for fakes. Run with
//   REFLECTION_TEST_DATABASE_URL=postgresql://…/some_scratch_db npm run test:db
// against a migrated, otherwise-disposable database (same variable and
// "scratch"/"test" name guard as the other DB suites).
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

describe("Sign-in email change (DB-backed)", { skip }, () => {
  let db: typeof import("@/lib/db").db;
  let server: typeof import("@/lib/email-change-server");
  let rules: typeof import("@/lib/email-change");
  let deps: import("@/lib/email-change").EmailChangeDeps<import("@/lib/generated/prisma/models/User").UserModel>;
  let adminId: string;
  const clerkCalls: string[] = [];
  const outbox: string[] = [];

  const PREFIX = "test_email_change_";

  const createMember = (suffix: string, email: string) =>
    db.user.create({
      data: {
        clerkUserId: `${PREFIX}${suffix}`,
        email,
        name: `Member ${suffix}`,
        role: "member",
        tier: "active",
        profile: { create: { bio: `Bio of ${suffix}` } },
      },
    });

  const cleanup = async () => {
    await db.adminActionLog.deleteMany({ where: { actor: { clerkUserId: { startsWith: PREFIX } } } });
    await db.user.deleteMany({ where: { clerkUserId: { startsWith: PREFIX } } });
  };

  before(async () => {
    ({ db } = await import("@/lib/db"));
    server = await import("@/lib/email-change-server");
    rules = await import("@/lib/email-change");
    await cleanup();

    const store = new Map<string, string>();
    deps = {
      ...server.emailChangeDeps,
      kv: {
        get: async (key) => store.get(key) ?? null,
        set: async (key, value) => {
          store.set(key, value);
        },
        del: async (key) => {
          store.delete(key);
        },
        ttl: async () => 900,
      },
      rateLimit: async () => ({ success: true }),
      clerk: {
        setPrimaryEmail: async (clerkUserId, email) => {
          clerkCalls.push(`${clerkUserId} → ${email}`);
        },
        checkPassword: async () => "ok",
      },
      mail: {
        sendCode: async (to) => {
          outbox.push(`code ${to}`);
          return { ok: true };
        },
        sendChangedNotice: async (to) => {
          outbox.push(`notice ${to}`);
        },
        sendChangedConfirmation: async (to) => {
          outbox.push(`confirmation ${to}`);
        },
      },
      indexSync: async () => undefined,
      generateCode: () => "111222",
    };

    const admin = await db.user.create({
      data: { clerkUserId: `${PREFIX}admin`, email: "admin@email-change.test", name: "Ada Admin", role: "admin" },
    });
    adminId = admin.id;
  });

  after(async () => {
    await cleanup();
    const { redis } = await import("@/lib/redis");
    redis.disconnect();
  });

  it("[AC:02c4eb54:ac_7] the User row has the new address right after the change, and the same row keeps its profile", async () => {
    const member = await createMember("row", "row@old.test");
    await rules.requestEmailChange(deps, member, { newEmail: "Row@New.test", currentPassword: "x" });
    await rules.confirmEmailChange(deps, member, "111222");

    const after = await db.user.findUnique({ where: { id: member.id }, include: { profile: true } });
    assert.equal(after?.email, "row@new.test");
    assert.equal(after?.clerkUserId, member.clerkUserId);
    assert.equal(after?.profile?.bio, "Bio of row");
    assert.equal(await db.user.count({ where: { email: "row@old.test" } }), 0);
    assert.ok(clerkCalls.includes(`${member.clerkUserId} → row@new.test`));
  });

  it("[AC:02c4eb54:ac_2] an address another member has is refused, whatever its letter case, and nothing changes", async () => {
    const member = await createMember("dup", "dup@old.test");
    await createMember("other", "other@taken.test");
    await assert.rejects(
      rules.requestEmailChange(deps, member, { newEmail: "OTHER@Taken.test", currentPassword: "x" }),
      rules.EmailInUseError,
    );
    await assert.rejects(server.adminChangeMemberEmail({ id: adminId }, member, "other@taken.test", deps), rules.EmailInUseError);
    assert.equal((await db.user.findUnique({ where: { id: member.id } }))?.email, "dup@old.test");
    assert.equal(await db.adminActionLog.count({ where: { entityId: member.id } }), 0);
  });

  it("[AC:02c4eb54:ac_5] an admin change takes effect with no code and is logged as user.email_changed with both addresses", async () => {
    const member = await createMember("admin_set", "admin-set@old.test");
    outbox.length = 0;
    const updated = await server.adminChangeMemberEmail({ id: adminId }, member, "admin-set@new.test", deps);
    assert.equal(updated.email, "admin-set@new.test");
    assert.equal((await db.user.findUnique({ where: { id: member.id } }))?.email, "admin-set@new.test");
    assert.ok(!outbox.some((m) => m.startsWith("code")));

    const log = await db.adminActionLog.findFirst({ where: { entityId: member.id, action: "user.email_changed" } });
    assert.equal(log?.actorId, adminId);
    assert.equal(log?.entityType, "User");
    assert.deepEqual(log?.metadata, { from: "admin-set@old.test", to: "admin-set@new.test" });
  });

  it("[AC:02c4eb54:ac_6] an admin change emails the old address and the new one", async () => {
    const member = await createMember("notices", "notices@old.test");
    outbox.length = 0;
    await server.adminChangeMemberEmail({ id: adminId }, member, "notices@new.test", deps);
    assert.deepEqual(outbox, ["notice notices@old.test", "confirmation notices@new.test"]);
  });

  it("[AC:02c4eb54:ac_8] a member can switch back to an address they used before", async () => {
    const member = await createMember("back", "back@first.test");
    const moved = await server.adminChangeMemberEmail({ id: adminId }, member, "back@second.test", deps);
    await rules.requestEmailChange(deps, moved, { newEmail: "back@first.test", currentPassword: "x" });
    await rules.confirmEmailChange(deps, moved, "111222");
    assert.equal((await db.user.findUnique({ where: { id: member.id } }))?.email, "back@first.test");
  });
});
