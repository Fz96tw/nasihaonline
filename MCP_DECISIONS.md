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

## Objective 3 — `/mcp` server skeleton

1. **[review] SDK v2's own `createMcpHandler`** (`@modelcontextprotocol/server` 2.4) instead
   of Vercel's `mcp-handler`. It's a web-standard fetch handler that drops straight into a
   Next route, serves spec 2026-07-28 *and* stateless 2025-era clients
   (`legacy: "stateless"`), and needs one dependency fewer. A fresh `McpServer` is built
   per request for the acting member.
2. **[review] Every tool is listed to every member.** A member calling a tool their role
   doesn't allow gets a clear refusal ("only available to NASIHA admins") instead of
   "unknown tool". `nasiha_whoami` lists the tools they *can* use. Alternative: hide
   unpermitted tools from `tools/list`, which is a one-line filter in `lib/mcp/server.ts`.
3. **[review] Rate limits** (constants in `web/lib/mcp/limits.ts`): 60/min and 1,000/day
   per member, 600/min per OAuth client across all members, 120/hour for admin tools,
   30/min per IP for unauthenticated requests. They're answered as a tool error with a
   retry time; unauthenticated ones get HTTP 429.
4. **[review] `McpCallLog`** stores member, client, tool, outcome, target type/id and
   duration. It never stores arguments or content. Only `tools/call` is logged, not
   `tools/list` or discovery.
5. **[needs you] Proxy config isn't applied.** nginx-proxy-manager's config isn't in
   git. Paste `vps/nginx/mcp-location.conf` into the nasihaforyou.org proxy host's
   *Advanced* tab. It gives `/mcp` its own location block, turns buffering off, sets a
   310 s read timeout and a 1 MiB body cap. The route also sends `X-Accel-Buffering: no`,
   so streaming works even before you paste it.
6. **[review] `MCP_ONLY=1`** env makes an instance serve only `/mcp`, `.well-known` and
   `/api/health`. That's how to start an MCP-only instance (`docs/Nasiha_MCP_Runbook.md`).
   Optional `MCP_*` env pass-throughs were added to both compose files; all have safe
   defaults, so the deployed `.env` needs no change.
7. **[review] The in-process event bus** that `createMcpHandler` creates is only used for
   `subscriptions/listen` change notifications, which we don't publish. There's no
   per-member state in process, so the "no in-process state" rule holds.
8. **[review] 90-day `McpCallLog` pruning** is deferred to objective 10 (launch), along
   with the admin on/off toggle page for `SiteSettings.mcpEnabled`. Until then the switch
   is off and can only be changed in the DB.
9. **[needs you] AC "MCP Inspector session in production-like config"** was covered by
   the official SDK client driving the real route handler in-process (`lib/mcp/route.db.test.ts`)
   and by a production build served on :3011. A real Inspector session against Clerk
   needs the dashboard setup and HTTPS.
10. **[review] Live check of your Clerk dev instance** (2026-11-28, via the relay on :3011):
    `registration_endpoint` is **missing**, so DCR isn't enabled yet. `scopes_supported` is
    Clerk's fixed list (openid, profile, email, public_metadata, private_metadata,
    offline_access), which confirms there are no custom scopes.
11. **QA side effect, cleaned up:** the screenshot run created a throwaway dev-instance
    Clerk user (`mcp-qa-…@example.com`). The Clerk webhook synced it into the local
    `nasiha` DB as a user and profile row, with no announcements or notifications. Deleting
    the Clerk user removed the row through the webhook, and I checked that it's gone.

## Objective 4 — read-only tools

1. **[review] Tool names follow the design doc** (`directory_search_members`,
   `directory_get_member`, `library_search`, `library_get_item`, `events_list`,
   `events_get`, `hours_get_balance`, `hours_get_ledger`), not the objective's shorthand
   (`search_members`, `get_my_hours`). Hours is split into balance and ledger, so the
   ledger can be paged.
2. **[review] Every tool reuses the web app's own queries.** That's
   `getDirectoryMembers`/`searchDirectoryMembers`, `getPublishedKnowledgeItems`/`ById`,
   `getEventsForViewer`/`getMemberEventById` and `getContributionSummary`/`History`, so
   visibility can't drift from the website. "Privileged" (sees restricted Library items)
   = moderator or admin, the same as the Library pages.
3. **[review] Never returned:** avatars, emails, signed file/recording URLs, meeting links
   or LiveKit rooms, event rosters. Library attachments are listed by name and type only.
   Blog bodies are returned as plain text, capped at 20,000 characters.
4. **[review] Dropped from the design:** the Library `tags` filter (the browse query has
   no tag filter), and returning a contributor's *own pending/draft* items. The web
   detail page doesn't show those either; members see them on `/library/mine`.
5. **[review] Events:** upcoming only, matching the web listing (now → +6 months). The
   date range can be up to 180 days. `scope: "mine"` means RSVP'd *going*. Event links
   point at `/calendar/<id>` with `?occurrence=` for recurring events.
6. **[review] Directory filters** are applied after the visibility gate: skills,
   interest areas, country, tier, open-to, availability format, community (including
   members who follow all communities). Free-text `query` uses the existing Meilisearch
   profile index.
7. **[needs you] AC "manual check from Claude"** (find a Healthcare member / Library
   search from a real Claude session) needs the Clerk setup and a deployment.

## Objective 5 — "What did I miss"

1. **[review] Tool name `activity_whats_new`** (design doc), not `get_activity_digest`.
2. **[review] Sources:** the member's own notifications (inbox messages, meeting-request
   changes, mentions, invitations, Knowledge Hours) plus the What's New feed with the
   member as viewer (announcements, events, forum threads, Library, peer reviews, surveys,
   From the Web, group messages). Both already apply every visibility rule, so nothing new
   is exposed.
3. **[review] Default "since":** the member's previous successful catch-up (from
   `McpCallLog`). If there isn't one, their last web visit, but only if that was more than
   12 h ago, since a visit 5 minutes ago would make the answer "nothing". Otherwise the
   last 7 days. It's capped at 30 days back. The answer says which rule applied
   (`sinceSource`) so the assistant can tell the member.
4. **[review] Ordering:** personal items first, unread before read, then newest. Feed
   groups are newest-activity first (the feed's own sort key). 8 items per group by
   default (max 25), with `total` and `truncated` per group. It scans at most 300 feed
   items; `scannedAllActivity: false` means there was more.
5. **[needs you] AC "manual check from Claude"** needs the Clerk setup and a deployment.
