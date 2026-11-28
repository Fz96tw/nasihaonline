# NASIHA MCP Server — client compatibility matrix

Objective 10. Fill in the live columns after the Clerk Dashboard setup
(`web/README.md` → "NASIHA MCP server: Clerk Dashboard setup") and a deploy, with
`SiteSettings.mcpEnabled` on (admin → AI Assistants).

Legend: ✅ pass · ❌ fail (add a note) · ⏳ not tested yet

## Automated (in-repo, 2026-11-28)

The official MCP TypeScript SDK client (`@modelcontextprotocol/client` 2.4, protocol
2026-07-28) drives the real `/mcp` route handler with signed JWTs against a scratch
database. See `web/lib/mcp/*.db.test.ts`; all 41 DB tests and 31 unit tests pass.

| Area | SDK client |
|---|---|
| 401 + `WWW-Authenticate` (no token / expired / invalid) | ✅ |
| Revoked client → 403 | ✅ |
| `tools/list` (schemas, fixed order, role-gated tools hidden) | ✅ |
| Every read tool, with output-schema validation | ✅ |
| Write preview → confirm → commit, replay, limits | ✅ |
| Admin/Steward tools by role, demotion | ✅ |

## Live clients (to do)

| Check | Claude (web) | Claude (desktop) | ChatGPT | MCP Inspector |
|---|---|---|---|---|
| Discovers OAuth from the 401 (DCR or CIMD) | ⏳ | ⏳ | ⏳ | ⏳ |
| Clerk sign-in + branded consent; deny → clean error | ⏳ | ⏳ | ⏳ | ⏳ |
| Non-member / suspended account refused | ⏳ | ⏳ | ⏳ | ⏳ |
| `nasiha_whoami` | ⏳ | ⏳ | ⏳ | ⏳ |
| `directory_search_members` / `directory_get_member` | ⏳ | ⏳ | ⏳ | ⏳ |
| `library_search` / `library_get_item` | ⏳ | ⏳ | ⏳ | ⏳ |
| `events_list` / `events_get` | ⏳ | ⏳ | ⏳ | ⏳ |
| `hours_get_balance` / `hours_get_ledger` | ⏳ | ⏳ | ⏳ | ⏳ |
| `activity_whats_new` ("what did I miss this week?") | ⏳ | ⏳ | ⏳ | ⏳ |
| A write: preview shown, member confirms, done | ⏳ | ⏳ | ⏳ | ⏳ |
| Disconnect in Settings → next call refused | ⏳ | ⏳ | ⏳ | ⏳ |
| Streaming through nginx-proxy-manager (no buffering) | ⏳ | ⏳ | ⏳ | ⏳ |

Suggested manual prompts: "find a member in Healthcare who can consult on X", "what's in
the library on Y", "what did I miss this week on NASIHA?", "reply to the latest thread in
Healthcare about X", "summarize the feedback on my submission", "summarize pending
applications for the board" (admin).

Inspector: `npx @modelcontextprotocol/inspector`, transport *Streamable HTTP*, URL
`https://nasihaforyou.org/mcp`, auth *OAuth*.
