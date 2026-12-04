// End-to-end test of the /mcp route with the official MCP SDK client
// (objective 3). Drives app/mcp/route.ts in-process through a custom fetch,
// with a local JWKS server standing in for Clerk. Run with
//   REFLECTION_TEST_DATABASE_URL=postgresql://…/some_scratch_db npm run test:db
// (needs Redis on REDIS_URL for rate limiting; keys are mcp:* and expire).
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

const ISSUER = "https://clerk.mcp-route.test";
const RESOURCE = "https://nasiha.mcp-route.test/mcp";

describe("/mcp route end to end (DB-backed)", { skip }, () => {
  let db: typeof import("@/lib/db").db;
  let route: typeof import("@/app/mcp/route");
  let Client: typeof import("@modelcontextprotocol/client").Client;
  let Transport: typeof import("@modelcontextprotocol/client").StreamableHTTPClientTransport;
  let jwks: Server;
  let privateKey: CryptoKey;
  let previousMcpEnabled: boolean | undefined;
  const prefix = `test_mcp_route_${Date.now()}`;

  const token = (clerkUserId: string, opts: { exp?: number; clientId?: string } = {}) =>
    new SignJWT({ client_id: opts.clientId ?? "client_inspector", scope: "profile" })
      .setProtectedHeader({ alg: "RS256", kid: "k1" })
      .setSubject(clerkUserId)
      .setIssuer(ISSUER)
      .setAudience(RESOURCE)
      .setIssuedAt()
      .setExpirationTime(opts.exp ?? "10m")
      .sign(privateKey);

  /** Routes the SDK client's requests straight into the Next.js route handler. */
  const inProcessFetch = async (input: string | URL | Request, init?: RequestInit) => {
    const request = new Request(input, init);
    const method = request.method.toUpperCase() as "GET" | "POST" | "DELETE" | "OPTIONS";
    return route[method](request);
  };

  const connect = async (bearer: string) => {
    const client = new Client({ name: "MCP Inspector (test)", version: "1.0.0" });
    await client.connect(
      new Transport(new URL(RESOURCE), {
        fetch: inProcessFetch as never,
        requestInit: { headers: { Authorization: `Bearer ${bearer}` } },
      }),
    );
    return client;
  };

  before(async () => {
    process.env.DATABASE_URL = url!;
    process.env.MCP_OAUTH_ISSUER = ISSUER;
    process.env.MCP_RESOURCE_URL = RESOURCE;
    process.env.NEXT_PUBLIC_APP_URL = "https://nasiha.mcp-route.test";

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
    await db.user.create({
      data: {
        clerkUserId: `${prefix}_amina`,
        email: `${prefix}_amina@mcp.test`,
        name: "Amina Test",
        role: "member",
        tier: "active",
        profile: { create: { listInDirectory: true } },
      },
    });
  });

  after(async () => {
    jwks?.close();
    if (!db) return;
    const users = await db.user.findMany({ where: { clerkUserId: { startsWith: prefix } }, select: { id: true } });
    const ids = users.map((user) => user.id);
    await db.adminActionLog.deleteMany({ where: { actorId: { in: ids } } });
    await db.user.deleteMany({ where: { id: { in: ids } } });
    if (previousMcpEnabled !== undefined) {
      await db.siteSettings.update({ where: { id: 1 }, data: { mcpEnabled: previousMcpEnabled } });
    }
    // Let the process exit: close the Redis (rate limiter) and Prisma pools.
    const { redis } = await import("@/lib/redis");
    await redis.quit().catch(() => {});
    await db.$disconnect();
  });

  it("[AC:099d0789:ac_2] no token, an expired token and a revoked client are refused with the right status and challenge", async () => {
    const post = (headers: Record<string, string>) =>
      route.POST(
        new Request(RESOURCE, {
          method: "POST",
          headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream", ...headers },
          body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }),
        }),
      );

    const missing = await post({});
    assert.equal(missing.status, 401);
    assert.equal(
      missing.headers.get("www-authenticate"),
      'Bearer resource_metadata="https://nasiha.mcp-route.test/.well-known/oauth-protected-resource/mcp", scope="profile"',
    );
    assert.equal(missing.headers.get("access-control-allow-origin"), "*");

    const expired = await post({
      Authorization: `Bearer ${await token(`${prefix}_amina`, { exp: Math.floor(Date.now() / 1000) - 600 })}`,
    });
    assert.equal(expired.status, 401);
    assert.match(expired.headers.get("www-authenticate") ?? "", /error="invalid_token", error_description="Access token expired"/);

    // Revoked in Settings → the token is still valid, so 403 (a 401 would loop the client through OAuth).
    const user = await db.user.findUniqueOrThrow({ where: { clerkUserId: `${prefix}_amina` } });
    await db.mcpClientGrant.create({ data: { userId: user.id, clientId: "client_revoked", revokedAt: new Date() } });
    const revoked = await post({ Authorization: `Bearer ${await token(`${prefix}_amina`, { clientId: "client_revoked" })}` });
    assert.equal(revoked.status, 403);
    assert.equal((await revoked.json()).error, "client_revoked");
  });

  it("[AC:099d0789:ac_1] an SDK client authenticates and lists tools over Streamable HTTP", async () => {
    const client = await connect(await token(`${prefix}_amina`));
    const { tools } = await client.listTools();
    assert.ok(tools.some((tool) => tool.name === "nasiha_whoami"));
    const whoami = tools.find((tool) => tool.name === "nasiha_whoami")!;
    assert.equal(whoami.annotations?.readOnlyHint, true);
    await client.close();
  });

  it("[AC:099d0789:ac_4] whoami returns the calling member's name, role and permitted tools", async () => {
    const client = await connect(await token(`${prefix}_amina`));
    const result = await client.callTool({ name: "nasiha_whoami", arguments: {} });
    assert.notEqual(result.isError, true);
    const data = result.structuredContent as Record<string, unknown>;
    assert.equal(data.name, "Amina Test");
    assert.equal(data.role, "member");
    assert.ok((data.permittedTools as string[]).includes("nasiha_whoami"));
    assert.deepEqual(data.permissions, ["member", "self"]);
    await client.close();
  });

  it("[INV:mcp-forbidden-actions] [INV:mcp-no-existence-leak] [AC:2b187d51:ac_1] every read tool is listed with a description, input schema and output schema, and results validate", async () => {
    const client = await connect(await token(`${prefix}_amina`));
    const { tools } = await client.listTools();
    assert.deepEqual(
      tools.map((tool) => tool.name),
      [
        "nasiha_whoami",
        "directory_search_members",
        "directory_get_member",
        "library_search",
        "library_get_item",
        "events_list",
        "events_get",
        "hours_get_balance",
        "hours_get_ledger",
        "activity_whats_new",
        "inbox_list_conversations",
        "inbox_get_conversation",
        "inbox_send_message",
        "inbox_reply",
        "meeting_request_create",
        "library_create_draft",
        "events_rsvp",
        "events_create_draft",
        "hours_log_contribution",
        "forum_list_forums",
        "forum_search_threads",
        "forum_get_thread",
        "comments_get",
        "forum_create_thread",
        "forum_reply",
        "comment_create",
        "review_list_mine",
        "review_get_item",
        "review_add_feedback",
      ],
    );
    for (const tool of tools) {
      assert.ok(tool.description && tool.description.length > 20, tool.name);
      assert.equal(tool.inputSchema.type, "object", tool.name);
      assert.ok(tool.outputSchema, `${tool.name} has an outputSchema`);
    }
    // Real calls through the protocol: structuredContent must satisfy outputSchema.
    for (const [name, args] of [
      ["hours_get_balance", {}],
      ["events_list", { limit: 5 }],
      ["library_search", { limit: 5 }],
      ["directory_search_members", { limit: 5 }],
      ["activity_whats_new", {}],
      ["inbox_list_conversations", {}],
      // A write's first call is a preview: validated output, nothing saved.
      ["library_create_draft", { title: "Protocol preview", contentType: "article" }],
    ] as const) {
      const result = await client.callTool({ name, arguments: args });
      assert.notEqual(result.isError, true, `${name}: ${JSON.stringify(result.content)}`);
    }
    const hidden = await client.callTool({ name: "library_get_item", arguments: { itemId: "does-not-exist" } });
    assert.equal(hidden.isError, true);
    assert.deepEqual(hidden.content, [{ type: "text", text: "Not found or not visible to you." }]);
    await client.close();
  });

  it("[AC:099d0789:ac_6] the tool call is in McpCallLog with member, client, tool and outcome only", async () => {
    const user = await db.user.findUniqueOrThrow({ where: { clerkUserId: `${prefix}_amina` } });
    const rows = await db.mcpCallLog.findMany({ where: { userId: user.id, tool: "nasiha_whoami" } });
    assert.ok(rows.length >= 1);
    const row = rows[0];
    assert.equal(row.tool, "nasiha_whoami");
    assert.equal(row.clientId, "client_inspector");
    assert.equal(row.outcome, "ok");
    assert.doesNotMatch(JSON.stringify(row), /Amina Test/);
  });

  it("[AC:099d0789:ac_8] MCP_ENABLED=false switches the route off on this instance", async () => {
    process.env.MCP_ENABLED = "false";
    try {
      const response = await route.POST(new Request(RESOURCE, { method: "POST", body: "{}" }));
      assert.equal(response.status, 404);
    } finally {
      delete process.env.MCP_ENABLED;
    }
  });
});
