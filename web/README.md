Nasiha web app — Next.js 14 (App Router), TypeScript, TailwindCSS, shadcn/ui, Prisma/PostgreSQL, Redis, Clerk.

## Auth (Clerk) setup

Login/logout, sessions, password reset, and email verification are handled by [Clerk](https://dashboard.clerk.com) — there is no self-hosted credential storage. Registration is **not** self-serve: Clerk accounts are only ever created server-side (`lib/clerk-admin.ts`), triggered by admin approval (a later objective) or, for local testing, the script below.

1. Create a Clerk application (or use an existing dev instance) and copy the API keys into `.env` (see `.env.example`): `NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY`, `CLERK_SECRET_KEY`. Set `NEXT_PUBLIC_APP_URL` to wherever the app is actually reachable (`http://localhost:3010` for local docker-compose, or your public domain e.g. `https://nasihaforyou.org`) — it's used to build the invitation redirect URL below.
2. **Required manual step — disable public sign-up:** in the Clerk Dashboard, go to **User & Authentication → Restrictions** and enable **Restricted** sign-up mode. This isn't automatable via Clerk's API; it must be set per Clerk project. With this enabled, `/accept-invite` (see below) still works for invited users — Clerk validates the invitation ticket regardless of this setting — but nobody can complete sign-up without one.
3. Register a webhook endpoint in the Clerk Dashboard pointing at `<your-app-url>/api/webhooks/clerk`, subscribed to `user.created`, `user.updated`, `user.deleted`. Copy its signing secret into `.env` as `CLERK_WEBHOOK_SIGNING_SECRET`. (Clerk's servers need a publicly reachable HTTPS URL to deliver this — a reverse proxy such as nginx proxy manager or Caddy fronting your public domain works, or for ad hoc local dev, a tunnel like ngrok.)
4. Provision a test user (stands in for the admin-approval flow):
   ```bash
   npx tsx scripts/create-test-user.ts you@example.com member
   ```
   `lib/clerk-admin.ts` creates this invitation with `notify: false`, so Clerk does **not** email it — Clerk's dev instances cap outbound email at 100/month, shared across every invitation and verification email on the project, and invitation email doesn't need Clerk's template/branding anyway. The script prints the accept-invite URL directly; for the real admin-approval flow, that same URL is emailed via Resend instead (see below). Whoever follows the link to `/accept-invite` sets their own password, and the local `User` row is created by the webhook once they accept.

### Auth routes

- `GET /sign-in` — Clerk's hosted sign-in UI (embedded `<SignIn/>` component), includes forgot-password and email-verification flows built in.
- `GET /accept-invite` — Clerk's hosted invitation-acceptance UI (embedded `<SignUp/>` component, ticket-only). This is where `lib/clerk-admin.ts`'s invitations redirect to set an initial password — it is **not** a public registration page: Clerk's Restricted sign-up mode (step 2 above) rejects anyone who lands here without a valid `__clerk_ticket`, regardless of the component existing.
- `GET /dashboard` — session-protected member page; redirects to `/sign-in` if unauthenticated.
- `GET /admin` — admin-only page; redirects to `/sign-in` if unauthenticated, renders a Forbidden message for non-admins.
- `POST /api/webhooks/clerk` — Clerk → local `User` sync, verified via Svix (exempt from the CSRF check below).

Both `/sign-in` and `/accept-invite` redirect an already-authenticated visitor straight to `/dashboard` rather than rendering the Clerk widget — Clerk's components render blank for a signed-in visitor since there's nothing left for them to do, so without this the page would just look broken.

Every protected route/page does its own server-side check via `requireUser()`/`requireRole()` in `lib/auth.ts` (Clerk session + local role), not just the middleware gate — see the comment in `middleware.ts` for why.

## NASIHA MCP server: Clerk Dashboard setup

Members connect their own AI assistants (Claude, ChatGPT, …) to `/mcp`; Clerk is the OAuth
authorization server. Design: [`docs/mcp-design.md`](../docs/mcp-design.md). These steps are
done once per Clerk instance (development and production) **in the Clerk Dashboard** —
nothing here can be done from code:

Do this in whichever Clerk instance the site's `NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY`
points at (as of Nov 2026 both nasihaforyou.org and test.nasihaforyou.org use the
**development** instance `usable-lemur-93`; settings are per instance, so one setup
covers both sites). Everything is on the
**OAuth applications** page, **Settings** tab (labels as of Clerk's docs, Nov 2026):

1. **Client onboarding → Publish CIMD support**: on (the registration method MCP spec
   2026-07-28 prefers).
2. **Client onboarding → Publish DCR support**: leave **off**. Clerk marks Dynamic
   Client Registration deprecated for security reasons (any app could register itself
   under any name), and both Claude and ChatGPT connect via CIMD instead (verified on
   the test site, 2026-11-29). Only turn it on temporarily if a client that doesn't
   support CIMD fails with "Authorization with the MCP server failed" — or register
   that client manually (see fallback below).
   **Client admission:** "Any compatible CIMD client".
3. **Client onboarding → Default scopes for dynamic clients**: `profile` (only appears
   once step 1 or 2 is on). Save.
4. **Access token format → JWT access tokens**. Save. `/mcp` verifies tokens locally and
   requires `aud` = `MCP_RESOURCE_URL`; opaque tokens are rejected.
5. **Register the MCP server so tokens carry `aud`:** **Agents → MCP servers → Add MCP
   server** (or **Get started**), **MCP URL** = the full endpoint
   (`https://nasihaforyou.org/mcp`; add `https://test.nasihaforyou.org/mcp` too for the
   test site — both share this Clerk instance), **Add server**. Then on **OAuth
   applications → Settings**, make sure **Include Audience** is on. Without this, Clerk
   issues tokens with no `aud` and `/mcp` refuses every call ("Invalid access token
   claim: aud" in the app log). Clients connected before this must disconnect and
   reconnect.
6. Leave the **consent screen** on (it is by default) so members see and approve what
   they're connecting.
7. Leave public sign-up **disabled** — the OAuth flow then only ever signs in existing
   members, and `/mcp` additionally refuses any Clerk user without an active NASIHA
   member record (no account is ever created through it).

**Fallback for clients without CIMD:** create a regular (non-dynamic) OAuth client in
the same Dashboard page, add the client's callback URL as a redirect URI, and paste its
Client ID (and secret, for confidential clients) into the AI client's "advanced
settings" when adding the connector.

**Env (optional):** `MCP_RESOURCE_URL` (default `$NEXT_PUBLIC_APP_URL/mcp`),
`MCP_OAUTH_ISSUER` (default derived from `NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY`),
`MCP_OAUTH_JWKS_URL` (default `$MCP_OAUTH_ISSUER/.well-known/jwks.json`), `MCP_ENABLED`
(per-instance route switch, default on). The site-wide switch is
`SiteSettings.mcpEnabled` (default **off**).

**Verify** after setup: `curl -s https://nasihaforyou.org/.well-known/oauth-authorization-server | jq .client_id_metadata_document_supported`
must print `true` (and `registration_endpoint` should be `null`, since DCR is off).

## Payments (Stripe) setup

`/donate` (§4.14) uses [Stripe Checkout](https://dashboard.stripe.com) for one-time and recurring donations. Checkout-session creation (`POST /api/donations`) never touches the database — a `Donation` row is only ever created by the webhook once Stripe confirms the payment actually succeeded.

1. Create a Stripe account (or use an existing one) and copy the **test mode** secret key from [dashboard.stripe.com/test/apikeys](https://dashboard.stripe.com/test/apikeys) into `.env` as `STRIPE_SECRET_KEY`.
2. Register a webhook endpoint pointing at `<your-app-url>/api/webhooks/stripe`, subscribed to `checkout.session.completed`. Copy its signing secret into `.env` as `STRIPE_WEBHOOK_SIGNING_SECRET`.
3. For local dev, instead of a dashboard endpoint, use the [Stripe CLI](https://stripe.com/docs/stripe-cli) to forward events and print a local webhook secret:
   ```bash
   stripe listen --forward-to localhost:3010/api/webhooks/stripe
   ```
4. Test a donation with Stripe's test card `4242 4242 4242 4242`, any future expiry date, any CVC, any ZIP.

### Donation routes

- `GET /donate` — public, no auth required; one-time or monthly giving.
- `POST /api/donations` — creates a Stripe Checkout Session; rate-limited (10 requests/hour/IP), CSRF-protected.
- `POST /api/webhooks/stripe` — Stripe → `Donation` row, verified via Stripe's signature (exempt from the CSRF check below, same rationale as the Clerk webhook).
- `GET /admin/donations`, `GET /api/admin/donations` (add `?export=csv` for a CSV download) — admin-only.

`Donation` has no relation to `ContributionLedger` or `users.tier` anywhere in the schema — donating never confers Knowledge Hours or membership advantage (§4.14).

## Email (Resend) setup

Outbound app email — application-confirmation, approval/welcome (with the account set-up link), event-registration confirmation, and contact-form notifications — goes through [Resend](https://resend.com), not Clerk. All four send functions live in `lib/email.ts`; each is best-effort (logs a warning and skips rather than throwing) if `RESEND_API_KEY` isn't set, so email being unconfigured never blocks the underlying action.

1. Create a Resend account and an API key at [resend.com/api-keys](https://resend.com/api-keys); copy it into `.env` as `RESEND_API_KEY`. Use a **sending-only** scoped key for `.env` — only use a **full access** key temporarily if you need to (re)create/verify a domain via the API, then revoke it once verified.
2. Verify a sending domain under **Domains** in the Resend dashboard. `mail.nasihaforyou.org` is already verified for this project (as a subdomain, not the apex `nasihaforyou.org`, to keep transactional-sender reputation separate from the root domain's own mail/forwarding setup). If it ever needs re-creating (domain transfer, moved DNS provider, etc.), Resend will generate fresh values, but the record *shapes* were:

   | Type | Host | Value | Priority |
   |------|------|-------|----------|
   | TXT | `resend._domainkey.mail` | Resend-provided DKIM public key (`p=...`) | — |
   | MX | `send.mail` | `feedback-smtp.us-east-1.amazonses.com` | `10` |
   | TXT | `send.mail` | `v=spf1 include:amazonses.com ~all` | — |

   Until a domain is verified, Resend's sandbox mode only delivers to the email address on your own Resend account — every other recipient silently fails, which matters for testing the approval-email flow with a real applicant address.

   **Namecheap-specific gotcha:** the MX record does *not* go in the regular Advanced DNS "Add New Record" dropdown — MX only appears in the separate **Mail Settings** section, and adding one there requires switching Mail Settings from its default to **Custom MX** first. If the domain already has mail forwarding configured through Namecheap's own "Email Forwarding" preset, switching to Custom MX can drop those records — note the existing forwarding config before switching, or add forwarding via a Custom-MX-compatible third-party service (e.g. ImprovMX) instead of Namecheap's native "Email Forwarding" preset, since the two Mail Settings modes are mutually exclusive. The two TXT records aren't affected by this — they go through the normal Host Records "Add New Record" flow regardless of Mail Settings mode.
3. Set `RESEND_FROM_EMAIL` in `.env` to an address on the verified domain (defaults to `NASIHA <no-reply@mail.nasihaforyou.org>` if unset).
4. Resend's free tier covers this project's current volume; check [resend.com/pricing](https://resend.com/pricing) for current limits before assuming they still apply.

## Getting Started (Docker)

From `homelab/` (the repo's local-dev / homelab-deployment compose stack — see `CLAUDE.md`):

```bash
cd homelab
docker compose up
```

This starts the Next.js app, PostgreSQL, Redis, MinIO, Meilisearch, and the search-index worker together. The `app`/`worker` images are self-contained — `prisma generate` and `next build` run once at `docker build` time (baked into the image), not on every container start — so startup is just `prisma migrate deploy` (applying any pending migrations against the live DB) followed by `next start`. Once ready, open [http://localhost:3010](http://localhost:3010) (the app container's port 3000 is published as 3010 on the host).

### Redeploying after a code change

The `app`/`worker` containers do **not** bind-mount `./web` — their filesystem is baked into the image at build time. `docker compose restart app` (or a container crash/restart) just relaunches the *existing* image; it won't pick up new code. After pulling or committing changes, rebuild and recreate:

```bash
docker compose up -d --build app worker
```

`NEXT_PUBLIC_*` vars and `DATABASE_URL` are passed in as Docker build args (`homelab/docker-compose.yml`'s `build.args`, sourced from `homelab/.env`) so they're correctly inlined into the client bundle at build time. If you add a new `NEXT_PUBLIC_*` env var, add it to both the `ARG`/`ENV` list in `web/Dockerfile` and `build.args` in `homelab/docker-compose.yml`.

Because the build no longer runs inside an already-running, fully-configured container, any route that needs a live DB/Redis connection has to be marked `export const dynamic = "force-dynamic";` (see `app/api/team/route.ts`, `app/api/health/route.ts`) — otherwise Next.js tries to statically prerender it during `docker build`, before Postgres/Redis are reachable, and the build fails outright (or, worse, a handler that swallows its own errors — like the health check — would silently freeze a stale response into the image instead of failing loudly).

One side effect worth knowing: it's now safe to run `npm run dev` locally in `web/` alongside these containers. Before this change, the container's `.next` build output was bind-mounted from the host, so a local dev server writing into the same directory could corrupt the live container's build — that's no longer possible.

## Getting Started (local, without Docker)

Requires local PostgreSQL and Redis instances. Copy `.env.example` to `.env` and adjust `DATABASE_URL` / `REDIS_URL` if needed, then:

```bash
npm install
npx prisma migrate dev
npm run dev
```

`npm run dev` only runs the Next.js dev server — the search-index worker is expected to run via the docker-compose `worker` service (`docker compose up worker meilisearch`, alongside your local Postgres/Redis). Profile edits won't reach Directory search without it running somewhere; see below.

## Search (Meilisearch)

Directory search (§7.2/§9) is powered by [Meilisearch](https://www.meilisearch.com), matching the docker-compose `meilisearch` service. Profile writes never touch Meilisearch inline in the request path — `PATCH /api/profile`, avatar upload, and avatar delete each enqueue a BullMQ job (`lib/queues/search-index-queue.ts`), and the standalone worker (its own `worker` service in docker-compose, running `scripts/worker.ts`) is what actually reads the DB and updates the `profiles` index. Only profiles with `listInDirectory = true` and a Directory-eligible tier are present in the index.

- `npm run worker` — runs the worker process directly; this is what the docker-compose `worker` service invokes. Configures the index's searchable/filterable attributes on boot.
- `npm run reindex:profiles` — one-off backfill; indexes all currently-eligible profiles. Needed once after standing up Meilisearch for the first time, since existing profiles predate the sync trigger.

## Running tests

Tests use Node's built-in test runner, which needs **Node 22.6 or newer** (the unit tests rely on its built-in TypeScript support). Run these from `web/`:

- `npm test`: unit tests only, a few seconds, no database needed.
- `npm run test:all`: everything CI would check. It applies pending migrations to the scratch database, generates the Prisma client, then runs the type check, lint, the unit tests and the DB-backed tests (`*.db.test.ts`), and lists any failed steps at the end. It takes about 5 minutes. Extra arguments go to `scripts/verify-tests.sh`, e.g. `npm run test:all -- --grep '\[INV:'` to run only the invariant guard tests.

**Scratch database.** DB-backed tests never run against the real database: they skip unless `REFLECTION_TEST_DATABASE_URL` points at a database whose name contains "scratch" or "test". `test:all` builds that URL for you from `DATABASE_URL` in `web/.env`, using the database name `nasiha_scratch_test` (override with `SCRATCH_DB_NAME`), and never prints it. It needs the homelab Postgres and Redis running (`docker compose up -d postgres redis` in `homelab/`). Create the scratch database once:

```bash
cd ../homelab
docker compose exec postgres sh -c 'createdb -U "$POSTGRES_USER" nasiha_scratch_test'
```

After that, `test:all` keeps its schema up to date.

**Tests that skip.** A few DB-backed tests also need a scratch MinIO (`MINIO_ENDPOINT` and keys: `curated-articles-cleanup`, `curated-articles-images`) or Meilisearch (`MEILI_HOST`: one test in `curated-articles`), and skip without them.

**Planwright.** `.planwright/verify.yml` runs the same `scripts/verify-tests.sh`, which writes JUnit reports to `web/test-results/`. A test whose title includes `[INV:<id>]` guards that project invariant.

## Reference API routes

- `GET /api/health` — public, uncached. Checks Postgres and Redis (2s timeout each) and returns 200 `{"ok":true,"db":"ok","redis":"ok","commit":"<sha>"}`, or 503 with the failing one marked `"down"`. `commit` is the full commit the image was built from (`GIT_COMMIT`), or `null` when it wasn't set. Used by the external uptime monitor, the release deploy (`scripts/README.md`), `scripts/deploy-vps.sh` and the VPS app healthcheck; see [`docs/Nasiha_Uptime_Monitoring_Runbook.md`](../docs/Nasiha_Uptime_Monitoring_Runbook.md)
- `GET|POST /api/example` — reference Redis-backed rate limiter (5 requests/minute per identifier)
- `GET /api/protected/me` — reference protected route; 401 without a valid Clerk session, else the caller's local user record
- `GET /api/admin/ping` — reference admin-only route; 401 unauthenticated, 403 non-admin, 200 for admins

All non-GET `/api/*` requests require a matching `X-CSRF-Token` header and `csrf_token` cookie (double-submit pattern, see `middleware.ts`).

## Learn More

To learn more about Next.js, take a look at the following resources:

- [Next.js Documentation](https://nextjs.org/docs) - learn about Next.js features and API.
- [Learn Next.js](https://nextjs.org/learn) - an interactive Next.js tutorial.
