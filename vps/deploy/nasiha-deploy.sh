#!/usr/bin/env bash
# The one program the release deploy key may run on the VPS (nasihaforyou.org).
#
# Installed by hand as /usr/local/bin/nasiha-deploy (root-owned, see
# scripts/README.md "Release deploys from Planwright") and named in the deploy
# key's authorized_keys line:
#
#   restrict,command="/usr/local/bin/nasiha-deploy" ssh-ed25519 AAAA... nasiha-release-deploy
#
# `restrict` turns off the pty, port/agent/X11 forwarding and ~/.ssh/rc, and
# `command=` replaces whatever the client asks to run (a shell, scp, sftp) with
# this script, which gets the request only as $SSH_ORIGINAL_COMMAND. It
# accepts exactly two requests and refuses everything else:
#
#   check                 prints "live=<sha> attempted=<sha|none>", changes nothing
#   deploy <40-hex sha>   deploys that commit's published images
#
# A deploy only uses what is on GitHub's main branch: it checks that the commit
# is on main, pulls the images CI published for it, and downloads that commit's
# vps/docker-compose.yml and scripts/backup.sh + restore.sh. Nothing is copied
# from the client. Going back to an older commit (a rollback) is a deploy of
# that commit; .github/workflows/deploy-prod.yml decides when that's allowed.
#
# Run by hand (as ubuntu, from a normal login) it also accepts
#   deploy <sha> --from-dir DIR
# where DIR holds docker-compose.yml, backup.sh and restore.sh, for deploying
# when GitHub is unavailable (scripts/deploy-vps.sh uses this). That form is
# unreachable through the deploy key: a forced command never gets arguments.
#
# The settings below are fixed for the VPS. The NASIHA_DEPLOY_* overrides exist
# for web/lib/deploy-release.test.ts; sshd doesn't pass client environment
# variables through (no AcceptEnv/PermitUserEnvironment), so the deploy key
# can't set them.
set -euo pipefail
umask 027

NASIHA_DIR="${NASIHA_DEPLOY_DIR:-/home/ubuntu/nasiha}"
STATE_DIR="${NASIHA_DEPLOY_STATE_DIR:-$NASIHA_DIR/.deploy}"
COMPOSE_PROJECT="${NASIHA_DEPLOY_COMPOSE_PROJECT:-nasiha}"
REPO="Fz96tw/nasihaonline"
BRANCH="main"
IMAGE_APP="fz96tw/nasihaonline-app"
IMAGE_WORKER="fz96tw/nasihaonline-worker"
GITHUB_API="${NASIHA_DEPLOY_GITHUB_API:-https://api.github.com}"
GITHUB_RAW="${NASIHA_DEPLOY_GITHUB_RAW:-https://raw.githubusercontent.com}"
# The app's own port on the VPS, not the public URL: the VPS can't reach its
# own public address (hairpin NAT), so the public check is the workflow's job.
LOCAL_HEALTH_URL="${NASIHA_DEPLOY_HEALTH_URL:-http://127.0.0.1:3010/api/health}"
# Migrations and the data seed run before `next start` binds the port, which
# can take a couple of minutes; the compose healthcheck allows 120s for it.
HEALTH_TRIES="${NASIHA_DEPLOY_HEALTH_TRIES:-40}"
HEALTH_SLEEP="${NASIHA_DEPLOY_HEALTH_SLEEP:-5}"

COMPOSE_FILE="$NASIHA_DIR/docker-compose.yml"
ENV_FILE="$NASIHA_DIR/.env"
FULL_SHA='^[0-9a-f]{40}$'

fail() {
  echo "error: $*" >&2
  exit 1
}

usage() {
  fail "accepted requests: 'check' or 'deploy <full 40-character commit>'"
}

# --- Which request is this? ------------------------------------------------

from_dir=""
if [ -n "${SSH_ORIGINAL_COMMAND+set}" ]; then
  # Through the deploy key. Match the whole string, so nothing else can ride
  # along (no extra words, options, quotes or shell syntax).
  if [[ "$SSH_ORIGINAL_COMMAND" =~ ^check$ ]]; then
    request="check"
  elif [[ "$SSH_ORIGINAL_COMMAND" =~ ^deploy\ ([0-9a-f]{40})$ ]]; then
    request="deploy"
    sha="${BASH_REMATCH[1]}"
  else
    usage
  fi
else
  case "${1:-}" in
    check)
      [ $# -eq 1 ] || usage
      request="check"
      ;;
    deploy)
      [ $# -eq 2 ] || { [ $# -eq 4 ] && [ "$3" = "--from-dir" ]; } || usage
      [[ "$2" =~ $FULL_SHA ]] || usage
      request="deploy"
      sha="$2"
      from_dir="${4:-}"
      ;;
    *) usage ;;
  esac
fi

# --- Reading what is live ----------------------------------------------------

# The running app container's image tag, e.g. fz96tw/nasihaonline-app:<sha>.
running_tag() {
  local image
  image="$(docker ps \
    --filter "label=com.docker.compose.project=$COMPOSE_PROJECT" \
    --filter "label=com.docker.compose.service=app" \
    --format '{{.Image}}' | head -n 1)"
  echo "${image##*:}"
}

# Prints "<http status> <commit or empty>" from the app's /api/health.
local_health() {
  local body status commit
  body="$(mktemp)"
  status="$(curl -s -o "$body" -w '%{http_code}' --max-time 10 "$LOCAL_HEALTH_URL" || true)"
  commit="$(grep -oE '"commit":"[0-9a-f]{40}"' "$body" | head -n 1 | cut -d'"' -f4 || true)"
  rm -f "$body"
  echo "${status:-000} ${commit}"
}

# The live commit: the running container's tag, confirmed by what the app
# itself reports. Never a guess: empty unless both are the same full SHA.
live_commit() {
  local tag health commit
  tag="$(running_tag)"
  health="$(local_health)"
  commit="${health#* }"
  if [[ "$tag" =~ $FULL_SHA ]] && [ "$commit" = "$tag" ]; then
    echo "$tag"
  fi
}

attempted_commit() {
  local value=""
  [ -f "$STATE_DIR/attempted" ] && value="$(head -n 1 "$STATE_DIR/attempted")"
  if [[ "$value" =~ $FULL_SHA ]]; then echo "$value"; else echo "none"; fi
}

if [ "$request" = "check" ]; then
  live="$(live_commit)"
  if [ -z "$live" ]; then
    fail "can't read the live commit: the app container runs '$(running_tag)' and /api/health reports '$(local_health)'. Both must be the same full commit."
  fi
  echo "live=$live attempted=$(attempted_commit)"
  exit 0
fi

# --- Deploy ------------------------------------------------------------------

mkdir -p "$STATE_DIR"
# One deploy at a time, whoever starts it (the workflow, or a deploy by hand).
exec 9> "$STATE_DIR/lock"
flock -n 9 || fail "another deploy is running on this server; nothing was changed."

work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT

echo "==> Deploying $sha"

echo "==> [1/7] Checking the commit and its images (nothing changes yet)..."
if [ -z "$from_dir" ]; then
  compare="$(curl -fsS --max-time 20 -H 'Accept: application/vnd.github+json' \
    "$GITHUB_API/repos/$REPO/compare/$BRANCH...$sha")" \
    || fail "couldn't ask GitHub whether $sha is on $BRANCH; nothing was changed."
  status="$(printf '%s' "$compare" | python3 -c 'import json,sys; print(json.load(sys.stdin).get("status",""))' 2>/dev/null || true)"
  case "$status" in
    identical | behind) ;;
    *) fail "$sha is not on $BRANCH (GitHub says '$status'); nothing was changed." ;;
  esac
fi
docker pull -q "$IMAGE_APP:$sha" > /dev/null \
  || fail "no published image $IMAGE_APP:$sha; nothing was changed."
docker pull -q "$IMAGE_WORKER:$sha" > /dev/null \
  || fail "no published image $IMAGE_WORKER:$sha; nothing was changed."

echo "==> [2/7] Getting this commit's compose file and backup scripts..."
if [ -z "$from_dir" ]; then
  for pair in "vps/docker-compose.yml:docker-compose.yml" "scripts/backup.sh:backup.sh" "scripts/restore.sh:restore.sh"; do
    curl -fsS --max-time 30 -o "$work/${pair#*:}" "$GITHUB_RAW/$REPO/$sha/${pair%%:*}" \
      || fail "couldn't download ${pair%%:*} at $sha; nothing was changed."
  done
else
  for name in docker-compose.yml backup.sh restore.sh; do
    [ -f "$from_dir/$name" ] || fail "$from_dir/$name is missing; nothing was changed."
    cp "$from_dir/$name" "$work/$name"
  done
fi
grep -q 'NASIHA_IMAGE_TAG' "$work/docker-compose.yml" \
  || fail "the compose file at $sha doesn't pin app/worker with NASIHA_IMAGE_TAG; nothing was changed."
# Validate it as it will run: in this directory, with this .env and the new tag.
NASIHA_IMAGE_TAG="$sha" docker compose --project-directory "$NASIHA_DIR" -p "$COMPOSE_PROJECT" \
  -f "$work/docker-compose.yml" config -q \
  || fail "the compose file at $sha doesn't validate on this server; nothing was changed."

previous_tag="$(running_tag)"
echo "    Running now: ${previous_tag:-nothing}"
changed=""
if [ -f "$COMPOSE_FILE" ] && ! cmp -s "$COMPOSE_FILE" "$work/docker-compose.yml"; then
  echo "    The compose file changes (- server, + $sha):"
  diff -u --label server --label "$sha" "$COMPOSE_FILE" "$work/docker-compose.yml" | sed 's/^/    /' || true
  changed="yes"
fi

echo "==> [3/7] Saving the current compose file and .env..."
stamp="$(date -u +%Y%m%d-%H%M%S)"
[ -f "$COMPOSE_FILE" ] && cp -p "$COMPOSE_FILE" "$COMPOSE_FILE.bak-$stamp"
[ -f "$ENV_FILE" ] || fail "$ENV_FILE is missing; nothing was changed."
cp -p "$ENV_FILE" "$STATE_DIR/env.before-deploy"
# A copy left from an earlier deploy must never be what a rollback restores.
rm -f "$STATE_DIR/compose.before-deploy"
if [ -f "$COMPOSE_FILE" ]; then cp -p "$COMPOSE_FILE" "$STATE_DIR/compose.before-deploy"; fi
# Recorded before anything starts, and kept after a failure: a commit that was
# attempted may already have run its migrations, so the workflow won't release
# anything older than it without an explicit rollback.
echo "$sha" > "$STATE_DIR/attempted"

echo "==> [4/7] Pinning $sha and installing the compose file and backup scripts..."
# The tag first: the new compose file refuses to run without it, and the
# nightly backup runs `docker compose` here.
new_env="$(mktemp "$NASIHA_DIR/.env.XXXXXX")"
{ grep -v '^NASIHA_IMAGE_TAG=' "$ENV_FILE" || true; echo "NASIHA_IMAGE_TAG=$sha"; } > "$new_env"
chmod --reference="$ENV_FILE" "$new_env"
mv "$new_env" "$ENV_FILE"
cp "$work/docker-compose.yml" "$COMPOSE_FILE.new" && mv "$COMPOSE_FILE.new" "$COMPOSE_FILE"
mkdir -p "$NASIHA_DIR/scripts"
# Temp name then mv, so a backup starting mid-deploy never runs a half-copied script.
for script in backup.sh restore.sh; do
  cp "$work/$script" "$NASIHA_DIR/scripts/.$script.new"
  chmod 755 "$NASIHA_DIR/scripts/.$script.new"
  mv "$NASIHA_DIR/scripts/.$script.new" "$NASIHA_DIR/scripts/$script"
done
if [ -n "$changed" ]; then
  echo "    Only app and worker are recreated now. If other services changed above, apply them by hand:"
  echo "      cd $NASIHA_DIR && docker compose up -d <service>"
fi

restart_app() {
  (cd "$NASIHA_DIR" && docker compose -p "$COMPOSE_PROJECT" up -d app worker)
}

wait_healthy() {
  local want="$1" i health
  for ((i = 1; i <= HEALTH_TRIES; i++)); do
    health="$(local_health)"
    if [ "$health" = "200 $want" ]; then return 0; fi
    echo "    ...attempt $i: /api/health is '$health', waiting for '200 $want'"
    sleep "$HEALTH_SLEEP"
  done
  return 1
}

echo "==> [5/7] Recreating app and worker..."
if restart_app && wait_healthy "$sha"; then
  echo "==> [6/7] $sha is serving and healthy."
  echo "==> [7/7] Pruning unused images..."
  docker image prune -f > /dev/null || echo "    WARNING: image prune failed; this doesn't affect the deploy." >&2
  echo "deployed=$sha"
  exit 0
fi

echo "==> $sha did not become healthy. Putting the previous version back..." >&2
cp -p "$STATE_DIR/env.before-deploy" "$ENV_FILE"
[ -f "$STATE_DIR/compose.before-deploy" ] && cp -p "$STATE_DIR/compose.before-deploy" "$COMPOSE_FILE"
if restart_app; then
  if [[ "$previous_tag" =~ $FULL_SHA ]] && wait_healthy "$previous_tag"; then
    echo "    The previous version ($previous_tag) is serving again." >&2
  else
    echo "    The previous version (${previous_tag:-unknown}) was started; it hasn't confirmed it is healthy. Check 'docker logs ${COMPOSE_PROJECT}-app-1'." >&2
  fi
else
  echo "    Couldn't start the previous version. Check 'docker logs ${COMPOSE_PROJECT}-app-1' now." >&2
fi
fail "the deploy of $sha failed and was rolled back. Database migrations it ran are not undone."
