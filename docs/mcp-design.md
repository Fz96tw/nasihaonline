# NASIHA MCP Server — Design

Status: **Approved design** (objective 1 of the *NASIHA MCP Server* initiative), 2026-11-28.
Owner decisions in §5 were approved by the site owner on 2026-11-28.

This doc fixes the scope, security model and versions for objectives 2–10. Each later
objective should read it before starting and update it if a decision changes.
Also pushed to Planwright as the context file `mcp-design.md` — keep the two in sync.

---

## 1. What we're building

A remote MCP server at `https://nasihaforyou.org/mcp` that lets a member connect their own
AI assistant (Claude, ChatGPT, etc.) to their NASIHA account. Every tool runs **as that
member** and goes through the same visibility and permission checks as the web app. Nothing
the member couldn't see on nasihaforyou.org is ever returned, and nothing they couldn't do
there is ever allowed.

Positioning: the authenticated, consent-respecting way to use NASIHA content with AI,
as opposed to public crawlers scraping it (see §5.2).

---

## 2. Versions targeted (verified against live docs 2026-11-28)

| Thing | Target | Notes |
|---|---|---|
| MCP specification | **2026-07-28** | Current revision (previous: 2025-11-25). Stateless core: no `initialize` handshake, no `Mcp-Session-Id`; `server/discover` required; Multi Round-Trip Requests replace server-initiated elicitation; DCR deprecated in favour of Client ID Metadata Documents (CIMD). |
| Transport | **Streamable HTTP** (POST) | HTTP+SSE transport is deprecated. No SSE resumability in 2026-07-28. |
| MCP TypeScript SDK | **`@modelcontextprotocol/server` 2.4.x** | v2 stable line, implements 2026-07-28, requires Node ≥ 20 (our Docker image is `node:20-alpine`). Replaces v1 `@modelcontextprotocol/sdk` (1.32.x) — do not use v1 for new code. |
| Route adapter | ~~`mcp-handler` 2.4.x~~ → **SDK v2's own `createMcpHandler`** (as built) | A web-standard fetch handler that drops into a Next route, serves 2026-07-28 plus stateless 2025-era clients; one dependency fewer than `mcp-handler`. |
| Clerk (current app) | `@clerk/nextjs` 6.39.5 / `@clerk/backend` 2.33.5 | Supports `acceptsToken: 'oauth_token'`, but has **no audience check** for OAuth tokens. |
| Clerk MCP helpers | `@clerk/mcp-tools` 1.0.0 | Its Next.js path (`withClerkMcpAuth`) needs `@clerk/nextjs` ≥ 7.9.5 and Next ≥ 15.2.8. **We can't use it without upgrading Next 14 → 15 and Clerk 6 → 7** (see §3.3). |

Sources: [MCP 2026-07-28 changelog](https://modelcontextprotocol.io/specification/2026-07-28/changelog),
[Clerk: Build an MCP server (Next.js)](https://clerk.com/docs/nextjs/guides/ai/mcp/build-mcp-server),
npm registry (`npm view`) on 2026-11-28.

---

## 3. Authorization on Clerk

Decision 2026-11-27: NASIHA stays on Clerk. This initiative does not depend on the
self-hosted auth migration.

### 3.1 Roles in the OAuth flow

- **Authorization server:** Clerk (our instance's OAuth provider). Issues access tokens.
- **Resource server:** NASIHA's `/mcp` route. Only validates tokens; never issues them.
- **Client:** the member's AI assistant.

### 3.2 Clerk features used

| Feature | Use |
|---|---|
| OAuth application (Clerk Dashboard → OAuth applications) | Required. |
| **Client ID Metadata Documents** ("Allow public clients to connect") | Primary client-registration path per spec 2026-07-28. |
| **Dynamic Client Registration** | Also enabled, for older clients that don't support CIMD (deprecated in spec but still widely used). |
| Consent screen | Clerk's hosted consent screen, shown on first connect. |
| Default scopes | Set to `profile` so clients that request no scopes still get a usable token. |
| OAuth access tokens as JWTs | Enabled, so we can verify signature + `aud` locally (§3.3). |
| Backend API: list / revoke a user's OAuth grants | Drives the "Connected apps" page in Settings (objective 2). |

**Scopes.** Clerk's OAuth provider offers its built-in scopes (`profile`, `email`, etc.).
None of Clerk's guides describe custom per-resource scopes, so we treat them as
unsupported. We require only `profile`. **Per-tool permissions are enforced by NASIHA's own
RBAC** (§4), not by OAuth scopes. Objective 2 re-checks this; if Clerk adds custom scopes,
we can add a `nasiha:write` scope later without changing tool code.

### 3.3 Token verification — open implementation choice for objective 2

`withClerkMcpAuth` (from `@clerk/mcp-tools`) checks the token's signature, expiry,
`aud` = our resource URL, and required scopes. Without the `aud` check, *any* OAuth token
our Clerk instance issued (to any client, for any purpose) would be accepted. That check
is mandatory.

Two ways to get it:

- **A. Upgrade first:** Next 14 → 15 and `@clerk/nextjs` 6 → 7, then use `@clerk/mcp-tools`
  as documented. Cleanest, but the Next 15 upgrade touches the whole app (async
  `cookies()`/`headers()`/`params`) and carries production risk unrelated to MCP.
- **B. Verify ourselves on the current stack (recommended):** Clerk issues JWT access
  tokens. A small `lib/mcp/auth.ts` verifies them with `jose` against our Clerk instance's
  JWKS, and checks `iss`, `exp`, `aud` includes `MCP_RESOURCE_URL`, and `scope` contains
  `profile`. It also serves `/.well-known/oauth-protected-resource/mcp` by hand (a static
  JSON document), and optionally `/.well-known/oauth-authorization-server` as a relay of
  Clerk's metadata for older clients. About 100 lines, well-specified by RFC 9728, and
  no framework upgrade. Swap to `@clerk/mcp-tools` whenever the app moves to Next 15.

Recommendation: **B**. Objective 2 confirms that Clerk's JWT access tokens carry `aud` (it
should, given `withClerkMcpAuth` relies on it). If they don't, fall back to A.

**Decided 2026-11-28: option B** (owner). Implemented in objective 2:
`web/lib/mcp/token.ts` (JWT verification, fails closed on opaque or audience-less
tokens), `web/lib/mcp/access.ts` (member gate + role→permission mapping),
`web/lib/mcp/authenticate-server.ts` (the single entry point `/mcp` calls), and
`McpClientGrant` for app-side per-client revocation (Clerk's Backend API has no per-user
consent revoke). **Scopes:** only `profile` is required. Every per-tool permission comes
from the NASIHA role via `permissionsForRole()`, keyed on member + client grant.
Open: confirm in a live token that Clerk populates `aud`.

### 3.4 Mapping a token to a NASIHA user

`sub` in the token = Clerk user ID → `User.clerkUserId`. Then apply the same gate as
`requireUser()` in `web/lib/auth.ts`:

- No local `User` row → refused (don't auto-sync from Clerk here; the member must have
  signed in to the web app at least once). As built, every member-gate denial is a **403**:
  the token is valid, and a 401 would loop the client through OAuth.
- `user.suspended` → 403.
- `user.role` in `guest` or `applicant` → 403. Only `member`, `moderator` and `admin` can
  use MCP.
- `SiteSettings.mcpEnabled` false → 403 for everyone (the kill switch, §5.4).

The resolved `UserModel` is passed to every tool as `actingUser`. **No tool reads the
session from cookies.** All existing `lib/*-server.ts` functions it calls must take the
user as an argument, not call `requireUser()` internally (objective 3 adds thin wrappers
where needed).

---

## 4. Tool catalog

> **As built (2026-11-28, branch `feature/mcp-server`), 32 tools.** Read:
> `nasiha_whoami`, `directory_search_members`, `directory_get_member`, `library_search`,
> `library_get_item`, `events_list`, `events_get`, `hours_get_balance`,
> `hours_get_ledger`, `activity_whats_new`, `inbox_list_conversations`,
> `inbox_get_conversation`, `forum_list_forums`, `forum_search_threads`,
> `forum_get_thread`, `comments_get`, `review_list_mine`, `review_get_item`.
> Confirmed writes: `inbox_send_message`, `inbox_reply`, `meeting_request_create`,
> `library_create_draft`, `events_rsvp`, `events_create_draft`, `hours_log_contribution`,
> `forum_create_thread`, `forum_reply`, `comment_create`, `review_add_feedback`.
> Admin/Steward (read-only, hidden from other roles): `admin_list_pending_applications`,
> `steward_list_queue`, `steward_get_pending_item`, `admin_kpi_report`. The tables
> below are the original design; the differences (dropped Library tag filter, split
> hours tools, inbox read tools, etc.) are explained in `MCP_DECISIONS.md` at the repo
> root.

### Conventions (apply to every tool)

- Names are `snake_case` with a domain prefix, and `tools/list` returns them in a fixed
  order (spec SHOULD).
- Inputs and outputs are Zod schemas, exposed as `inputSchema`/`outputSchema`. Results
  carry `structuredContent` plus a short text summary.
- Every result item includes a `url` to its page on nasihaforyou.org, so the member can
  open it in the app.
- **Never returned:** email addresses, phone numbers, signed storage/file URLs, LiveKit or
  Meet join tokens/links, guest invite links, internal moderation notes, or anything a
  web page for that viewer wouldn't show.
- Read tools set `annotations.readOnlyHint = true`. Write tools set `destructiveHint`
  where it applies.
- Pagination: `limit` (default 20, max 50) + opaque `cursor`.
- Errors: permission failures return a tool error "Not found or not visible to you"
  (never reveal that a restricted item exists).

### Permission levels

| Level | Who | Check |
|---|---|---|
| `member` | role ∈ {member, moderator, admin}, not suspended, MCP enabled | §3.4 gate (every tool) |
| `self` | `member`, and only the acting user's own data | query filtered by `actingUser.id`; no user-ID input |
| `steward` | Library Steward = role ∈ {moderator, admin} | `requireRole([Role.moderator, Role.admin])` equivalent, as the web review queue (`/api/admin/library/review-queue`) |
| `admin` | role = admin | `requireRole(["admin"])` equivalent |

### 4.1 Phase 1 — read-only (objectives 4 and 5)

| Tool | Inputs | Outputs | Permission | Permission check (reuses) |
|---|---|---|---|---|
| `nasiha_whoami` | none | `{ id, name, role, tier, communities[], url }` | `member` | §3.4 gate only |
| `directory_search_members` | `query?` (string, ≤200), `skills?[]`, `interestAreas?[]`, `country?`, `tier?`, `openTo?[]`, `limit`, `cursor` | list of directory cards: `{ id, name, tier, titleSpecialty?, countryRegion?, city?, careerStage, skills[], expertiseAreas, interestAreas, learningTopics, availability, openTo, bio, linkedinUrl?, url }` | `member` | `searchDirectoryMembers` / `getDirectoryMembers` in `lib/members-server.ts`: `listInDirectory = true`, tier ∈ `DIRECTORY_TIERS`, not suspended, specialty/location omitted when `showSpecialtyLocation = false`. Same fields as the web directory card (§5.3), minus the avatar URL. |
| `directory_get_member` | `memberId` | one directory card (as above) + `sharedContext` (shared communities/interests with the viewer) | `member` | `getDirectoryMemberById` + `getSharedContext`; a hidden member is "not found". |
| `library_search` | `query?`, `communityId?`, `categoryId?`, `type?` (resource type), `tags?[]`, `limit`, `cursor` | list of `{ id, title, type, summary, contributor {id,name}, community, category, tags[], publishedAt, url }` | `member` | Published items only. Public items via Meilisearch (`searchLibraryDocuments`), re-filtered with `canViewKnowledgeItem`. Restricted items aren't in the index and only appear through `getPublishedKnowledgeItems` filtered to items the viewer is invited to, contributed, or can moderate. |
| `library_get_item` | `itemId` | `{ id, title, type, description/body text, contributor, community, category, tags[], publishedAt, attachments: [{ name, kind }], youtubeUrl?, url }` | `member` | `getPublishedKnowledgeItemById` + `canViewKnowledgeItem(item, actingUser)`. Attachments listed by name only (no signed URLs); recordings and files link to the item page. Drafts and pending/rejected items: not found, except the contributor's own (`self`). |
| `events_list` | `from?` (ISO date, default now), `to?` (default +30 days), `communityId?`, `scope?` (`all` \| `mine` = hosting/co-hosting/RSVP'd), `limit`, `cursor` | list of `{ id, title, startsAt, endsAt, timezone, format, host {id,name}, coHosts[], community, visibility (public/invited), myRsvp?, url }` | `member` | `getEventsForViewer(actingUser, …)` — applies `isEventVisibleToMember` and `communityVisibilityWhere`. No meeting links. |
| `events_get` | `eventId` | event as above + `description`, `rsvpCount`, `myRole` (host/co-host/invitee/none) | `member` | `isEventVisibleToMember`; otherwise not found. Roster is not returned (phase 1). |
| `hours_get_balance` | none | `{ balance, earned, spent, pendingIn, pendingOut, tier }` | `self` | `getContributionSummary(actingUser.id)` |
| `hours_get_ledger` | `limit`, `cursor`, `status?` (confirmed/pending/rejected) | list of `{ id, date, type (earn/spend), hours, counterpart {id,name}?, rule, status, note?, url }` | `self` | `getContributionHistory(actingUser.id)` |
| `activity_whats_new` (objective 5) | `since?` (ISO, default: the member's last MCP catch-up or 7 days), `types?[]` | grouped summary of feed items: announcements, new Library items, upcoming events, forum threads, peer reviews, each `{ type, title, author?, at, url }` | `member` | `getFeedPage({ viewer: actingUser, types, … })`, which already applies every domain's audience-restriction filter. |

### 4.2 Phase 2 — confirmed writes (objective 6)

All use the two-step confirmation in §6. One recipient/target per call. No bulk actions.

| Tool | Does | Permission / check |
|---|---|---|
| `inbox_send_message` | send a 1:1 Inbox message to one member | `member`; recipient must be directory-visible or an existing conversation partner; existing Inbox blocking/limits apply |
| `meeting_request_create` | request a 1:1 meeting/consultation | `member`; same as the web "Request Meeting" flow (`lib/meeting-requests-server.ts`) |
| `library_create_draft` | save a Library submission as a **draft** (never submitted for review by MCP) | `member`; same validation as the web form; the member submits from `/library/mine` |
| `events_rsvp` | RSVP yes/no to a visible event | `member`; `isEventVisibleToMember` + existing RSVP rules |
| `events_create_draft` | save a new event, hosted by the member, as a **draft** (never published by MCP, so nobody is notified) | `member` in `EVENT_SUBMISSION_TIERS`; validated with the web's `draftEventSchema`, saved via `createEvent(…, "draft")`; community events only; the member publishes from `/calendar/<id>/edit` |
| `hours_log_contribution` | log a contribution, which stays **pending** until the counterpart confirms it in the web app | `member`; same rules as `/contributions` logging |

### 4.3 Phase 3 — forums and comments (objective 7)

Built tools: `forum_list_forums`, `forum_search_threads`, `forum_get_thread`,
`comments_get` (reads), and `forum_create_thread`, `forum_reply`, `comment_create`
(two-step confirmed writes). Reads use the forum pages' own queries
(`getForumCategories`, `getForumBySlug`, `getForumThreadDetail`), which handle community
gating, invited threads, Circles and removed threads. Writes call
`createForumThread`/`createForumPost` and enqueue the same Meilisearch sync as the web
routes, so mentions, notifications and emails are identical.

**Commentable item types (inventory, 2026-11-28).** In the web app, "comments" on an item
are posts in that item's on-demand discussion thread (`ForumThread.knowledgeItemId` /
`eventId` / `externalArticleId`, started by `start*Discussion`):

| Item type | How comments work | `comment_create` `itemType` |
|---|---|---|
| Knowledge Library item, **including blog posts** | discussion thread in `library-discussions` | `library_item` |
| Event | discussion thread in `events` | `event` |
| From the Web article | discussion thread in `from-the-web` | `web_article` |
| Peer review item | `ReviewComment` (separate model) | not here; objective 8 |

Board announcements, surveys and the Weekly Reflection have no per-item comments. The
Weekly Reflection *is* a forum thread, so `forum_reply` covers it. The web has no
"locked" or "archived" thread state; removed threads and posts are refused or shown as
`[removed]`. New threads through MCP are always community-visible (no invited threads).
There's no "via AI assistant" marker: posts appear exactly as the member's own. Edit and
delete of one's own posts are out of scope (follow-up).

### 4.4 Phase 4 — peer review (objective 8)

`review_list_mine` (as submitter or reviewer), `review_get_item`, `review_list_comments`,
`review_add_comment` (confirmed). Visibility via `canViewReviewItem` (invited audience or
community call). The submitter can't approve or publish to the Library via MCP.

### 4.5 Phase 5 — admin / Steward prep tools (objective 9)

Read-only prep, every decision stays in the admin UI:
`admin_list_applications` + `admin_get_application` (admin), `steward_list_review_queue`
+ `steward_get_pending_item` (steward), `admin_kpi_report` (admin; same aggregates as
`/admin/reports`). Output may include data only admins see on the web. Each call is
audit-logged with `scope: "admin"`.

### 4.6 Never allowed through MCP

These stay web-only, permanently, regardless of role:

- Confirming, rejecting or adjusting Knowledge Hours (`resolveContribution`,
  `createLedgerAdjustment`), confirming event attendance credit, or any other way of
  earning hours.
- Approving/rejecting applications, changing roles or tiers, suspending members,
  conduct actions, privacy-request fulfilment, moderation decisions.
- Submitting Library items for review, publishing, or approving Library/peer-review items.
- Publishing an event (it notifies and emails whole communities); MCP only saves drafts.
- Deleting or editing other people's content; deleting one's own content.
- Messaging more than one recipient per call, or any broadcast/announcement.
- Donations, payments, account/security settings, connected-app management.

---

## 5. Owner decisions (approved 2026-11-28)

### 5.1 Contributor consent — *Same as web, no setting*

If a member can see an item on the web, their AI assistant can read it through MCP. This
applies to Library items, forum posts and peer-review content. **There is no
per-contributor opt-out.** Restricted/invited items stay limited to their invited audience
exactly as on the web.

Implications:
- No new consent field or settings UI.
- The Code of Conduct / submission guidance should say plainly that members may use AI
  assistants to read content they have access to (objective 10 updates member-facing copy).
- If this decision is revisited later, the hook is one place: the visibility filter
  each read tool already calls.

### 5.2 Relation to the "Confirm AI/LLM crawler stance" objective

The two are independent:
- The **crawler stance** is about *anonymous* bots reading *public* pages (robots.txt,
  `/library/[id]` and forum thread pages, which have been public since 2026-11-06).
- **MCP** is *authenticated*. It only serves an identified, non-suspended member, and
  only what that member can already see. It doesn't make anything more public, and members-only content never
  reaches anonymous crawlers through it.

So the MCP launch doesn't block on the crawler decision, and the crawler decision
doesn't change MCP. MCP is the sanctioned route for AI use of members-only content,
whatever the public-crawler policy ends up being.

### 5.3 Directory — *Match the directory card*

Directory tools return the same fields as the web directory card, applying each
member's existing preferences: `listInDirectory = false` hides the member entirely, and
`showSpecialtyLocation = false` drops specialty/country/city. No email or contact details;
reaching out goes through the Inbox tools. No separate MCP opt-in.

### 5.4 Rollout — *All members + kill switch*

- Any active member (role member/moderator/admin, not suspended) can connect.
- New `SiteSettings.mcpEnabled Boolean @default(false)`, toggled on an admin page. Off =
  every MCP call returns 403 at once; OAuth grants stay in place.
- Ships **off**; objective 10 turns it on at launch.

---

## 6. Write confirmation model — *Two-step tool call*

Each write tool takes `confirmationToken?`:

1. **Preview call** (no token): validates input and permissions exactly as the commit
   would, writes nothing, and returns `{ status: "needs_confirmation", preview, confirmationToken, expiresAt }`.
   `preview` is a plain-language description of what will happen ("Send this message to
   Dr. A. Rahman: …"). The tool description tells the assistant to **show the preview to the user and
   only call again after they explicitly agree**.
2. **Commit call** (same arguments + token): performs the write.

Token rules:
- Random, stored in Redis with a 10-minute TTL: `{ userId, tool, argsHash }`.
- Single use (deleted on commit). Bound to the user, tool and *exact* arguments: any
  change to the arguments needs a new preview.
- Permission checks run again at commit time (the state may have changed).

Why not elicitation: under spec 2026-07-28 elicitation is a Multi Round-Trip Request, and
client support is still uneven. The two-step call works in every client. When major clients
support MRTR elicitation, we can add it as a better UI on top of the same token mechanism
without changing tool semantics.

Limitation (accepted): the server can't prove a human saw the preview. Mitigations are the
per-call single target, rate limits (§7.2), the audit log (§7.3), and that the highest-risk
actions are on the never-allowed list (§4.6) or land as drafts/pending.

---

## 7. Privacy and abuse

### 7.1 Clinical content and de-identification

- MCP returns content **as stored and as shown on the web**. We don't do automatic
  de-identification: it's unreliable, and it would make MCP disagree with the web.
- The existing rule stands: members must not post identifiable patient information
  (Code of Conduct + educational disclaimer). Content removed by moderation, pending
  review or rejected is never returned (except a contributor's own drafts/pending items to themselves).
- Write tools carry the same validation and moderation as the web forms. The tool
  descriptions of content-creating tools remind the assistant not to include identifiable
  patient details.
- The educational disclaimer is included in `server/discover` server instructions and in
  `library_get_item` results.

### 7.2 Rate limits

Using the existing Redis fixed-window limiter (`web/lib/rate-limit.ts`), keyed by user ID
(and by IP for unauthenticated 401s):

| Bucket | Limit |
|---|---|
| Unauthenticated requests to `/mcp` (per IP) | 30 / min |
| All tool calls (per user) | 60 / min, 1,000 / day |
| Write commits (per user, all write tools) | 30 / hour |
| `inbox_send_message` + `meeting_request_create` to members with no prior conversation | 10 / day |
| Admin/Steward tools (per user) | 120 / hour |

Exceeding a limit returns a tool error with a retry time. Limits are constants in
`lib/mcp/limits.ts`, tuned after launch.

### 7.3 Audit logging

New model `McpCallLog`: `id, userId, oauthClientId, clientName?, tool, outcome
(ok | denied | invalid | rate_limited | error), targetType?, targetId?, durationMs,
createdAt`. **No argument values or content bodies** (privacy), only the target entity.

- Every tool call is logged, reads included.
- Write commits additionally go through each domain's existing logging/notifications.
- Admin/Steward tool calls are also written to `AdminActionLog` (`action: "mcp.<tool>"`),
  so they show on the existing Activity Log page.
- Retention: 90 days, pruned by a BullMQ scheduled job.
- The "Connected apps" settings page shows each member their own recent MCP activity.

---

## 8. Hosting — DECIDED 2026-11-28

The MCP server runs **inside the existing Next.js app** as a `/mcp` route handler, in the
same `app` service and container on the VPS (and homelab). No new service, port or
deploy step.

If load or isolation later needs it, a second "MCP-only" instance of **the same image**
can be started and `/mcp` (plus its `.well-known` routes) routed to it in
nginx-proxy-manager, with no code rewrite.

### Rules that keep the split cheap (objective 3 enforces)

1. **Stateless handlers.** No in-memory per-user or per-connection state (the 2026-07-28 spec
   is stateless anyway). Confirmation tokens, rate limits and the catch-up cursor live
   in Redis/Postgres.
2. **All MCP code in one place:** `web/app/mcp/route.ts`,
   `web/app/.well-known/oauth-protected-resource/mcp/route.ts`, and `web/lib/mcp/**`.
   Nothing else imports from `lib/mcp`.
3. **Tools call domain functions, not HTTP.** Tools call `lib/*-server.ts` functions
   with an explicit `actingUser`. Never `fetch` the app's own `/api/*` routes, so an
   MCP-only instance needs no loopback to the main instance.
4. **Config from env only:** `MCP_RESOURCE_URL`, `CLERK_*`, `DATABASE_URL`,
   `REDIS_URL`, `MEILISEARCH_*` — the same variables the app already has. An instance
   started with `MCP_ONLY=1` returns 404 for everything except `/mcp`, its `.well-known`
   routes and `/api/health`.
5. **No side work in the request path that assumes a co-located worker.** Async work
   (search-index sync, emails) goes through the existing BullMQ queues, which any
   instance can enqueue to.
6. **Middleware bypass.** `/mcp` and `/.well-known/oauth-*` skip Clerk session handling
   and CSRF in `web/middleware.ts` (as `/api/health` does today). `/mcp` is outside
   `/api`, so the CSRF cookie logic doesn't apply. Bearer-token auth happens in the route.
7. **CORS** on `/mcp` and the metadata routes allows the 2026-07-28 headers
   (`Authorization`, `Content-Type`, `Mcp-Method`, `Mcp-Name`,
   `MCP-Protocol-Version`) for browser-based clients.

---

## 9. Objective map

| # | Objective | Uses sections |
|---|---|---|
| 2 | Clerk OAuth setup + "Connected apps" settings | §3, §5.4, §7.3 |
| 3 | Server skeleton: auth, permissions, audit, rate limits | §3.3–3.4, §6, §7, §8 |
| 4 | Read-only Directory/Library/Events/Hours tools | §4.1, §5.1, §5.3 |
| 5 | Activity catch-up | §4.1 (`activity_whats_new`) |
| 6 | Confirmed write tools | §4.2, §4.6, §6, §7.2 |
| 7 | Forums and comments | §4.3, §6 |
| 8 | Peer review tools | §4.4 |
| 9 | Admin/Steward tools | §4.5, §7.3 |
| 10 | Setup guide, client testing, launch | §2, §5.1 copy, §5.4 switch-on |

## 10. Open items handed to later objectives

- **Objective 2:** confirm Clerk JWT access tokens carry `aud` for our resource URL
  (decides §3.3 option B vs A). Confirm CIMD + DCR both work with Claude and ChatGPT.
- **Objective 3:** add `SiteSettings.mcpEnabled` and `McpCallLog` migrations; refactor any
  needed `lib/*-server.ts` read function that calls `requireUser()` internally to accept
  `actingUser`.
- **Objective 10:** member-facing copy for §5.1 (AI assistants can read what you can see).
