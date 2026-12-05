#!/usr/bin/env bash
# Runs every check CI would: Prisma client generation, type check, lint, and
# the unit + DB-backed test suites (via scripts/verify-tests.sh).
#
# Usage: npm run test:all [-- --grep REGEX] [-- FILE...]
#   Extra arguments go to verify-tests.sh, e.g. `npm run test:all -- --grep '\[INV:'`.
#
# The DB tests run against a scratch database, never the real one: its URL is
# DATABASE_URL from web/.env with the database name swapped for
# SCRATCH_DB_NAME (default nasiha_scratch_test), unless
# REFLECTION_TEST_DATABASE_URL is already set. Either way the name must
# contain "scratch" or "test". Pending migrations are applied to it first.
# Needs the homelab Postgres and Redis running (docker compose up -d postgres
# redis, in homelab/).
set -u
cd "$(dirname "$0")/.."

if [ -z "${REFLECTION_TEST_DATABASE_URL:-}" ]; then
  if [ ! -f .env ]; then
    echo "No web/.env to read DATABASE_URL from; set REFLECTION_TEST_DATABASE_URL instead." >&2
    exit 1
  fi
  REFLECTION_TEST_DATABASE_URL="$(SCRATCH_DB_NAME="${SCRATCH_DB_NAME:-nasiha_scratch_test}" node -e '
    const line = require("fs").readFileSync(".env", "utf8").split("\n").find((l) => /^DATABASE_URL=/.test(l));
    if (!line) process.exit(1);
    const url = new URL(line.slice("DATABASE_URL=".length).trim().replace(/^["\x27]|["\x27]$/g, ""));
    url.pathname = "/" + process.env.SCRATCH_DB_NAME;
    console.log(url.toString());
  ')" || { echo "Couldn't read DATABASE_URL from web/.env." >&2; exit 1; }
fi
export REFLECTION_TEST_DATABASE_URL

db_name="$(node -e 'console.log(new URL(process.argv[1]).pathname.slice(1))' "$REFLECTION_TEST_DATABASE_URL")"
db_host="$(node -e 'const u = new URL(process.argv[1]); console.log(u.hostname + ":" + (u.port || 5432))' "$REFLECTION_TEST_DATABASE_URL")"
if ! [[ "$db_name" =~ [Ss][Cc][Rr][Aa][Tt][Cc][Hh]|[Tt][Ee][Ss][Tt] ]]; then
  echo "Refusing to use database \"$db_name\": its name must contain \"scratch\" or \"test\"." >&2
  exit 1
fi
echo "==> Scratch database: $db_name on $db_host"

failed=()
step() {
  local name=$1
  shift
  echo
  echo "==> $name"
  if "$@"; then
    echo "    $name: ok"
  else
    echo "    $name: FAILED"
    failed+=("$name")
  fi
}

step "Apply migrations to $db_name" env DATABASE_URL="$REFLECTION_TEST_DATABASE_URL" npx --no-install prisma migrate deploy
if [ ${#failed[@]} -gt 0 ]; then
  echo "Couldn't migrate the scratch database (is the homelab Postgres running?). Stopping." >&2
  exit 1
fi
step "Generate Prisma client" npx --no-install prisma generate
step "Type check" npx --no-install tsc --noEmit -p .
step "Lint" npx --no-install next lint
step "Unit and DB tests" scripts/verify-tests.sh "$@"

echo
if [ ${#failed[@]} -eq 0 ]; then
  echo "==> All checks passed. Reports: web/test-results/unit.xml, web/test-results/db.xml"
  exit 0
fi
echo "==> Failed: ${failed[*]}" >&2
exit 1
