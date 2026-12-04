// DB-backed test for MCP authentication + client grants (objective 2,
// docs/mcp-design.md §3.4/§7.3). Run with
//   REFLECTION_TEST_DATABASE_URL=postgresql://…/some_scratch_db npm run test:db
// against a migrated, otherwise-disposable database (same variable and
// "scratch"/"test" name guard as the other *.db.test.ts suites).
import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { SignJWT, createLocalJWKSet, exportJWK, generateKeyPair, type JWTVerifyGetKey } from "jose";

const url = process.env.REFLECTION_TEST_DATABASE_URL;
const dbName = url ? new URL(url).pathname.slice(1) : "";
const skip = !url
  ? "set REFLECTION_TEST_DATABASE_URL to a scratch database to run"
  : !/scratch|test/i.test(dbName)
    ? `refusing to run against "${dbName}": database name must contain "scratch" or "test"`
    : false;

if (url && !skip) process.env.DATABASE_URL = url;

const config = {
  resourceUrl: "https://nasiha.example.test/mcp",
  issuer: "https://clerk.example.test",
  jwksUrl: "https://clerk.example.test/.well-known/jwks.json",
  resourceMetadataUrl: "https://nasiha.example.test/.well-known/oauth-protected-resource/mcp",
  requiredScopes: ["profile"],
};

describe("MCP authentication and client grants (DB-backed)", { skip }, () => {
  let db: typeof import("@/lib/db").db;
  let auth: typeof import("@/lib/mcp/authenticate-server");
  let grants: typeof import("@/lib/mcp/grants-server");
  let keys: JWTVerifyGetKey;
  let privateKey: CryptoKey;
  let previousMcpEnabled: boolean | undefined;
  const prefix = `test_mcp_${Date.now()}`;

  const token = (clerkUserId: string, clientId = "client_claude") =>
    new SignJWT({ client_id: clientId, scope: "profile" })
      .setProtectedHeader({ alg: "RS256", kid: "k1" })
      .setSubject(clerkUserId)
      .setIssuer(config.issuer)
      .setAudience(config.resourceUrl)
      .setIssuedAt()
      .setExpirationTime("10m")
      .sign(privateKey);

  const call = async (bearer: string | null, clientName = "Claude") =>
    auth.authenticateMcpRequest(
      new Request(config.resourceUrl, {
        method: "POST",
        headers: bearer ? { authorization: `Bearer ${bearer}` } : {},
      }),
      { config, keys, clientName },
    );

  const makeUser = (key: string, extra: Record<string, unknown> = {}) =>
    db.user.create({
      data: { clerkUserId: `${prefix}_${key}`, email: `${prefix}_${key}@mcp.test`, name: key, role: "member", tier: "active", ...extra },
    });

  before(async () => {
    ({ db } = await import("@/lib/db"));
    auth = await import("@/lib/mcp/authenticate-server");
    grants = await import("@/lib/mcp/grants-server");
    const pair = await generateKeyPair("RS256");
    privateKey = pair.privateKey;
    keys = createLocalJWKSet({ keys: [{ ...(await exportJWK(pair.publicKey)), kid: "k1", alg: "RS256" }] });
    const settings = await db.siteSettings.findUnique({ where: { id: 1 } });
    previousMcpEnabled = settings?.mcpEnabled;
    await db.siteSettings.upsert({ where: { id: 1 }, create: { id: 1, mcpEnabled: true }, update: { mcpEnabled: true } });
  });

  after(async () => {
    const users = await db.user.findMany({ where: { clerkUserId: { startsWith: prefix } }, select: { id: true } });
    const ids = users.map((user) => user.id);
    await db.adminActionLog.deleteMany({ where: { actorId: { in: ids } } });
    await db.mcpClientGrant.deleteMany({ where: { userId: { in: ids } } });
    await db.user.deleteMany({ where: { id: { in: ids } } });
    if (previousMcpEnabled !== undefined) {
      await db.siteSettings.update({ where: { id: 1 }, data: { mcpEnabled: previousMcpEnabled } });
    }
  });

  it("answers 401 with a WWW-Authenticate challenge when there is no token", async () => {
    const result = await call(null);
    assert.equal(result.ok, false);
    if (result.ok) return;
    assert.equal(result.response.status, 401);
    assert.match(result.response.headers.get("www-authenticate") ?? "", /resource_metadata="https:\/\/nasiha\.example\.test\/\.well-known\/oauth-protected-resource\/mcp"/);
  });

  it("[AC:ce6e258a:ac_4] a valid token for a Clerk user with no NASIHA account is refused and creates no user", async () => {
    const before = await db.user.count();
    const result = await call(await token(`${prefix}_stranger`));
    assert.equal(result.ok, false);
    if (!result.ok) assert.equal(result.response.status, 403);
    assert.equal(await db.user.count(), before);
  });

  it("[INV:mcp-auth-fail-closed] [AC:ce6e258a:ac_4] suspended members and applicants are refused even with a valid token", async () => {
    await makeUser("suspended", { suspended: true });
    await makeUser("applicant", { role: "applicant", tier: null });
    for (const key of ["suspended", "applicant"]) {
      const result = await call(await token(`${prefix}_${key}`));
      assert.equal(result.ok, false, key);
      if (!result.ok) assert.equal(result.response.status, 403);
    }
  });

  it("[AC:ce6e258a:ac_7] first use per client creates a grant and one Activity Log row", async () => {
    const user = await makeUser("alice");
    const first = await call(await token(`${prefix}_alice`));
    assert.equal(first.ok, true);
    if (first.ok) assert.deepEqual(first.member.permissions, ["member", "self"]);
    await call(await token(`${prefix}_alice`));

    const rows = await grants.listClientGrants(user.id);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].clientId, "client_claude");
    assert.equal(rows[0].clientName, "Claude");
    const logs = await db.adminActionLog.findMany({ where: { actorId: user.id, action: "mcp.client_connected" } });
    assert.equal(logs.length, 1);
    assert.equal(logs[0].entityType, "McpClientGrant");
  });

  it("[AC:ce6e258a:ac_6] revoking a client blocks its next call; allowing it again restores access; both are logged", async () => {
    const user = await db.user.findUniqueOrThrow({ where: { clerkUserId: `${prefix}_alice` } });
    const [grant] = await grants.listClientGrants(user.id);

    const revoked = await grants.setClientGrantRevoked(user.id, grant.id, true);
    assert.ok(revoked?.revokedAt);
    const blocked = await call(await token(`${prefix}_alice`));
    assert.equal(blocked.ok, false);
    if (!blocked.ok) assert.equal(blocked.response.status, 403);

    // A different client of the same member is unaffected.
    assert.equal((await call(await token(`${prefix}_alice`, "client_chatgpt"), "ChatGPT")).ok, true);

    await grants.setClientGrantRevoked(user.id, grant.id, false);
    assert.equal((await call(await token(`${prefix}_alice`))).ok, true);

    const actions = (await db.adminActionLog.findMany({ where: { actorId: user.id }, orderBy: { createdAt: "asc" } })).map(
      (row) => row.action,
    );
    assert.deepEqual(actions, ["mcp.client_connected", "mcp.client_revoked", "mcp.client_connected", "mcp.client_restored"]);
  });

  it("an accepted MCP call updates the member's Last seen (throttled to 5 minutes)", async () => {
    const user = await makeUser("lastseen");
    assert.equal(user.lastActiveAt, null);
    assert.equal((await call(await token(`${prefix}_lastseen`))).ok, true);
    // Fire-and-forget write: give it a moment.
    let stamped: Date | null = null;
    for (let attempt = 0; attempt < 20 && !stamped; attempt += 1) {
      stamped = (await db.user.findUniqueOrThrow({ where: { id: user.id } })).lastActiveAt;
      if (!stamped) await new Promise((resolve) => setTimeout(resolve, 50));
    }
    assert.ok(stamped, "lastActiveAt was set");
    assert.ok(Date.now() - stamped!.getTime() < 60_000);

    // A second call within 5 minutes doesn't write again.
    assert.equal((await call(await token(`${prefix}_lastseen`))).ok, true);
    await new Promise((resolve) => setTimeout(resolve, 200));
    const again = (await db.user.findUniqueOrThrow({ where: { id: user.id } })).lastActiveAt;
    assert.equal(again!.getTime(), stamped!.getTime());
  });

  it("a refused call (suspended) does not update Last seen", async () => {
    const user = await db.user.findUniqueOrThrow({ where: { clerkUserId: `${prefix}_suspended` } });
    await call(await token(`${prefix}_suspended`));
    await new Promise((resolve) => setTimeout(resolve, 200));
    assert.equal((await db.user.findUniqueOrThrow({ where: { id: user.id } })).lastActiveAt, null);
  });

  it("a member can't revoke someone else's grant", async () => {
    const alice = await db.user.findUniqueOrThrow({ where: { clerkUserId: `${prefix}_alice` } });
    const bob = await makeUser("bob");
    const [grant] = await grants.listClientGrants(alice.id);
    assert.equal(await grants.setClientGrantRevoked(bob.id, grant.id, true), null);
  });

  it("[INV:mcp-auth-fail-closed] the site-wide kill switch refuses every member", async () => {
    await db.siteSettings.update({ where: { id: 1 }, data: { mcpEnabled: false } });
    const result = await call(await token(`${prefix}_alice`));
    assert.equal(result.ok, false);
    if (!result.ok) assert.equal(result.response.status, 403);
    await db.siteSettings.update({ where: { id: 1 }, data: { mcpEnabled: true } });
  });
});
