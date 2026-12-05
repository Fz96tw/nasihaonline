#!/usr/bin/env bash
# Runs the unit and DB-backed test suites with JUnit output, for Planwright's
# .planwright/verify.yml (and handy by hand).
#
# Usage: web/scripts/verify-tests.sh [--grep REGEX] [FILE...]
#   --grep REGEX  only run tests whose name matches (e.g. "\[AC:0ad4deb6:ac_7\]")
#   FILE...       test files to run (paths relative to web/ or the repo root);
#                 defaults to every *.test.ts under web/lib
#
# Unit tests run like `npm test`, *.db.test.ts files like `npm run test:db`.
# DB tests skip themselves unless REFLECTION_TEST_DATABASE_URL points at a
# database whose name contains "scratch" or "test" — never the real one.
#
# Reports: web/test-results/unit.xml and web/test-results/db.xml
# (VERIFY_RESULTS_DIR, relative to web/, overrides the directory; the
# wrapper's own tests use it so they don't overwrite the outer run's reports).
set -u
cd "$(dirname "$0")/.."

grep=""
if [ "${1:-}" = "--grep" ]; then
  grep=$2
  shift 2
fi

files=("$@")
if [ ${#files[@]} -eq 0 ]; then
  mapfile -t files < <(find lib -name '*.test.ts' | sort)
fi

unit=()
db=()
for f in "${files[@]}"; do
  f=${f#./}
  f=${f#web/}
  case $f in
    *.db.test.ts) db+=("$f") ;;
    *.test.ts) unit+=("$f") ;;
  esac
done

pattern=()
[ -n "$grep" ] && pattern=(--test-name-pattern="$grep")

out=${VERIFY_RESULTS_DIR:-test-results}
mkdir -p "$out"
rm -f "$out/unit.xml" "$out/db.xml"
status=0

if [ ${#unit[@]} -gt 0 ]; then
  node --test --experimental-strip-types "${pattern[@]}" \
    --test-reporter=spec --test-reporter-destination=stdout \
    --test-reporter=junit --test-reporter-destination="$out/unit.xml" \
    "${unit[@]}" || status=1
fi

if [ ${#db[@]} -gt 0 ]; then
  NODE_OPTIONS='--require ./lib/test-support/stub-server-only.cjs' \
    npx --no-install tsx --test --test-concurrency=1 "${pattern[@]}" \
    --test-reporter=spec --test-reporter-destination=stdout \
    --test-reporter=junit --test-reporter-destination="$out/db.xml" \
    "${db[@]}" || status=1
fi

exit $status
