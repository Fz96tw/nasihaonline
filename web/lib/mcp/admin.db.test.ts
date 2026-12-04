// End-to-end tests for the MCP admin/Steward tools (objective 9) through the
// real /mcp route with the SDK client, a local JWKS standing in for Clerk.
// Run with
//   REFLECTION_TEST_DATABASE_URL=postgresql://…/some_scratch_db npm run test:db
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, describe, it } from "node:test";
import { SignJWT, exportJWK, generateKeyPair } from "jose";

const url = process.env.REFLECTION_TEST_DATABASE_URL;
const dbName = url ? new URL(url).pathname.slice(1) : "";
const skip = !url
  ? "set REFLECTION_TEST_DATABASE_URL to a scratch database to run"
  : !/scratch|test/i.test(dbName)
    ? `refusing to run against "${dbName}": database name must contain "scratch" or "test"`
    : false;

const ISSUER = "https://clerk.mcp-admin.test";
const RESOURCE = "https://nasiha.mcp-admin.test/mcp";
const ADMIN_TOOLS = ["admin_list_pending_applications", "admin_kpi_report"];
const STEWARD_TOOLS = ["steward_list_queue", "steward_get_pending_item"];

describe("MCP admin and Steward tools (DB-backed, end to end)", { skip }, () => {
  let db: typeof import("@/lib/db").db;
  let route: typeof import("@/app/mcp/route");
  let Client: typeof import("@modelcontextprotocol/client").Client;
  let Transport: typeof import("@modelcontextprotocol/client").StreamableHTTPClientTransport;
  let jwks: Server;
  let privateKey: CryptoKey;
  let previousMcpEnabled: boolean | undefined;
  const suffix = `${Date.now()}`;
  const prefix = `test_mcp_admin_${suffix}`;
  const ids: Record<string, string> = {};

  const token = (key: string, scope = "profile") =>
    new SignJWT({ client_id: "client_admin_test", scope })
      .setProtectedHeader({ alg: "RS256", kid: "k1" })
      .setSubject(`${prefix}_${key}`)
      .setIssuer(ISSUER)
      .setAudience(RESOURCE)
      .setIssuedAt()
      .setExpirationTime("10m")
      .sign(privateKey);

  const connect = async (key: string, scope?: string) => {
    const client = new Client({ name: "admin-test", version: "1.0.0" });
    await client.connect(
      new Transport(new URL(RESOURCE), {
        fetch: (async (input: string | URL | Request, init?: RequestInit) => {
          const request = new Request(input, init);
          return route[request.method.toUpperCase() as "POST"](request);
        }) as never,
        requestInit: { headers: { Authorization: `Bearer ${await token(key, scope)}` } },
      }),
    );
    return client;
  };
  const toolNames = async (key: string, scope?: string) => {
    const client = await connect(key, scope);
    const names = (await client.listTools()).tools.map((tool) => tool.name);
    await client.close();
    return names;
  };

  before(async () => {
    process.env.DATABASE_URL = url!;
    process.env.MCP_OAUTH_ISSUER = ISSUER;
    process.env.MCP_RESOURCE_URL = RESOURCE;
    process.env.NEXT_PUBLIC_APP_URL = "https://nasiha.mcp-admin.test";
    const pair = await generateKeyPair("RS256");
    privateKey = pair.privateKey;
    const body = JSON.stringify({ keys: [{ ...(await exportJWK(pair.publicKey)), kid: "k1", alg: "RS256" }] });
    jwks = createServer((_req, res) => {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(body);
    });
    await new Promise<void>((resolve) => jwks.listen(0, "127.0.0.1", resolve));
    process.env.MCP_OAUTH_JWKS_URL = `http://127.0.0.1:${(jwks.address() as AddressInfo).port}/jwks.json`;

    ({ db } = await import("@/lib/db"));
    route = await import("@/app/mcp/route");
    ({ Client, StreamableHTTPClientTransport: Transport } = await import("@modelcontextprotocol/client"));
    const settings = await db.siteSettings.findUnique({ where: { id: 1 } });
    previousMcpEnabled = settings?.mcpEnabled;
    await db.siteSettings.upsert({ where: { id: 1 }, create: { id: 1, mcpEnabled: true }, update: { mcpEnabled: true } });

    for (const [key, role] of [["admin", "admin"], ["moderator", "moderator"], ["member", "member"]] as const) {
      ids[key] = (
        await db.user.create({
          data: { clerkUserId: `${prefix}_${key}`, email: `${prefix}_${key}@mcp.test`, name: `Admin test ${key}`, role, tier: "active", profile: { create: {} } },
        })
      ).id;
    }
    ids.application = (
      await db.membershipApplication.create({
        data: { firstName: "Pending", lastName: `Applicant ${suffix}`, email: `${prefix}_applicant@mcp.test`, countryRegion: "Testland", codeOfConductAcceptedAt: new Date(), availability: [], interestAreas: [] },
      })
    ).id;
  });

  after(async () => {
    jwks?.close();
    if (!db) return;
    const userIds = Object.entries(ids).filter(([key]) => key !== "application").map(([, id]) => id);
    await db.membershipApplication.deleteMany({ where: { id: ids.application } });
    await db.adminActionLog.deleteMany({ where: { actorId: { in: userIds } } });
    await db.user.deleteMany({ where: { id: { in: userIds } } });
    if (previousMcpEnabled !== undefined) await db.siteSettings.update({ where: { id: 1 }, data: { mcpEnabled: previousMcpEnabled } });
    const { redis } = await import("@/lib/redis");
    await redis.quit().catch(() => {});
    await db.$disconnect();
  });

  it("[INV:mcp-live-role-permissions] [AC:9e9f1924:ac_1] members never see or call admin/Steward tools, whatever scopes their token asked for", async () => {
    const memberTools = await toolNames("member", "profile admin:* admin:read");
    for (const name of [...ADMIN_TOOLS, ...STEWARD_TOOLS]) assert.ok(!memberTools.includes(name), name);
    assert.ok(memberTools.includes("nasiha_whoami"));

    const client = await connect("member", "profile admin:*");
    const result = await client.callTool({ name: "admin_list_pending_applications", arguments: {} }).catch((error: Error) => ({ isError: true, content: [{ type: "text", text: error.message }] }));
    assert.equal(result.isError, true);
    assert.doesNotMatch(JSON.stringify(result), new RegExp(`Applicant ${suffix}`));
    await client.close();

    const moderatorTools = await toolNames("moderator");
    for (const name of STEWARD_TOOLS) assert.ok(moderatorTools.includes(name), name);
    for (const name of ADMIN_TOOLS) assert.ok(!moderatorTools.includes(name), name);
    const adminTools = await toolNames("admin");
    for (const name of [...ADMIN_TOOLS, ...STEWARD_TOOLS]) assert.ok(adminTools.includes(name), name);
  });

  it("[INV:mcp-forbidden-actions] [AC:9e9f1924:ac_4] [AC:9e9f1924:ac_3] an admin can read pending applications; every call is audited; the tools are read-only", async () => {
    const client = await connect("admin");
    const result = await client.callTool({ name: "admin_list_pending_applications", arguments: {} });
    assert.notEqual(result.isError, true, JSON.stringify(result.content));
    const data = result.structuredContent as { applications: { name: string; missingFields: string[] }[] };
    const mine = data.applications.find((application) => application.name === `Pending Applicant ${suffix}`);
    assert.ok(mine);
    assert.deepEqual(mine!.missingFields, ["professional title", "LinkedIn", "how they heard about NASIHA"]);
    const status = await db.membershipApplication.findUniqueOrThrow({ where: { id: ids.application } });
    assert.equal(status.status, "submitted", "reading never changes the application");

    const kpi = await client.callTool({ name: "admin_kpi_report", arguments: {} });
    assert.notEqual(kpi.isError, true, JSON.stringify(kpi.content));
    const queue = await client.callTool({ name: "steward_list_queue", arguments: {} });
    assert.notEqual(queue.isError, true, JSON.stringify(queue.content));

    const { tools } = await client.listTools();
    for (const tool of tools.filter((entry) => [...ADMIN_TOOLS, ...STEWARD_TOOLS].includes(entry.name))) {
      assert.equal(tool.annotations?.readOnlyHint, true, tool.name);
    }
    await client.close();

    const audit = await db.adminActionLog.findMany({ where: { actorId: ids.admin, action: "mcp.admin_read" } });
    assert.deepEqual(audit.map((row) => (row.metadata as { tool: string }).tool).sort(), ["admin_kpi_report", "admin_list_pending_applications", "steward_list_queue"]);
    const calls = await db.mcpCallLog.findMany({ where: { userId: ids.admin } });
    assert.ok(calls.filter((row) => row.outcome === "ok").length >= 3);
  });

  it("[INV:mcp-live-role-permissions] [AC:9e9f1924:ac_2] demoting an admin blocks the tools on their very next call", async () => {
    await db.user.update({ where: { id: ids.admin }, data: { role: "member" } });
    const names = await toolNames("admin");
    for (const name of [...ADMIN_TOOLS, ...STEWARD_TOOLS]) assert.ok(!names.includes(name), name);
    const client = await connect("admin");
    const result = await client.callTool({ name: "admin_kpi_report", arguments: {} }).catch((error: Error) => ({ isError: true, content: [{ type: "text", text: error.message }] }));
    assert.equal(result.isError, true);
    await client.close();
  });
});
