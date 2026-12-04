import assert from "node:assert/strict";
import { before, describe, test } from "node:test";
import { SignJWT, createLocalJWKSet, exportJWK, generateKeyPair, type JWTVerifyGetKey } from "jose";
import { readBearerToken, verifyAccessToken, wwwAuthenticate } from "./token.ts";

const ISSUER = "https://clerk.example.test";
const AUDIENCE = "https://nasiha.example.test/mcp";

let keys: JWTVerifyGetKey;
let privateKey: CryptoKey;
let otherPrivateKey: CryptoKey;

before(async () => {
  const pair = await generateKeyPair("RS256");
  const other = await generateKeyPair("RS256");
  privateKey = pair.privateKey;
  otherPrivateKey = other.privateKey;
  const jwk = { ...(await exportJWK(pair.publicKey)), kid: "k1", alg: "RS256" };
  keys = createLocalJWKSet({ keys: [jwk] });
});

function sign(
  claims: Record<string, unknown>,
  opts: { key?: CryptoKey; issuer?: string; audience?: string | string[] | null; expiresIn?: string | number } = {},
) {
  let jwt = new SignJWT({ client_id: "client_abc", scope: "profile email", ...claims })
    .setProtectedHeader({ alg: "RS256", kid: "k1" })
    .setSubject((claims.sub as string) ?? "user_123")
    .setIssuer(opts.issuer ?? ISSUER)
    .setIssuedAt()
    .setExpirationTime(opts.expiresIn ?? "10m");
  if (opts.audience !== null) jwt = jwt.setAudience(opts.audience ?? AUDIENCE);
  return jwt.sign(opts.key ?? privateKey);
}

const verify = (token: string) =>
  verifyAccessToken(token, { issuer: ISSUER, audience: AUDIENCE, requiredScopes: ["profile"], keys });

describe("MCP access-token verification", () => {
  test("[AC:ce6e258a:ac_5] accepts a Clerk JWT for our resource with the profile scope", async () => {
    const result = await verify(await sign({}));
    assert.equal(result.ok, true);
    if (!result.ok) return;
    assert.equal(result.clerkUserId, "user_123");
    assert.equal(result.clientId, "client_abc");
    assert.deepEqual(result.scopes, ["profile", "email"]);
  });

  test("accepts azp when client_id is absent, and an audience array containing us", async () => {
    const result = await verify(await sign({ client_id: undefined, azp: "client_xyz" }, { audience: ["other", `${AUDIENCE}/`] }));
    assert.equal(result.ok, true);
    if (result.ok) assert.equal(result.clientId, "client_xyz");
  });

  test("[INV:mcp-auth-fail-closed] [AC:ce6e258a:ac_4] rejects a token issued for a different audience (any other Clerk OAuth token)", async () => {
    const result = await verify(await sign({}, { audience: "https://some-other-app.test" }));
    assert.deepEqual(result, { ok: false, error: "invalid_token", description: "Access token was not issued for this server" });
  });

  test("[INV:mcp-auth-fail-closed] [AC:ce6e258a:ac_4] rejects a token with no audience at all", async () => {
    const result = await verify(await sign({}, { audience: null }));
    assert.equal(result.ok, false);
  });

  test("rejects an expired token", async () => {
    const result = await verify(await sign({}, { expiresIn: Math.floor(Date.now() / 1000) - 120 }));
    assert.deepEqual(result, { ok: false, error: "invalid_token", description: "Access token expired" });
  });

  test("rejects a wrong issuer and a token signed by an unknown key", async () => {
    assert.equal((await verify(await sign({}, { issuer: "https://evil.test" }))).ok, false);
    assert.equal((await verify(await sign({}, { key: otherPrivateKey }))).ok, false);
  });

  test("[INV:mcp-auth-fail-closed] rejects opaque (non-JWT) tokens instead of skipping the audience check", async () => {
    const result = await verify("oat_opaque_token_value");
    assert.deepEqual(result, { ok: false, error: "invalid_token", description: "Access token must be a JWT" });
  });

  test("[AC:ce6e258a:ac_5] reports insufficient_scope when profile is missing", async () => {
    const result = await verify(await sign({ scope: "email" }));
    assert.deepEqual(result, { ok: false, error: "insufficient_scope", description: "Missing scope: profile" });
  });
});

describe("Bearer parsing and WWW-Authenticate", () => {
  test("reads only well-formed Bearer headers", () => {
    assert.equal(readBearerToken("Bearer abc.def.ghi"), "abc.def.ghi");
    assert.equal(readBearerToken("bearer abc"), "abc");
    assert.equal(readBearerToken("Basic abc"), null);
    assert.equal(readBearerToken(null), null);
  });

  test("challenge names the protected-resource metadata, scope and error", () => {
    assert.equal(
      wwwAuthenticate({
        resourceMetadataUrl: "https://nasiha.example.test/.well-known/oauth-protected-resource/mcp",
        requiredScopes: ["profile"],
        error: "invalid_token",
        description: 'Access "token" expired',
      }),
      'Bearer resource_metadata="https://nasiha.example.test/.well-known/oauth-protected-resource/mcp", scope="profile", error="invalid_token", error_description="Access token expired"',
    );
  });
});
