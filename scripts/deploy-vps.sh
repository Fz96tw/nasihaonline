#!/usr/bin/env bash
# Deploys the current git HEAD to the VPS (nasihaforyou.org) BY HAND.
#
# The normal path is a release from Planwright: .github/workflows/build.yml
# publishes an image for every push to main, and .github/workflows/deploy-prod.yml
# deploys one of them (see scripts/README.md). Use this script only when that
# path is unavailable (GitHub Actions or Planwright down, the deploy key lost)
# or for the one-time cutover to pinned versions.
#
# It builds the image on this machine, pushes it to Docker Hub tagged with the
# full 40-character commit, copies this checkout's compose file and backup
# scripts to the VPS, and runs the same script the release deploy runs there
# (/usr/local/bin/nasiha-deploy, from vps/deploy/nasiha-deploy.sh) with
# --from-dir, so a deploy by hand gets the same lock, version pin, health wait
# and automatic rollback, without needing GitHub. It then checks the public
# site serves the commit and warms the homepage.
#
# Requires: docker logged into Docker Hub (`docker login`), your own SSH access
# to the VPS (~/.ssh/config: Host 50.6.224.185, User ubuntu, IdentityFile
# ~/.ssh/id_ed25519_nasiha_vps), and nasiha-deploy installed there.
#
# Deploy commits that are on main. Planwright's next release checks that the
# live commit is an ancestor of what it ships, so a live commit that isn't on
# main makes every release stop until one is deployed by hand or rolled back.
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
VPS_HOST="${VPS_HOST:-50.6.224.185}"
VPS_DIR="${VPS_DIR:-/home/ubuntu/nasiha}"
IMAGE_APP="${IMAGE_APP:-fz96tw/nasihaonline-app}"
IMAGE_WORKER="${IMAGE_WORKER:-fz96tw/nasihaonline-worker}"
# Baked into the compiled bundle at build time (Next.js inlines every
# NEXT_PUBLIC_* reference, server code included), so it has to be the VPS's
# real domain. Same value .github/workflows/build.yml uses.
PROD_APP_URL="${PROD_APP_URL:-https://nasihaforyou.org}"
LOCAL_COMPOSE="vps/docker-compose.yml"
REMOTE_COMPOSE="$VPS_DIR/docker-compose.yml"
SSH="${SSH:-ssh}"
SCP="${SCP:-scp}"

cd "$REPO_ROOT"

if [ -n "$(git status --porcelain)" ]; then
  echo "Working tree has uncommitted changes — commit or stash first, so the deployed image traces back to a real commit." >&2
  exit 1
fi

GIT_SHA="$(git rev-parse HEAD)"
echo "==> Deploying commit $GIT_SHA to $VPS_HOST by hand"
git fetch -q origin main || true
if ! git merge-base --is-ancestor "$GIT_SHA" origin/main 2>/dev/null; then
  echo "    WARNING: $GIT_SHA is not on origin/main. Planwright releases will stop until main is live again (see the header)." >&2
fi

CLERK_KEY="$(grep '^NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY=' homelab/.env | cut -d= -f2-)"
if [ -z "$CLERK_KEY" ]; then
  echo "Couldn't read NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY from homelab/.env" >&2
  exit 1
fi

echo "==> [1/6] Comparing the VPS compose file with $LOCAL_COMPOSE..."
COMPOSE_TMP="$(mktemp -d)"
trap 'rm -rf "$COMPOSE_TMP"' EXIT
if ! $SSH "$VPS_HOST" "cat '$REMOTE_COMPOSE'" > "$COMPOSE_TMP/remote.yml"; then
  echo "Couldn't read $REMOTE_COMPOSE on $VPS_HOST." >&2
  exit 1
fi
if cmp -s "$COMPOSE_TMP/remote.yml" "$LOCAL_COMPOSE"; then
  echo "    Already up to date."
else
  echo "    The VPS compose file differs from $LOCAL_COMPOSE (- VPS, + repo):"
  diff -u --label "VPS $REMOTE_COMPOSE" --label "repo $LOCAL_COMPOSE" "$COMPOSE_TMP/remote.yml" "$LOCAL_COMPOSE" | sed 's/^/    /' || true
  echo "    Only app and worker are recreated; apply other services' changes afterwards with"
  echo "      ssh $VPS_HOST 'cd $VPS_DIR && docker compose up -d <service>'"
  if [ "${DEPLOY_YES:-}" = "1" ]; then
    echo "    DEPLOY_YES=1 — the repo's compose file will be installed on the VPS."
  elif [ -t 0 ]; then
    read -r -p "    Install the repo's compose file on the VPS as part of this deploy? [y/N] " REPLY
    case "$REPLY" in
      y|Y|yes|YES) ;;
      *) echo "Deploy cancelled — nothing was built or changed." >&2; exit 1 ;;
    esac
  else
    echo "The compose file differs and this isn't an interactive terminal — rerun with DEPLOY_YES=1 to accept the diff above." >&2
    exit 1
  fi
fi

echo "==> [2/6] Building the image (a full next build — a few minutes)..."
docker build \
  --build-arg GIT_COMMIT="$GIT_SHA" \
  --build-arg NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY="$CLERK_KEY" \
  --build-arg NEXT_PUBLIC_APP_URL="$PROD_APP_URL" \
  -t "$IMAGE_APP:$GIT_SHA" -t "$IMAGE_WORKER:$GIT_SHA" \
  web/

echo "==> [3/6] Pushing to Docker Hub..."
docker push "$IMAGE_APP:$GIT_SHA"
docker push "$IMAGE_WORKER:$GIT_SHA"

echo "==> [4/6] Deploying on the VPS..."
REMOTE_TMP="$($SSH "$VPS_HOST" "mktemp -d /tmp/nasiha-deploy.XXXXXX")"
$SCP "$LOCAL_COMPOSE" "$VPS_HOST:$REMOTE_TMP/docker-compose.yml"
$SCP scripts/backup.sh scripts/restore.sh "$VPS_HOST:$REMOTE_TMP/"
# Same steps as a release: lock, pin the tag, install the compose file and
# backup scripts, recreate app and worker, wait for health, roll back on failure.
DEPLOY_STATUS=0
$SSH "$VPS_HOST" "/usr/local/bin/nasiha-deploy deploy $GIT_SHA --from-dir $REMOTE_TMP" || DEPLOY_STATUS=$?
$SSH "$VPS_HOST" "rm -rf '$REMOTE_TMP'" || true
if [ "$DEPLOY_STATUS" -ne 0 ]; then
  echo "The deploy failed on the VPS (see above). Check 'ssh $VPS_HOST docker logs nasiha-app-1'." >&2
  exit 1
fi

echo "==> [5/6] Checking $PROD_APP_URL serves $GIT_SHA..."
SERVED=""
for i in 1 2 3 4 5 6 7 8 9 10 11 12; do
  SERVED="$(curl -s --max-time 10 "$PROD_APP_URL/api/health" | { grep -oE '"commit":"[0-9a-f]{40}"' || true; } | cut -d'"' -f4)"
  [ "$SERVED" = "$GIT_SHA" ] && break
  echo "    ...attempt $i: the public site reports '${SERVED:-no commit}', retrying"
  sleep 5
done
if [ "$SERVED" != "$GIT_SHA" ]; then
  echo "The VPS reports $GIT_SHA healthy, but $PROD_APP_URL serves '${SERVED:-no commit}'. Check the proxy (nginx-proxy-manager) and 'docker logs nasiha-app-1'." >&2
  exit 1
fi
echo "==> Deployed $GIT_SHA. Health check OK."

echo "==> [6/6] Warming the homepage cache..."
# The homepage is prerendered during `docker build`, which has no route to
# the database, so the image ships a copy whose "Find Your Community" list is
# empty (CommunitiesSection's .catch(() => [])). ISR (revalidate = 60 in
# app/layout.tsx) serves that stale copy to the first visitor and rebuilds in
# the background, so request it ourselves now and wait until the rebuilt
# page, which has the per-community "community-desc-" ids, is the one being served.
WARM="no"
for _ in 1 2 3 4 5 6 7 8 9 10; do
  if curl -s --max-time 15 "$PROD_APP_URL/" | grep -q 'community-desc-'; then
    WARM="yes"
    break
  fi
  sleep 3
done
if [ "$WARM" = "yes" ]; then
  echo "    Homepage is serving the live communities list."
else
  echo "    WARNING: homepage still has no communities after ~30s. Check that the DB has communities and 'docker logs nasiha-app-1'." >&2
fi

# Each build leaves a local :<sha> tag behind; keep only this one.
for img in "$IMAGE_APP" "$IMAGE_WORKER"; do
  docker images "$img" --format '{{.Tag}}' | { grep -v -E "^$GIT_SHA\$" || true; } | while read -r tag; do
    docker rmi "$img:$tag" > /dev/null || true
  done
done
