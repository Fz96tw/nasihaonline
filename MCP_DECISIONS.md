# NASIHA MCP Server — decisions log (unattended run)

Decisions I (Claude) made on my own while building the MCP initiative on branch
`feature/mcp-server`, for your review. Each says what I decided, why, and what to do
if you disagree. Your own decisions are in `docs/mcp-design.md` §5 and aren't repeated here.

Status legend: **[needs you]** = something only you can do (dashboard, live test,
deploy); **[review]** = a judgement call you may want to change.

---

## Global

- **Nothing pushed, merged or deployed.** All work is local commits on
  `feature/mcp-server`. Production (:3010, VPS) and the local `nasiha` database were
  never touched. Migrations and DB tests ran only against `nasiha_scratch_test`.
- **Migrations are additive only** (new table/columns with defaults), so they're safe to
  `migrate deploy` on prod when you merge.
- **MCP ships switched off.** `SiteSettings.mcpEnabled` defaults to `false`; merging
  and deploying changes nothing for members until an admin turns it on.

## Objective 2 — Clerk OAuth + Connected apps

1. **[review] Option B implemented** (your call). Tokens are verified in
   `web/lib/mcp/token.ts` with `jose` against Clerk's JWKS. It checks issuer, expiry,
   `aud` = resource URL and the `profile` scope. No Next 15/Clerk 7 upgrade and no
   `@clerk/mcp-tools`.
2. **[review] Opaque tokens are rejected.** Clerk's opaque OAuth tokens can't be
   audience-checked, so `/mcp` requires JWT access tokens (Clerk Dashboard toggle
   "Generate access tokens as JWTs", confirmed to exist in Clerk's Jan 2026 changelog).
   Trade-off: Clerk can't instantly invalidate a JWT. That's covered by our own app-side
   revocation (item 4), which takes effect on the next call.
3. **[needs you] Unverified: whether Clerk's JWT access tokens carry `aud`.** If they
   don't, every call fails closed with "Access token was not issued for this server".
   That's safe, but it means option A (upgrade) or a Clerk support question. Check after
   the dashboard setup by decoding one token (jwt.io) and looking for `aud`.
4. **[review] Revocation is app-side.** Clerk's Backend API (v2.33) has no
   per-user consent list/revoke, so I added `McpClientGrant` (one row per member+client).
   "Disconnect" in Settings sets `revokedAt`; `/mcp` refuses that client for that member
   on its next call. "Allow again" un-revokes it. Re-authorizing in the AI app does
   *not* un-revoke it, because the client ID is the same. That's deliberate, so a
   disconnect can't be undone from inside the AI app.
5. **[review] Member-gate denials are 403, not 401.** That covers suspended, applicant,
   no account, revoked client and kill switch. A 401 makes AI clients restart the OAuth
   flow in a loop, and the token is valid anyway. Missing or invalid tokens are 401 with a
   `WWW-Authenticate` challenge.
6. **[review] No account auto-sync.** Unlike the web app's `getSessionUser()`, `/mcp`
   never calls `syncUserFromClerk`. A Clerk user with no NASIHA `User` row is refused.
   The member must have signed in to the website at least once.
7. **[review] Activity Log entries are by the member,** not an admin
   (`mcp.client_connected` / `mcp.client_revoked` / `mcp.client_restored`, entity
   `McpClientGrant`). I added an "AI Assistants" filter to `/admin/activity`.
8. **[review] Settings tab named "AI Apps"** ("Connected AI apps" section), placed
   after Privacy Control.
9. **[review] Client display name** comes from the MCP `clientInfo.name` the app sends.
   It's best-effort, and falls back to "Unnamed AI app" plus the client ID.
10. **[review] `lastUsedAt` is updated at most every 5 minutes** per grant, to avoid a
    DB write on every tool call.
11. **[needs you] Clerk Dashboard steps** are listed in `web/README.md` → "NASIHA MCP
    server: Clerk Dashboard setup": create the OAuth app, turn on DCR and public clients
    (CIMD), set default scope `profile`, keep the consent screen on and branded, and
    turn on JWT access tokens.
12. **[needs you] Live-client acceptance criteria are untested.** That's end-to-end
    OAuth with Claude.ai, ChatGPT and MCP Inspector, the consent screen, and
    `registration_endpoint`. They need the dashboard setup plus a deployed HTTPS URL.
