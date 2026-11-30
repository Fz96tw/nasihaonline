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

## Objective 6 — confirmed write tools

1. **[review] Confirmation = two-step call** (your decision), implemented in
   `web/lib/mcp/confirm.ts` and `write-tool.ts`. The first call validates exactly as the
   commit will, writes nothing, and returns a plain-language preview plus a token. The
   token lasts 10 minutes, is single-use, and is bound to the member, the tool and the
   *exact* arguments. Changing anything needs a new preview. Everything is re-validated at
   commit time.
2. **[review] Idempotency:** a committed result is stored for 24 h under the token, and
   under an optional client `idempotencyKey`. A retried commit returns the same result
   ("Already done earlier") instead of writing again.
3. **[review] Who you can message:** one recipient per call, by name or id. Recipients
   must be Directory-listed **or** someone you've already had a message or meeting
   request with. That's a little stricter than the web Inbox (which only checks the
   recipient's tier), so hidden members can't be cold-messaged via AI. Suspended members
   and tiers without the Inbox (Friend) are refused. An ambiguous name lists up to 6
   candidates with ids and asks the assistant to pick one with the member. It never
   guesses.
4. **[review] Limits:** every commit counts toward 30 writes/hour. A new conversation
   or meeting request with someone you've **never** contacted also counts toward a
   separate 10/day "cold outreach" limit. Replies, and new messages to people you've
   talked to before, don't.
5. **[review] Same effects as the web:** messages and replies use `sendMessage`, meeting
   requests `createMeetingRequest`, RSVPs `rsvpGoingToEvent` (idempotent) and the web
   toggle only to cancel a confirmed `going`, Library drafts `createKnowledgeItem(...,
   "draft")`. So notifications and emails are identical. **Refactor:** contribution
   logging was inline in `POST /api/contributions/earn`. I moved it unchanged into
   `logSelfReportedContribution()` in `contributions-server.ts`, and the route and MCP now
   both call it. All 288 existing unit tests still pass.
6. **[review] Knowledge Hours stay human-confirmed:** `meeting_request_create` shows the
   `expert_consultation` cost and your balance in the preview, and charges nothing (hours
   move only when the recipient accepts on the web). `hours_log_contribution` only ever
   creates a **pending** entry. No MCP tool confirms, approves, adjusts, accepts or
   publishes anything, and a test asserts no tool name even suggests it.
7. **[review] Library drafts:** plain text is converted to paragraphs, and drafts are
   always public-visibility with no licence or de-identification ticked. The member
   finishes and submits on the web (the preview and result link to the edit page).
   Restricted-visibility drafts and file attachments aren't supported via MCP.
8. **[review] Reading a conversation marks it read**, same as opening it on the website.
   `inbox_get_conversation` covers direct messages only. Meeting requests and group
   messages show in the list with a link to the site.
9. **[review] Audit:** previews log as `needs_confirmation` and commits as `ok` in
   `McpCallLog`, both with the OAuth client id and the target entity.
10. **Test-data note:** a crashed test run left 19 `test_mcp_*` users and 2 rate-card
    rows in **`nasiha_scratch_test` only**. I removed them, and the test teardown is
    fixed.

## Objective 7 — forums and comments

1. **[review] Commentable items** (inventory recorded in `docs/mcp-design.md` §4.3):
   Library items (including blog posts), Events and From the Web articles. On the web,
   each gets an on-demand discussion thread, and a "comment" is a post in it.
   `comment_create` starts the discussion if needed, as the web's "Start a discussion"
   button does. Announcements and surveys have no comments on the web. Peer review is
   objective 8.
2. **[review] No "via AI assistant" marker** on posts: they appear exactly like the
   member's own web posts. Add one later if you want transparency to readers.
3. **[review] Clinical Discussions de-identification:** the web form has a required
   checkbox. Through MCP, the preview for that forum says "by confirming, the member
   also confirms all patient information has been de-identified", and the commit sets
   the flag. Other forums don't need it.
4. **[review] New threads via MCP are always community-visible.** Invited and private
   threads, topics beyond ids, and editing or deleting your own posts are not supported
   yet (follow-up candidates).
5. **[review] No "locked/archived" thread state exists** in the app. Removed threads and
   posts are refused or shown as `[removed]`, and invited threads and restricted items are
   "not found" to non-members of the audience.
6. **[review] Post limits:** forum posts count toward the same 30 writes/hour as other
   writes, much stricter than reads (60/min). Refusals say "You've reached the hourly
   limit for actions through AI assistants".
7. **[review] Search:** keyword search uses the existing Meilisearch forum index, and
   every hit is re-checked with `getForumThreadDetail` for this member before it's
   returned. Without a keyword, it lists recent threads across your forums.
8. **Test side effect (harmless):** forum writes in tests enqueue the same
   `search-index-sync` job as the web, and the queue ignores the Redis db number, so the
   homelab worker may pick it up. For a scratch-DB thread id, the worker deletes a
   non-existent search document, which is a no-op. I added `closeSearchIndexQueue()` to
   `lib/queues/search-index-queue.ts` so tests exit cleanly.

## Objective 8 — peer review

1. **[review] Tools:** `review_list_mine` (submitted / invited to review / open calls),
   `review_get_item` and `review_add_feedback` (confirmed). Names follow the design doc.
2. **[review] Access is exactly the web's.** `getReviewItemDetail` gives full access to
   the submitter, invited reviewers and moderators/admins. Any other member sees only an
   open community call's summary (title, description, submitter), as the web detail page
   shows, and never its attachments, links or feedback. They can't post feedback.
3. **[review] Same side effects as the web:** feedback goes through `postReviewComment`
   plus the review index sync. The submitter and invitees get `peer_review_comment`, and
   (web rule) a reviewer's feedback can log a **pending** Knowledge Hours entry that the
   submitter must confirm. The preview tells the member this.
4. **[review] Not included:** volunteering for an open call, accepting volunteers,
   closing or publishing a review to the Library. Those stay on the website.

## Objective 9 — admin and Steward tools

1. **[review] Changes objective 3, item 2:** admin and Steward tools are now **hidden**
   from `tools/list` and refused for members without that role (SDK `disable()`), as this
   objective requires. Member-level tools are still listed to everyone.
2. **[review] Roles, not OAuth scopes:** Clerk can't issue `admin:*` scopes (fixed scope
   list), so access is the member's **live** NASIHA role, re-read from Postgres on every
   request. A token that *asked* for admin scopes changes nothing, and demoting an admin
   takes effect on their next call (tested).
3. **[review] Tools:** `admin_list_pending_applications` (admin),
   `steward_list_queue` and `steward_get_pending_item` (moderator or admin), and
   `admin_kpi_report` (admin). All are read-only with `readOnlyHint`. Approve, reject,
   publish and remove stay in the admin UI.
4. **[review] Applications output** has name, title, country, LinkedIn, how they heard,
   referrer, "why join" (truncated), status and a computed `missingFields` list. It has
   **no email or phone**: the assistant doesn't need them to summarize for the Board.
5. **[review] KPI report has no custom date range.** It returns exactly the three
   reports on `/admin/reports` with their fixed windows. A range would need new report
   queries, so it's left as a follow-up.
6. **[review] Steward pre-read** returns the pending submission's full text (plain,
   capped at 20k) and up to 5 possible duplicates from the Library search index.
7. **[review] Audit:** besides `McpCallLog`, every admin/Steward tool call writes
   `mcp.admin_read` to the admin Activity Log (label added), with the tool and client id.

## Objective 10 — guide, admin view and launch prep

1. **[review] Public guide at `/ai-assistants`** (marketing layout). It covers what an
   assistant can do, privacy (states the "same as web" consent decision in plain
   words), confirmation, connection steps, and disconnecting. It's linked from Settings →
   AI Apps and from the admin page. While the switch is off it shows a "not switched on
   yet" notice. It is **not in the sitemap** yet. Add it at launch if you want it indexed.
2. **[needs you] Connection steps are generic.** I can't check the current Claude/ChatGPT
   menus from here, so the page says "look for connectors or MCP". Adjust after your live
   test.
3. **[review] Admin page `/admin/ai-assistants`** (linked from the admin index under
   Communications). It has the site-wide on/off switch (writes `mcp.enabled`/
   `mcp.disabled` to the Activity Log), connected members, members active in the last 30
   days, total calls, error rate, and a calls-per-tool table with previews, refusals,
   rate-limited and errors. Admin-only; screenshots checked on desktop and mobile.
4. **[review] 90-day `McpCallLog` retention:** a daily timer in `scripts/worker.ts`
   deletes old rows. It's idempotent, so several workers are harmless.
5. **[needs you] Launch announcement** is a draft file only,
   `docs/mcp-launch-announcement.md`. Nothing was posted. Post it yourself from admin →
   Announcements when ready.
6. **[needs you] Compatibility matrix** `docs/mcp-compatibility.md`: the automated
   SDK-client column is filled in; the Claude/ChatGPT/Inspector columns are for your live
   test.
7. **QA side effect, cleaned up:** a second throwaway dev-instance Clerk user was used
   for the admin-page screenshots. It was promoted to admin **in the scratch DB only**,
   and the local `nasiha` DB copy made by the webhook stayed a plain member, removed by
   the webhook when I deleted the Clerk user. Verified: 0 leftover users, announcements
   or notifications.

---

## Your launch checklist (in order)

1. Review this file and the commits on `feature/mcp-server`, then merge to `main`.
2. **Clerk Dashboard** (both instances): `web/README.md` → "NASIHA MCP server: Clerk
   Dashboard setup". Then confirm `registration_endpoint` appears at
   `/.well-known/oauth-authorization-server`, and that a real access token carries
   `aud` = `https://nasihaforyou.org/mcp` (decode at jwt.io).
3. Deploy as usual (migrations `20261128170000_mcp_client_grants` and
   `20261128180000_mcp_call_logs` are additive). MCP stays **off**.
4. Paste `vps/nginx/mcp-location.conf` into nginx-proxy-manager (nasihaforyou.org →
   Advanced).
5. Turn AI assistant access on in admin → AI Assistants, run the live checks in
   `docs/mcp-compatibility.md` with your own account, then accept or reject objectives
   2–10 in Planwright.
6. Post the launch announcement draft.

## After the unattended run

1. **AI assistant use now counts as activity** (owner request, 2026-11-29). An accepted
   `/mcp` request updates `User.lastActiveAt` ("Last seen" on Admin → Users), with the
   same 5-minute throttle as website visits (shared helper `web/lib/last-active.ts`). So
   members who use NASIHA only through an assistant don't look inactive and don't get
   the Weekly Digest's lapsed-member emails. Refused requests don't count.
2. **Clerk needed one more setting:** register the MCP server URL(s) under Agents → MCP
   servers, or turn on **Include Audience** under OAuth applications → Settings.
   Otherwise Clerk issues tokens with an empty `aud` and `/mcp` refuses them (seen and
   fixed on the test site). Documented in `web/README.md`.
3. **DCR stays off** (owner decision, 2026-11-29). Clerk marks it deprecated for
   security reasons; Claude and ChatGPT both connect via CIMD. Client admission: "Any
   compatible CIMD client". `web/README.md` updated.
4. **Refusal logging:** `/mcp` now logs why a request was refused (token format and
   claims, or the member-gate reason), never the token itself.
5. **`events_create_draft`** (owner request, 2026-11-29; owner chose drafts only). An
   assistant can save a new event, hosted by the member, as a private draft. It's
   validated with the web's `draftEventSchema` and saved via `createEvent(…, "draft")`,
   so nobody is notified until the member publishes from `/calendar/<id>/edit`. Same
   tier gate as the web (`EVENT_SUBMISSION_TIERS`). Only staff can tag `"all"`
   communities. **[review]** Scope is kept small on purpose: community-visible events
   only. Invite-only events, invitees, co-hosts, categories, the banner and the
   waiting-room message are all set on the web before publishing. Communities are given
   by name or slug. With no `meetingUrl`, the built-in conference room is used (the web
   form's default). A weekly repeat with no days given defaults to the start date's
   weekday in the event's time zone.
