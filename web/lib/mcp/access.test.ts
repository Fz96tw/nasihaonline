import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { decideMcpAccess, permissionsForRole, type McpRole } from "./access.ts";
import { frontendApiFromPublishableKey, getMcpConfig, isMcpRouteEnabled, protectedResourceMetadata } from "./config.ts";

const member = (role: McpRole, suspended = false) => ({ id: "u1", role, suspended });

describe("MCP member gate", () => {
  test("[AC:ce6e258a:ac_4] a Clerk identity with no NASIHA user row is refused (no account is created)", () => {
    const decision = decideMcpAccess({ mcpEnabled: true, user: null, grant: null });
    assert.equal(decision.ok, false);
    if (!decision.ok) assert.equal(decision.reason, "no_account");
  });

  test("[AC:ce6e258a:ac_4] guests, applicants and suspended members are refused", () => {
    for (const role of ["guest", "applicant"] as const) {
      const decision = decideMcpAccess({ mcpEnabled: true, user: member(role), grant: null });
      assert.equal(decision.ok, false);
      if (!decision.ok) assert.equal(decision.reason, "not_member");
    }
    const suspended = decideMcpAccess({ mcpEnabled: true, user: member("member", true), grant: null });
    assert.equal(suspended.ok, false);
    if (!suspended.ok) assert.equal(suspended.reason, "suspended");
  });

  test("[AC:ce6e258a:ac_6] a revoked client is refused on its next call", () => {
    const decision = decideMcpAccess({ mcpEnabled: true, user: member("member"), grant: { revokedAt: new Date() } });
    assert.equal(decision.ok, false);
    if (!decision.ok) {
      assert.equal(decision.reason, "client_revoked");
      assert.equal(decision.status, 403);
    }
  });

  test("the site-wide kill switch refuses everyone, admins included", () => {
    const decision = decideMcpAccess({ mcpEnabled: false, user: member("admin"), grant: null });
    assert.equal(decision.ok, false);
    if (!decision.ok) assert.equal(decision.reason, "disabled");
  });

  test("[INV:mcp-live-role-permissions] [AC:ce6e258a:ac_5] permissions come from NASIHA roles, not OAuth scopes", () => {
    assert.deepEqual(permissionsForRole("member"), ["member", "self"]);
    assert.deepEqual(permissionsForRole("moderator"), ["member", "self", "steward"]);
    assert.deepEqual(permissionsForRole("admin"), ["member", "self", "steward", "admin"]);
    assert.deepEqual(permissionsForRole("applicant"), []);
    const ok = decideMcpAccess({ mcpEnabled: true, user: member("moderator"), grant: { revokedAt: null } });
    assert.deepEqual(ok, { ok: true, permissions: ["member", "self", "steward"] });
  });
});

describe("MCP config", () => {
  test("derives the Clerk issuer from the publishable key", () => {
    const key = `pk_live_${Buffer.from("clerk.nasihaforyou.org$").toString("base64")}`;
    assert.equal(frontendApiFromPublishableKey(key), "clerk.nasihaforyou.org");
    assert.equal(frontendApiFromPublishableKey("sk_live_nope"), null);
    const config = getMcpConfig({ NEXT_PUBLIC_APP_URL: "https://nasihaforyou.org/", NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY: key });
    assert.deepEqual(config, {
      resourceUrl: "https://nasihaforyou.org/mcp",
      issuer: "https://clerk.nasihaforyou.org",
      jwksUrl: "https://clerk.nasihaforyou.org/.well-known/jwks.json",
      resourceMetadataUrl: "https://nasihaforyou.org/.well-known/oauth-protected-resource/mcp",
      requiredScopes: ["profile"],
    });
  });

  test("explicit MCP_* env overrides win, and a missing issuer throws", () => {
    const config = getMcpConfig({ MCP_RESOURCE_URL: "https://mcp.example.test/mcp", MCP_OAUTH_ISSUER: "https://auth.example.test/" });
    assert.equal(config.resourceUrl, "https://mcp.example.test/mcp");
    assert.equal(config.issuer, "https://auth.example.test");
    assert.throws(() => getMcpConfig({}));
  });

  test("[AC:ce6e258a:ac_2] protected-resource metadata points clients at Clerk", () => {
    const config = getMcpConfig({ NEXT_PUBLIC_APP_URL: "https://nasihaforyou.org", MCP_OAUTH_ISSUER: "https://clerk.nasihaforyou.org" });
    assert.deepEqual(protectedResourceMetadata(config), {
      resource: "https://nasihaforyou.org/mcp",
      authorization_servers: ["https://clerk.nasihaforyou.org"],
      scopes_supported: ["profile"],
      bearer_methods_supported: ["header"],
      resource_name: "NASIHA",
    });
  });

  test("MCP_ENABLED switches the routes off per instance", () => {
    assert.equal(isMcpRouteEnabled({}), true);
    assert.equal(isMcpRouteEnabled({ MCP_ENABLED: "1" }), true);
    assert.equal(isMcpRouteEnabled({ MCP_ENABLED: "false" }), false);
    assert.equal(isMcpRouteEnabled({ MCP_ENABLED: "0" }), false);
  });
});
