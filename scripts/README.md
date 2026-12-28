# Deploying to production

Production (`nasihaforyou.org`, the Bluehost VPS) is deployed by a **release
in Planwright**. Homelab (`test.nasihaforyou.org`) is unchanged: it rebuilds
from its own checkout (`cd homelab && docker compose up -d --build app
worker`) and stays the place to try a change before releasing it.

## How a release works

1. **Every push to `main` builds once.** `.github/workflows/build.yml` builds
   `web/` and pushes `fz96tw/nasihaonline-app:<sha>` and
   `fz96tw/nasihaonline-worker:<sha>` (the same image under both names),
   tagged with the full 40-character commit, with that commit baked in as
   `GIT_COMMIT`. It runs no tests (owner's decision, 2026-12-28; tests run
   locally), but `next build` type-checks, so code that doesn't compile has no
   image. A newer push never cancels a running build. Pull requests never run
   it, so they never see the Docker Hub token. Only the last commit of each
   push gets an image.
2. **Planwright offers a commit for release** once that run has succeeded and
   its objectives are approved.
3. **Release starts `.github/workflows/deploy-prod.yml`** with the commit
   (`sha`), Planwright's `deployment_id` and the commit it believes is live
   (`expected_live_sha`). The workflow follows Planwright's contract
   ("Workflow contract" in `docs/release-triggered-deploy-plan.md`,
   toddamerrill/Planwright):
   - **guard** changes nothing. It refuses a malformed `sha`, one that isn't
     on `main`, or one with no published image, before connecting to the VPS.
     It then asks the VPS what is live (`check`), and stops with
     `::error title=planwright-live-mismatch::expected=… actual=…` if
     production is on neither `expected_live_sha` nor `sha`. A release also
     refuses a commit older than the live one or the last one attempted.
   - **deploy** runs `deploy <sha>` on the VPS (below), then checks that
     `https://nasihaforyou.org/api/health` is healthy and reports `<sha>`. If
     it doesn't, it deploys the previous commit again and the run fails.
     Finally it warms the homepage (a warning only, as before).
   - Only one deploy runs at a time and none is ever cancelled. A check runs in
     a group of its own, so it can't cancel a waiting deploy.
4. **Planwright marks the work Released only if the run succeeds.** A run that
   rolled back still fails.

`mode: check` (Planwright's Detect, and its daily check) reports
`::notice title=planwright-live-commit::actual=<sha>` and changes nothing. If
the live commit can't be read, the check fails and reports no commit.

### On the VPS: `nasiha-deploy`

The workflow reaches the VPS with a deploy-only SSH key whose
`authorized_keys` line forces `/usr/local/bin/nasiha-deploy` (from
`vps/deploy/nasiha-deploy.sh`). The key gets no shell, no pty, no forwarding
and no `scp`/`sftp`: whatever the client asks to run, sshd runs this script,
which accepts exactly `check` or `deploy <full commit>`.

- `check` prints `live=<sha> attempted=<sha|none>`. The live commit is the
  running app container's image tag, and it counts only if `/api/health` on
  the VPS's own port (127.0.0.1:3010) reports the same full commit.
- `deploy <sha>` takes a lock (one deploy at a time, including by hand),
  checks with GitHub that the commit is on `main`, pulls its two images,
  downloads that commit's `vps/docker-compose.yml`, `scripts/backup.sh` and
  `scripts/restore.sh` from GitHub, and validates the compose file with
  `docker compose config`. Only then does it change anything: it saves the
  current compose file and `.env`, records the commit as attempted, writes
  `NASIHA_IMAGE_TAG=<sha>` into `.env`, installs the compose file and backup
  scripts, recreates **only `app` and `worker`**, and waits up to ~3 minutes
  for `/api/health` to answer 200 with this commit. If it doesn't, it puts the
  saved compose file and `.env` back, recreates app and worker on the previous
  version, and fails.
- If other services changed in the compose file, it says so: they aren't
  recreated. Apply them by hand (`cd /home/ubuntu/nasiha && docker compose up
  -d <service>`).

`vps/docker-compose.yml` runs app and worker at
`${NASIHA_IMAGE_TAG:?…}`, never `:latest`. The tag lives in
`/home/ubuntu/nasiha/.env`, so a manual `docker compose up -d` keeps the
deployed version, and compose refuses to run at all if the tag is missing
(that includes the nightly backup's `docker compose exec`, so don't remove
the line).

## One-time setup (the owner, by hand)

1. **Merge to `main`** (this branch), which also runs the first build.
2. **Repository settings on GitHub** (Settings → Secrets and variables →
   Actions):
   - Variable `NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY`: the value in
     `homelab/.env` (public by design; the build refuses to run without it).
   - Secret `DOCKERHUB_USERNAME` (`fz96tw`) and `DOCKERHUB_TOKEN`: a Docker
     Hub access token with Read & Write on the two repositories.
   - Secret `VPS_DEPLOY_SSH_KEY`: the private half of the new deploy key.
   - Secret `VPS_SSH_KNOWN_HOSTS`: the VPS host key line, from
     `ssh-keyscan -t ed25519 50.6.224.185` (compare its fingerprint with
     `ssh 50.6.224.185 'ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub'`).
3. **A new key only for deploys** (don't reuse your own):
   `ssh-keygen -t ed25519 -N '' -C nasiha-release-deploy -f nasiha-release-deploy`.
4. **Install the script and the key on the VPS** (with your own access):

   ```bash
   scp vps/deploy/nasiha-deploy.sh 50.6.224.185:/tmp/nasiha-deploy
   ssh 50.6.224.185 'sudo install -o root -g root -m 755 /tmp/nasiha-deploy /usr/local/bin/nasiha-deploy'
   # One line, appended to ~ubuntu/.ssh/authorized_keys:
   restrict,command="/usr/local/bin/nasiha-deploy" ssh-ed25519 AAAA… nasiha-release-deploy
   ```

   The script is not updated by deploys, on purpose: it is the security
   boundary. Reinstall it the same way after changing it.
5. **Pin the first version by hand**: once the first build has published an
   image for `main`'s tip, run the VPS script once with the deploy key:

   ```bash
   ssh -i nasiha-release-deploy ubuntu@50.6.224.185 "deploy <full commit of main's tip>"
   ```

   It does what a release does on the VPS (writes `NASIHA_IMAGE_TAG`,
   installs the pinned compose file, recreates app and worker, waits for
   health, rolls back on failure) and uses the image GitHub built, unlike
   `./scripts/deploy-vps.sh`, which would rebuild it on your machine. Warm
   the homepage afterwards by loading it once. Until this is done production
   runs `:latest`, and `check` fails because the live commit is unknown, so
   the workflow can't do this first deploy itself. (Done 2026-12-28 with
   `5b0ce053`.)
6. **In Planwright**: approve Actions: write for the Planwright GitHub App,
   click Detect (it should report the commit from step 5), and set the
   project's deploy setting to **Deploy on Release**.

Check the key's limits once from your machine:
`ssh -i nasiha-release-deploy ubuntu@50.6.224.185 check` prints the live
commit; `… ubuntu@50.6.224.185 ls`, `… -t …` (a shell) and
`scp -i nasiha-release-deploy somefile ubuntu@50.6.224.185:` are all refused.

## Rolling back

Run **Deploy to Production** from the Actions tab with `mode: rollback` and
`sha` set to the earlier commit (it must be on `main` and have an image; every
`main` push since the cutover has one). A rollback skips only the "not older
than live" check, and goes through the same health wait and automatic undo.
Afterwards click Detect in Planwright, so it records the commit that is live.

**What a rollback does not undo:**
- **Database migrations and seeding.** They run when the app container starts
  (`prisma migrate deploy && prisma/seed.ts`), and nothing reverses them. Code
  older than a migration it doesn't know about usually keeps working (extra
  columns and tables are ignored), but a migration that dropped or renamed
  something the old code needs will break it: restore the database from a
  backup in that case (`docs/Nasiha_Backup_and_Restore_Runbook.md`).
- **Changes to services other than app and worker**, if you applied them by
  hand.
- **Data written meanwhile**, emails sent and other side effects.
- A release refuses anything older than the commit last *attempted*, even
  one that failed and rolled back, because it may already have migrated the
  database. To go back past it, use `rollback`.

## Deploying by hand (GitHub or Planwright unavailable)

```bash
./scripts/deploy-vps.sh
```

Builds the image for the current `HEAD` on this machine, pushes it to Docker
Hub tagged with the full commit, copies this checkout's compose file and
backup scripts to the VPS and runs `nasiha-deploy deploy <sha> --from-dir
…` there with your own SSH access, so it gets the same lock, pin, health wait
and automatic rollback without asking GitHub. It then checks the public site
serves the commit and warms the homepage. Requires `docker login`, your VPS
SSH alias and a clean working tree.

- Deploy a commit that is on `main`. Planwright checks that what it releases
  contains the live commit, so a live commit from another branch stops every
  release until `main` is live again.
- Planwright doesn't see a deploy by hand until its next check; click Detect
  afterwards.
- If even the VPS script can't be used, the last resort is editing
  `NASIHA_IMAGE_TAG` in `/home/ubuntu/nasiha/.env` to a published commit and
  running `docker compose pull app worker && docker compose up -d app worker`
  there.

# Backup / restore scripts

> **Recovering production?** Follow the step-by-step runbook in
> [`docs/Nasiha_Backup_and_Restore_Runbook.md`](../docs/Nasiha_Backup_and_Restore_Runbook.md).

Backs up Postgres and MinIO from the docker-compose stack (`postgres`, `minio`
services), with `docker compose up` already running. The scripts find the
compose project themselves: `$COMPOSE_DIR` if set, else the script's parent
dir if it contains a `docker-compose.yml` (the VPS layout,
`/home/ubuntu/nasiha/scripts/`), else `<repo>/homelab` (this checkout). The
`docker compose` commands in the manual steps below must be run from that same
directory.

## Config (env vars, all optional — defaults match docker-compose.yml)

- `BACKUP_ROOT` — where backups are written (default `~/backups/nasiha`)
- `RETENTION_DAYS` — how long to keep old backups (default `14`)
- `PG_USER` (default `nasiha`), `PG_DB` (default `nasiha`)
- `MINIO_ACCESS_KEY` (default `nasiha`), `MINIO_SECRET_KEY` (default `nasiha123`)
- `MINIO_BUCKETS` — space-separated bucket list (default: every bucket on the
  server, so recordings and any new buckets are included automatically)
- `COMPOSE_DIR` — compose project directory (default: auto-detected, above)

`mc` runs from the same image as the running `minio` container (the
`minio/mc` image is no longer pullable from Docker Hub), as the invoking user
so backup files aren't root-owned.

## Taking a backup

```bash
./scripts/backup.sh
```

Writes to `$BACKUP_ROOT/<timestamp>/`:
- `postgres/<db>-<timestamp>.sql.gz` — gzipped `pg_dump`
- `minio/<bucket>/...` — mirrored copy of each bucket

Prunes backup folders older than `RETENTION_DAYS` automatically.

## Nightly backups on the VPS (production)

A systemd timer runs `backup.sh` every night at 08:00 UTC on the VPS, writing
to `/home/ubuntu/backups/nasiha/` with 7-day retention (`RETENTION_DAYS` in the service unit). The unit files live
in `vps/systemd/`; the script is copied to `/home/ubuntu/nasiha/scripts/`.
(The VPS image has no `cron`, and the timer's `Persistent=true` also runs a
missed backup after downtime.)

```bash
# check status / last run / logs
ssh 50.6.224.185 'systemctl list-timers nasiha-backup.timer; journalctl -u nasiha-backup -n 30'
# run one now
ssh 50.6.224.185 'sudo systemctl start nasiha-backup.service'

# (re)install after changing the unit files
scp vps/systemd/nasiha-backup.* 50.6.224.185:/tmp/
ssh 50.6.224.185 'sudo install -m 644 /tmp/nasiha-backup.* /etc/systemd/system/ && \
  sudo systemctl daemon-reload && sudo systemctl enable --now nasiha-backup.timer'
```

`deploy-vps.sh` copies `backup.sh` and `restore.sh` to the VPS on every
deploy, so script edits go live with the next deploy. The systemd unit files
are not synced — re-run the install above after changing them.

**This only writes to local disk on the host.** For real disaster recovery
(surviving total host failure) the resulting `$BACKUP_ROOT` directory still
needs to be shipped somewhere off this machine — no offsite step is wired up
yet.

## Testing a restore (safe — does not touch real data)

```bash
./scripts/restore.sh ~/backups/nasiha/<timestamp>
```

- Restores Postgres into a throwaway database: `nasiha_restore_test`
  (override with `PG_RESTORE_DB`)
- Restores MinIO into throwaway buckets: `<bucket>-restore-test`
  (override the suffix with `MINIO_BUCKET_SUFFIX`)

Inspect the throwaway db/buckets to confirm the backup is actually valid,
then clean up:

```bash
docker compose exec postgres dropdb -U nasiha nasiha_restore_test
# and remove the *-restore-test buckets via mc rb --force
```

Run this periodically — an untested backup is a hope, not a plan.

## Restoring to the REAL production database (destructive)

There is no automated script for this on purpose — it overwrites live data
and should not be a one-command operation. Do this manually, carefully:

1. **Take a fresh backup of the current state first**, in case this restore
   turns out to be a mistake:
   ```bash
   ./scripts/backup.sh
   ```
2. **Stop the app and worker** so nothing writes during the restore:
   ```bash
   docker compose stop app worker
   ```
3. **Restore Postgres** — the plain dump only has `CREATE TABLE`, not `DROP
   TABLE`, so the target db must be empty first:
   ```bash
   docker compose exec postgres dropdb -U nasiha nasiha
   docker compose exec postgres createdb -U nasiha nasiha
   gunzip -c ~/backups/nasiha/<timestamp>/postgres/*.sql.gz \
     | docker compose exec -T postgres psql -U nasiha -d nasiha
   ```
4. **Restore MinIO** — mirror straight into the real bucket names. Add
   `--remove` if you want the bucket to exactly match the backup (deletes
   anything added since the backup was taken):
   ```bash
   MINIO_CONTAINER="$(docker compose ps -q minio)"
   MC_IMAGE="$(docker inspect -f '{{.Config.Image}}' "$MINIO_CONTAINER")"
   docker run --rm \
     --network "container:${MINIO_CONTAINER}" \
     -e "MC_HOST_local=http://nasiha:nasiha123@localhost:9000" \
     -v ~/backups/nasiha/<timestamp>/minio/attachments:/restore \
     --entrypoint mc "$MC_IMAGE" \
     mirror --overwrite --remove /restore local/attachments
   # repeat for each bucket dir in the backup (avatars, documents, recordings, ...)
   ```
5. **Verify the data**, then bring the app back up:
   ```bash
   docker compose start app worker
   ```

Double-check you're pointed at the actual production host/db before running
step 3 — there is nothing in these commands that will stop you from doing
this against the wrong environment.

## Showup (separate service, separate stack)

```bash
./scripts/deploy-showup.sh            # DRY_RUN=1 to preview the push/ssh steps
```

Deploys `showup/` to https://showup.cloudcurio.com from its own compose project
(`vps/showup/`, at `/home/ubuntu/showup` on the VPS). Builds and pushes
`fz96tw/showup-app`, then pulls and recreates only the `showup` service; it never
touches the Nasiha stack. One-time VPS setup (DNS, proxy host, MinIO bucket via
`setup-minio-showup-recordings.sh`, LiveKit webhook) is in `vps/showup/README.md`.
