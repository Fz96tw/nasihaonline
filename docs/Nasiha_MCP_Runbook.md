# NASIHA MCP Server — Runbook

Operating the remote MCP endpoint (`https://nasihaforyou.org/mcp`) that lets members connect
their own AI assistants. Design: [`docs/mcp-design.md`](mcp-design.md). Clerk Dashboard
setup: `web/README.md` → "NASIHA MCP server: Clerk Dashboard setup".

## Switches

| Switch | Where | Effect |
|---|---|---|
| `SiteSettings.mcpEnabled` | DB (admin toggle) | **Site-wide member switch.** Off (default) = every `/mcp` call gets 403 "AI assistant access to NASIHA is currently turned off". OAuth grants stay in place. |
| `MCP_ENABLED` | env, per instance | `false` = `/mcp` and the MCP `.well-known` routes answer 404 on this instance. Default on. |
| `MCP_ONLY` | env, per instance | `1` = the instance serves **only** `/mcp`, its `.well-known` routes and `/api/health`; everything else is 404. |
| Settings → AI Apps | per member | A member disconnects one AI app; its next call is refused. |

Emergency off for everyone: turn off `mcpEnabled` (instant, no deploy). If the database is the
problem, set `MCP_ENABLED=false` and recreate the `app` container.

## Proxy

`/mcp` and the MCP `.well-known` paths have their own location blocks in
nginx-proxy-manager: paste [`vps/nginx/mcp-location.conf`](../vps/nginx/mcp-location.conf) into
the nasihaforyou.org proxy host's **Advanced** tab. It turns off response buffering for streamed
(SSE) responses, sets a 310 s read timeout, and caps request bodies at 1 MiB. The NPM config
lives in its data volume, not git, so re-apply it after rebuilding NPM (see
`project_infra_rebuild_gaps`).

Check streaming end to end after applying it:

```sh
curl -sN -X POST https://nasihaforyou.org/mcp \
  -H 'Content-Type: application/json' -H 'Accept: application/json, text/event-stream' \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/list","params":{}}' -i | head -5
# → HTTP/2 401 with a WWW-Authenticate: Bearer resource_metadata="…" header
```

## Starting an MCP-only instance

Every MCP request is stateless: no in-memory sessions, and rate limits and confirmation
tokens live in Redis. Any number of instances of the **same image** can therefore serve
`/mcp`. To split MCP traffic off the main app:

1. In `vps/docker-compose.yml`, add a service next to `app`:

   ```yaml
   app-mcp:
     image: fz96tw/nasihaonline-app:latest
     restart: unless-stopped
     environment:
       # …same environment as app…
       MCP_ONLY: "1"
     # no host port needed; NPM reaches it on the compose network
   ```

   It needs the same `DATABASE_URL`, `REDIS_URL`, `MEILI_*`, `NEXT_PUBLIC_APP_URL` and Clerk
   variables as `app`. No new variables.
2. `docker compose up -d app-mcp`, then check `docker compose exec app-mcp wget -qO- localhost:3000/api/health`.
3. In NPM's Advanced config, change `set $mcp_upstream http://app:3000;` to
   `http://app-mcp:3000;` and save.
4. Optionally set `MCP_ENABLED=false` on `app` so it stops serving `/mcp` directly.

Rolling back is step 3 in reverse.

## Observability

- **Every tool call:** `mcp_call_logs` (member, client, tool, outcome, target, duration; never
  arguments or content).
  `SELECT tool, outcome, count(*) FROM mcp_call_logs WHERE "createdAt" > now() - interval '1 day' GROUP BY 1,2;`
- **Connections:** `mcp_client_grants`, plus Activity Log entries `mcp.client_connected` /
  `mcp.client_revoked` / `mcp.client_restored` (filter "AI Assistants" on `/admin/activity`).
- **Rate limits:** Redis keys `ratelimit:mcp:*`.
