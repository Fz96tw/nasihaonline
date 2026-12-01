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

## Live clients

Owner testing on **test.nasihaforyou.org** (homelab, branch `feature/mcp-server`),
2026-11-29, Clerk development instance. Evidence from `mcp_client_grants` /
`mcp_call_logs` on the test DB.

| Check | Claude (desktop) | ChatGPT | Claude (web) | MCP Inspector |
|---|---|---|---|---|
| Client registration method | ✅ CIMD (`claude.ai/oauth/mcp-oauth-client-metadata`) | ✅ CIMD (`chatgpt.com/oauth/client.json`) | ⏳ | ⏳ |
| Discovers OAuth from the 401, Clerk sign-in + consent | ✅ | ✅ | ⏳ | ⏳ |
| Token accepted (JWT, `aud` present) | ✅ after Clerk "Include Audience" / MCP server registration | ✅ | ⏳ | ⏳ |
| `nasiha_whoami` | ✅ | ⏳ | ⏳ | ⏳ |
| `directory_search_members` | ⏳ | ✅ | ⏳ | ⏳ |
| `library_get_item` | ⏳ | ✅ | ⏳ | ⏳ |
| `events_list` | ⏳ | ✅ (one call refused as invalid input, next succeeded) | ⏳ | ⏳ |
| `activity_whats_new` | ✅ | ✅ | ⏳ | ⏳ |
| Forum read (`forum_list_forums` / `forum_get_thread`) | ✅ | ✅ | ⏳ | ⏳ |
| `inbox_list_conversations` | ✅ | ⏳ | ⏳ | ⏳ |
| Writes: preview shown → member confirms → done | ✅ `inbox_send_message`, `library_create_draft`, `forum_create_thread` | ⏳ | ⏳ | ⏳ |
| Disconnect in Settings → next call refused | ⏳ | ⏳ | ⏳ | ⏳ |
| Streaming through the proxy (no buffering) | ⏳ | ⏳ | ⏳ | ⏳ |

Findings so far:
- DCR is **not needed**: both Claude and ChatGPT register via CIMD (DCR left off in Clerk).
- Clerk issued tokens with no `aud` until the MCP server was registered / **Include
  Audience** turned on; clients authorized before that must disconnect and reconnect.

Suggested manual prompts: "find a member in Healthcare who can consult on X", "what's in
the library on Y", "what did I miss this week on NASIHA?", "reply to the latest thread in
Healthcare about X", "summarize the feedback on my submission", "summarize pending
applications for the board" (admin).

Inspector: `npx @modelcontextprotocol/inspector`, transport *Streamable HTTP*, URL
`https://nasihaforyou.org/mcp`, auth *OAuth*.
