// Release-triggered VPS deploy (objective 84b40da8): the build and deploy workflows, the pinned compose
// file and vps/deploy/nasiha-deploy.sh, the one script the deploy key may run on the VPS.
//
// The VPS script runs for real here, against a scratch directory and fake `docker` and `curl` on PATH.
// Workflow steps are run the way GitHub runs them (bash -eo pipefail) with fake ssh/git/docker/curl, so
// what is tested is the shipped YAML, not a copy. These tests are local only: no GitHub workflow runs
// them (owner's decision, 2026-12-28).
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";

// js-yaml is already installed with eslint; it only parses the workflow files here.
const yaml = createRequire(import.meta.url)("js-yaml") as { load: (text: string) => unknown };

const REPO = join(import.meta.dirname, "..", "..");
const GATE = join(REPO, "vps/deploy/nasiha-deploy.sh");
const COMPOSE = join(REPO, "vps/docker-compose.yml");
const BUILD_YML = join(REPO, ".github/workflows/build.yml");
const DEPLOY_YML = join(REPO, ".github/workflows/deploy-prod.yml");
const README = join(REPO, "scripts/README.md");

const OLD = "1111111111111111111111111111111111111111";
const NEW = "2222222222222222222222222222222222222222";
const OTHER = "3333333333333333333333333333333333333333";
// Has letters, so upper-casing it really makes it invalid.
const UPPER = "abcdef0123456789abcdef0123456789abcdef01".toUpperCase();

const scratch: string[] = [];
after(() => scratch.forEach((dir) => rmSync(dir, { recursive: true, force: true })));

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "nasiha-deploy-test-"));
  scratch.push(dir);
  return dir;
}

function writeExecutable(path: string, body: string) {
  writeFileSync(path, body);
  chmodSync(path, 0o755);
}

// ---------------------------------------------------------------------------------------------------
// The VPS script, against a fake server
// ---------------------------------------------------------------------------------------------------

const FAKE_DOCKER = `#!/usr/bin/env bash
echo "docker $*" >> "$FAKE_LOG"
case "$1" in
  ps)
    tag=$(cat "$FAKE_STATE/running" 2>/dev/null || true)
    [ -n "$tag" ] && echo "fz96tw/nasihaonline-app:$tag"
    exit 0 ;;
  pull)
    image="\${@: -1}"
    if grep -qx "\${image##*:}" "$FAKE_STATE/missing" 2>/dev/null; then exit 1; fi
    exit 0 ;;
  image) exit 0 ;;
  compose)
    if [[ " $* " == *" config "* ]]; then [ -f "$FAKE_STATE/compose-invalid" ] && exit 1; exit 0; fi
    if [[ " $* " == *" up -d app worker "* ]]; then
      tag=$(grep '^NASIHA_IMAGE_TAG=' "$NASIHA_DEPLOY_DIR/.env" | cut -d= -f2)
      echo "\${tag:-latest}" > "$FAKE_STATE/running"
      exit 0
    fi
    exit 1 ;;
esac
exit 1
`;

const FAKE_SERVER_CURL = `#!/usr/bin/env bash
echo "curl $*" >> "$FAKE_LOG"
out=""; fmt=""; url=""
while [ $# -gt 0 ]; do
  case "$1" in
    -o) out=$2; shift 2 ;;
    -w) fmt=$2; shift 2 ;;
    -H | --max-time) shift 2 ;;
    -*) shift ;;
    *) url=$1; shift ;;
  esac
done
emit() { if [ -n "$out" ]; then printf '%s' "$1" > "$out"; else printf '%s' "$1"; fi; }
case "$url" in
  http://health.test/*)
    tag=$(cat "$FAKE_STATE/running" 2>/dev/null || true)
    if [ -z "$tag" ]; then [ -n "$fmt" ] && printf 000; exit 7; fi
    if grep -qx "$tag" "$FAKE_STATE/unhealthy" 2>/dev/null; then
      emit "{\\"ok\\":false,\\"db\\":\\"down\\",\\"redis\\":\\"ok\\",\\"commit\\":\\"$tag\\"}"; printf 503; exit 0
    fi
    if [[ "$tag" =~ ^[0-9a-f]{40}$ ]]; then
      emit "{\\"ok\\":true,\\"db\\":\\"ok\\",\\"redis\\":\\"ok\\",\\"commit\\":\\"$tag\\"}"
    else
      emit '{"ok":true,"db":"ok","redis":"ok","commit":null}'
    fi
    printf 200; exit 0 ;;
  https://api.github.test/*)
    [ -f "$FAKE_STATE/github-down" ] && exit 22
    emit "{\\"status\\": \\"$(cat "$FAKE_STATE/compare" 2>/dev/null || echo behind)\\"}"; exit 0 ;;
  https://raw.test/*)
    path=\${url#https://raw.test/Fz96tw/nasihaonline/}
    cp "$FAKE_REPO/\${path#*/}" "$out"; exit 0 ;;
esac
exit 22
`;

type Server = {
  dir: string;
  state: string;
  log: string;
  env: Record<string, string>;
  run: (opts: { forced?: string; args?: string[] }) => { status: number | null; stdout: string; stderr: string };
  docker: () => string;
  read: (path: string) => string;
  setRunning: (tag: string) => void;
};

/** A scratch /home/ubuntu/nasiha, running `previous` (or nothing), with .env and an old compose file. */
function fakeServer(previous: string | null = OLD): Server {
  const root = tempDir();
  const dir = join(root, "nasiha");
  const state = join(root, "fake");
  const bin = join(root, "bin");
  for (const d of [dir, state, bin]) mkdirSync(d, { recursive: true });
  writeFileSync(
    join(dir, ".env"),
    `CLERK_SECRET_KEY=keep-me\n${previous && previous !== "latest" ? `NASIHA_IMAGE_TAG=${previous}\n` : ""}RESEND_API_KEY=keep-me-too\n`,
    { mode: 0o600 },
  );
  writeFileSync(join(dir, "docker-compose.yml"), "services: {} # the old compose file\n");
  if (previous) writeFileSync(join(state, "running"), `${previous}\n`);
  writeExecutable(join(bin, "docker"), FAKE_DOCKER);
  writeExecutable(join(bin, "curl"), FAKE_SERVER_CURL);
  writeExecutable(join(bin, "sleep"), "#!/bin/sh\nexit 0\n");
  const log = join(state, "log");
  writeFileSync(log, "");
  const env: Record<string, string> = {
    PATH: `${bin}:${process.env.PATH}`,
    HOME: root,
    FAKE_LOG: log,
    FAKE_STATE: state,
    FAKE_REPO: REPO,
    NASIHA_DEPLOY_DIR: dir,
    NASIHA_DEPLOY_STATE_DIR: join(dir, ".deploy"),
    NASIHA_DEPLOY_GITHUB_API: "https://api.github.test",
    NASIHA_DEPLOY_GITHUB_RAW: "https://raw.test",
    NASIHA_DEPLOY_HEALTH_URL: "http://health.test/api/health",
    NASIHA_DEPLOY_HEALTH_TRIES: "2",
    NASIHA_DEPLOY_HEALTH_SLEEP: "0",
  };
  return {
    dir,
    state,
    log,
    env,
    run({ forced, args = [] }) {
      const result = spawnSync("bash", [GATE, ...args], {
        env: (forced === undefined ? env : { ...env, SSH_ORIGINAL_COMMAND: forced }) as NodeJS.ProcessEnv,
        encoding: "utf8",
      });
      return { status: result.status, stdout: result.stdout, stderr: result.stderr };
    },
    docker: () =>
      readFileSync(log, "utf8")
        .split("\n")
        .filter((line) => line.startsWith("docker "))
        .join("\n"),
    read: (path) => readFileSync(join(dir, path), "utf8"),
    setRunning: (tag) => writeFileSync(join(state, "running"), `${tag}\n`),
  };
}

function snapshot(server: Server) {
  return {
    env: server.read(".env"),
    compose: server.read("docker-compose.yml"),
    running: readFileSync(join(server.state, "running"), "utf8"),
  };
}

const CHANGING = /docker (compose .*up|image prune)/;

test("[AC:84b40da8:ac_5] check prints the live and attempted commits and changes nothing", () => {
  const server = fakeServer(OLD);
  const before = snapshot(server);
  const result = server.run({ forced: "check" });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, `live=${OLD} attempted=none\n`);
  assert.deepEqual(snapshot(server), before);
  assert.doesNotMatch(server.docker(), CHANGING);
  assert.ok(!existsSync(join(server.dir, ".deploy")), "a check must not even create the state directory");

  mkdirSync(join(server.dir, ".deploy"));
  writeFileSync(join(server.dir, ".deploy/attempted"), `${NEW}\n`);
  assert.equal(server.run({ forced: "check" }).stdout, `live=${OLD} attempted=${NEW}\n`);
});

test("[AC:84b40da8:ac_12] check fails and reports no commit when the live commit can't be read", () => {
  for (const setup of [
    (s: Server) => s.setRunning("latest"), // the pre-cutover :latest container
    (s: Server) => rmSync(join(s.state, "running")), // nothing running, health unreachable
  ]) {
    const server = fakeServer(OLD);
    setup(server);
    const result = server.run({ forced: "check" });
    assert.equal(result.status, 1);
    assert.doesNotMatch(result.stdout, /live=/);
    assert.match(result.stderr, /can't read the live commit/);
  }
});

test("[AC:84b40da8:ac_8] the deploy key's command accepts only check or deploy of a full commit", () => {
  const refused = [
    "",
    "bash",
    "sh -c id",
    "scp -t .",
    "/usr/lib/openssh/sftp-server",
    "internal-sftp",
    "check extra",
    " check",
    "check;id",
    "check\nid",
    "deploy",
    "deploy 2222222",
    `deploy ${UPPER}`,
    `deploy ${NEW}0`,
    `deploy ${NEW} --from-dir /tmp/x`,
    `deploy ${NEW};id`,
    `deploy $(id)`,
    "rollback " + NEW,
  ];
  for (const command of refused) {
    const server = fakeServer(OLD);
    const before = snapshot(server);
    const result = server.run({ forced: command });
    assert.equal(result.status, 1, `${JSON.stringify(command)} must be refused`);
    assert.match(result.stderr, /accepted requests: 'check' or 'deploy <full 40-character commit>'/);
    assert.equal(server.docker(), "", `${JSON.stringify(command)} must not run anything`);
    assert.deepEqual(snapshot(server), before);
  }
  // Arguments on the command line (only possible from a normal login) are just as strict.
  for (const args of [[], ["check", "x"], ["deploy", "abc"], ["deploy", NEW, "--from", "/tmp"], ["shell"]]) {
    assert.equal(fakeServer(OLD).run({ args }).status, 1, `${JSON.stringify(args)} must be refused`);
  }
});

test("[AC:84b40da8:ac_8] the documented authorized_keys line forces the script with every forwarding off", () => {
  const readme = readFileSync(README, "utf8");
  assert.match(readme, /restrict,command="\/usr\/local\/bin\/nasiha-deploy" ssh-ed25519 /);
  assert.match(readFileSync(GATE, "utf8"), /restrict,command="\/usr\/local\/bin\/nasiha-deploy"/);
  // The deploy key never copies files: no workflow uses scp, rsync or sftp.
  assert.doesNotMatch(withoutComments(readFileSync(DEPLOY_YML, "utf8")), /\b(scp|rsync|sftp)\b/);
});

test("[AC:84b40da8:ac_7] [AC:84b40da8:ac_2] a deploy syncs the compose file and backup scripts, pins the tag and recreates only app and worker", () => {
  const server = fakeServer(OLD);
  const result = server.run({ forced: `deploy ${NEW}` });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, new RegExp(`deployed=${NEW}\\n$`));

  // Compose file: this commit's, validated first. Backup scripts: this commit's, executable.
  assert.equal(server.read("docker-compose.yml"), readFileSync(COMPOSE, "utf8"));
  assert.match(server.docker(), /docker compose --project-directory \S+ -p nasiha -f \S+ config -q/);
  for (const script of ["backup.sh", "restore.sh"]) {
    assert.equal(server.read(`scripts/${script}`), readFileSync(join(REPO, "scripts", script), "utf8"));
    assert.equal(statSync(join(server.dir, "scripts", script)).mode & 0o777, 0o755);
  }
  // The old compose file is kept next to the new one.
  const backups = readdirSync(server.dir).filter((name) => name.startsWith("docker-compose.yml.bak-"));
  assert.equal(backups.length, 1);
  assert.equal(server.read(backups[0]), "services: {} # the old compose file\n");

  // The version is pinned in .env (other settings untouched, still private) and recorded as attempted.
  const env = server.read(".env");
  assert.deepEqual(env.trim().split("\n").sort(), ["CLERK_SECRET_KEY=keep-me", `NASIHA_IMAGE_TAG=${NEW}`, "RESEND_API_KEY=keep-me-too"]);
  assert.equal(statSync(join(server.dir, ".env")).mode & 0o777, 0o600);
  assert.equal(server.read(".deploy/attempted").trim(), NEW);

  // Only app and worker are recreated; images are pulled by commit, never :latest.
  const ups = server.docker().split("\n").filter((line) => / up /.test(line));
  assert.deepEqual(ups, ["docker compose -p nasiha up -d app worker"]);
  assert.match(server.docker(), new RegExp(`docker pull -q fz96tw/nasihaonline-app:${NEW}`));
  assert.match(server.docker(), new RegExp(`docker pull -q fz96tw/nasihaonline-worker:${NEW}`));
  assert.doesNotMatch(server.docker(), /:latest/);

  assert.equal(server.run({ forced: "check" }).stdout, `live=${NEW} attempted=${NEW}\n`);
});

test("[AC:84b40da8:ac_2] app and worker run at the pinned commit from .env, never :latest", () => {
  const compose = readFileSync(COMPOSE, "utf8");
  for (const service of ["app", "worker"]) {
    assert.match(compose, new RegExp(`image: fz96tw/nasihaonline-${service}:\\$\\{NASIHA_IMAGE_TAG:\\?`));
  }
  assert.doesNotMatch(compose, /nasihaonline-(app|worker):latest/);

  // What a manual `docker compose up -d` resolves, with the tag only in .env next to the file.
  if (spawnSync("docker", ["compose", "version"]).status !== 0) return; // no Docker here: the text checks above stand
  const dir = tempDir();
  cpSync(COMPOSE, join(dir, "docker-compose.yml"));
  const env = { ...process.env };
  delete env.NASIHA_IMAGE_TAG;
  const missing = spawnSync("docker", ["compose", "-p", "pin-test", "config", "--images"], { cwd: dir, env, encoding: "utf8" });
  assert.notEqual(missing.status, 0, "without the tag, compose must refuse rather than fall back to :latest");
  writeFileSync(join(dir, ".env"), `NASIHA_IMAGE_TAG=${NEW}\n`);
  const pinned = spawnSync("docker", ["compose", "-p", "pin-test", "config", "--images"], { cwd: dir, env, encoding: "utf8" });
  assert.equal(pinned.status, 0, pinned.stderr);
  const images = pinned.stdout.split("\n").filter((line) => line.includes("nasihaonline"));
  assert.deepEqual(images.sort(), [`fz96tw/nasihaonline-app:${NEW}`, `fz96tw/nasihaonline-worker:${NEW}`]);
});

test("[AC:84b40da8:ac_9] the VPS script refuses a commit not on main, without an image, or with a bad compose file, changing nothing", () => {
  const cases: [string, (s: Server) => void, RegExp][] = [
    ["not on main", (s) => writeFileSync(join(s.state, "compare"), "diverged"), /is not on main/],
    ["ahead of main", (s) => writeFileSync(join(s.state, "compare"), "ahead"), /is not on main/],
    ["GitHub unreachable", (s) => writeFileSync(join(s.state, "github-down"), ""), /couldn't ask GitHub/],
    ["no image", (s) => writeFileSync(join(s.state, "missing"), `${NEW}\n`), /no published image/],
    ["invalid compose", (s) => writeFileSync(join(s.state, "compose-invalid"), ""), /doesn't validate/],
  ];
  for (const [name, setup, message] of cases) {
    const server = fakeServer(OLD);
    setup(server);
    const before = snapshot(server);
    const result = server.run({ forced: `deploy ${NEW}` });
    assert.equal(result.status, 1, name);
    assert.match(result.stderr, message, name);
    assert.match(result.stderr, /nothing was changed/, name);
    assert.deepEqual(snapshot(server), before, name);
    assert.doesNotMatch(server.docker(), CHANGING, name);
    assert.ok(!existsSync(join(server.dir, ".deploy/attempted")), `${name}: not recorded as attempted`);
  }
});

test("[AC:84b40da8:ac_11] a version that doesn't become healthy is replaced by the previous one and the deploy fails", () => {
  const server = fakeServer(OLD);
  const before = snapshot(server);
  writeFileSync(join(server.state, "unhealthy"), `${NEW}\n`);
  const result = server.run({ forced: `deploy ${NEW}` });
  assert.equal(result.status, 1);
  assert.doesNotMatch(result.stdout, /deployed=/);
  assert.match(result.stderr, /failed and was rolled back\. Database migrations it ran are not undone/);
  assert.match(result.stderr, new RegExp(`The previous version \\(${OLD}\\) is serving again`));

  assert.equal(server.read(".env"), before.env);
  assert.equal(server.read("docker-compose.yml"), before.compose);
  assert.equal(readFileSync(join(server.state, "running"), "utf8").trim(), OLD);
  assert.equal(server.docker().split("\n").filter((line) => / up -d app worker/.test(line)).length, 2);
  // Still recorded: the failed commit may have migrated the database.
  assert.equal(server.run({ forced: "check" }).stdout, `live=${OLD} attempted=${NEW}\n`);
});

test("[AC:84b40da8:ac_11] the cutover from :latest rolls back to the old compose file and .env", () => {
  const server = fakeServer("latest");
  const before = snapshot(server);
  writeFileSync(join(server.state, "unhealthy"), `${NEW}\n`);
  const result = server.run({ forced: `deploy ${NEW}` });
  assert.equal(result.status, 1);
  assert.equal(server.read(".env"), before.env);
  assert.equal(server.read("docker-compose.yml"), before.compose);
  assert.equal(readFileSync(join(server.state, "running"), "utf8").trim(), "latest");
});

test("[AC:84b40da8:ac_13] a second deploy on the server is refused while one is running", async () => {
  const server = fakeServer(OLD);
  mkdirSync(join(server.dir, ".deploy"));
  const holder = spawn("flock", [join(server.dir, ".deploy/lock"), "sleep", "30"], { stdio: "ignore" });
  try {
    await new Promise((resolve) => setTimeout(resolve, 300));
    const before = snapshot(server);
    const result = server.run({ forced: `deploy ${NEW}` });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /another deploy is running/);
    assert.deepEqual(snapshot(server), before);
    assert.equal(server.docker(), "");
  } finally {
    holder.kill();
  }
});

test("[AC:84b40da8:ac_14] the manual fallback deploys through the same VPS script, from local files", () => {
  const server = fakeServer(OLD);
  const files = tempDir();
  cpSync(COMPOSE, join(files, "docker-compose.yml"));
  for (const script of ["backup.sh", "restore.sh"]) cpSync(join(REPO, "scripts", script), join(files, script));
  writeFileSync(join(server.state, "github-down"), ""); // GitHub is unavailable
  const result = server.run({ args: ["deploy", NEW, "--from-dir", files] });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(server.read(".deploy/attempted").trim(), NEW);
  assert.match(readFileSync(join(REPO, "scripts/deploy-vps.sh"), "utf8"), /nasiha-deploy deploy \$GIT_SHA --from-dir/);
});

// ---------------------------------------------------------------------------------------------------
// The workflows
// ---------------------------------------------------------------------------------------------------

type Step = { name?: string; uses?: string; run?: string; if?: string; env?: Record<string, string>; with?: Record<string, unknown>; id?: string; "continue-on-error"?: unknown };
type Job = { if?: string; needs?: string; steps: Step[]; env?: Record<string, string>; "continue-on-error"?: unknown };
type Workflow = {
  name: string;
  "run-name"?: string;
  on: Record<string, { inputs?: Record<string, { type?: string; required?: boolean; options?: string[]; default?: string }>; branches?: string[] }>;
  concurrency: { group: string; "cancel-in-progress": boolean };
  env: Record<string, string>;
  jobs: Record<string, Job>;
};

// The files' code, without their comments (which explain, e.g., why continue-on-error is never used).
const withoutComments = (text: string) =>
  text
    .split("\n")
    .filter((line) => !/^\s*#/.test(line))
    .join("\n");
const buildYaml = readFileSync(BUILD_YML, "utf8");
const deployYaml = readFileSync(DEPLOY_YML, "utf8");
const buildText = withoutComments(buildYaml);
const deployText = withoutComments(deployYaml);
const build = yaml.load(buildYaml) as Workflow;
const deploy = yaml.load(deployYaml) as Workflow;

function step(job: Job, name: string): Step {
  const found = job.steps.find((s) => s.name === name);
  assert.ok(found, `step "${name}"`);
  return found;
}

const FAKE_SSH = `#!/usr/bin/env bash
echo "ssh \${@: -1}" >> "$FAKE_LOG"
[ -n "\${FAKE_SSH_OUT:-}" ] && echo "$FAKE_SSH_OUT"
exit "\${FAKE_SSH_EXIT:-0}"
`;
const FAKE_PUBLIC_CURL = `#!/usr/bin/env bash
echo "curl $*" >> "$FAKE_LOG"
if [ -n "\${FAKE_COMMIT:-}" ]; then body="{\\"ok\\":true,\\"db\\":\\"ok\\",\\"redis\\":\\"ok\\",\\"commit\\":\\"$FAKE_COMMIT\\"}"; else body='{"ok":true,"commit":null}'; fi
printf '%s\\n%s' "$body" "\${FAKE_CODE:-200}"
`;

/** Runs one workflow step's script as GitHub does, with fake tools. */
function runStep(s: Step, env: Record<string, string | undefined>, fakes: { git?: number; docker?: number } = {}) {
  assert.ok(s.run, `step "${s.name}" has a script`);
  const root = tempDir();
  const bin = join(root, "bin");
  mkdirSync(bin);
  writeExecutable(join(bin, "ssh"), FAKE_SSH);
  writeExecutable(join(bin, "curl"), FAKE_PUBLIC_CURL);
  writeExecutable(join(bin, "sleep"), "#!/bin/sh\nexit 0\n");
  writeExecutable(join(bin, "git"), `#!/bin/sh\necho "git $*" >> "$FAKE_LOG"\nexit ${fakes.git ?? 0}\n`);
  writeExecutable(join(bin, "docker"), `#!/bin/sh\necho "docker $*" >> "$FAKE_LOG"\nexit ${fakes.docker ?? 0}\n`);
  const script = join(root, "step.sh");
  writeFileSync(script, s.run);
  const files = { log: join(root, "log"), env: join(root, "github_env"), output: join(root, "github_output") };
  for (const f of Object.values(files)) writeFileSync(f, "");
  const result = spawnSync("bash", ["--noprofile", "--norc", "-eo", "pipefail", script], {
    env: {
      PATH: `${bin}:${process.env.PATH}`,
      HOME: root,
      FAKE_LOG: files.log,
      GITHUB_ENV: files.env,
      GITHUB_OUTPUT: files.output,
      ...deploy.env,
      ...env,
    } as unknown as NodeJS.ProcessEnv,
    encoding: "utf8",
  });
  return {
    status: result.status,
    stdout: result.stdout,
    log: readFileSync(files.log, "utf8"),
    githubEnv: readFileSync(files.env, "utf8"),
    output: readFileSync(files.output, "utf8"),
  };
}

test("[AC:84b40da8:ac_1] main pushes build one image per commit, tagged with the full commit, with no tests and no cancelling", () => {
  assert.deepEqual(Object.keys(build.on), ["push"]);
  assert.deepEqual(build.on.push.branches, ["main"]);
  assert.match(build.jobs.image.if ?? "", /github\.event_name == 'push' && github\.ref == 'refs\/heads\/main'/);
  assert.equal(build.concurrency["cancel-in-progress"], false);
  assert.match(build.concurrency.group, /\$\{\{ github\.sha \}\}/, "one group per commit, so a newer push never waits on or cancels it");

  const push = build.jobs.image.steps.find((s) => s.uses?.startsWith("docker/build-push-action"));
  assert.ok(push?.with);
  assert.equal(push.with.push, true);
  assert.equal(push.with.context, "web");
  assert.deepEqual(String(push.with.tags).trim().split("\n").map((t) => t.trim()), [
    "${{ env.IMAGE_APP }}:${{ github.sha }}",
    "${{ env.IMAGE_WORKER }}:${{ github.sha }}",
  ]);
  assert.match(String(push.with["build-args"]), /^GIT_COMMIT=\$\{\{ github\.sha \}\}$/m);
  assert.doesNotMatch(buildText, /npm (run )?test|verify-tests|node --test|test:db/);
  assert.doesNotMatch(buildText, /:latest/);
});

test("[AC:84b40da8:ac_1] pull requests never run the build or see the Docker Hub token", () => {
  for (const text of [buildText, deployText]) assert.doesNotMatch(text, /pull_request/);
  // The token is used by the build only, never by the deploy.
  assert.match(buildText, /secrets\.DOCKERHUB_TOKEN/);
  assert.doesNotMatch(deployText, /DOCKERHUB/);
  // The image is built from the commit that was pushed and records it.
  assert.match(readFileSync(join(REPO, "web/Dockerfile"), "utf8"), /ARG GIT_COMMIT=""\nENV GIT_COMMIT=\$GIT_COMMIT/);
});

test("[AC:84b40da8:ac_4] deploy-prod.yml takes the contract's inputs, names the run with deployment_id and never builds", () => {
  const inputs = deploy.on.workflow_dispatch.inputs ?? {};
  assert.deepEqual(Object.keys(inputs).sort(), ["deployment_id", "expected_live_sha", "mode", "sha"]);
  for (const [name, input] of Object.entries(inputs)) assert.notEqual(input.required, true, `${name} must be optional`);
  assert.equal(inputs.mode.type, "choice");
  assert.deepEqual(inputs.mode.options, ["release", "rollback", "check"]);
  assert.equal(inputs.mode.default, "release");
  for (const [mode, word] of [["check", "Check"], ["rollback", "Rollback"], ["release", "Deploy"]]) {
    assert.match(deploy["run-name"] ?? "", new RegExp(`inputs\\.mode == '${mode}' && '${word}'|'${word}' \\}\\}`));
  }
  assert.match(deploy["run-name"] ?? "", /\$\{\{ inputs\.deployment_id \|\| 'by hand' \}\}$/);

  // It deploys `sha`, passed through env; never the run's own commit, never a build.
  assert.doesNotMatch(deployText, /github\.sha/);
  assert.doesNotMatch(deployText, /docker build\b|build-push-action|npm (ci|install|run build)|next build/);
  assert.equal(deploy.jobs.guard.env?.SHA, "${{ inputs.sha }}");
  assert.equal(deploy.jobs.deploy.env?.SHA, "${{ inputs.sha }}");
  assert.equal(step(deploy.jobs.deploy, "Deploy on the VPS").run?.includes('"deploy $SHA"'), true);
  // Inputs never reach a script as ${{ }}, where a crafted value would run as code.
  for (const job of Object.values(deploy.jobs)) {
    for (const s of job.steps) assert.doesNotMatch(s.run ?? "", /\$\{\{/, `step "${s.name}"`);
  }
});

test("[AC:84b40da8:ac_5] [AC:84b40da8:ac_12] mode: check reports the live commit in the contract's format and only asks the VPS", () => {
  assert.equal(deploy.jobs.check.if, "inputs.mode == 'check'");
  assert.match(deploy.jobs.guard.if ?? "", /inputs\.mode != 'check'/);
  const report = step(deploy.jobs.check, "Report the live commit");

  const ok = runStep(report, { FAKE_SSH_OUT: `live=${OLD} attempted=${NEW}` });
  assert.equal(ok.status, 0);
  assert.match(ok.stdout, new RegExp(`^::notice title=planwright-live-commit::actual=${OLD}$`, "m"));
  assert.equal(ok.log.trim(), "ssh check", "a check sends only `check`");

  for (const [name, env] of [
    ["VPS can't read it", { FAKE_SSH_OUT: "error: can't read the live commit", FAKE_SSH_EXIT: "1" }],
    ["no full commit", { FAKE_SSH_OUT: "live=latest attempted=none" }],
    ["ssh fails", { FAKE_SSH_EXIT: "255" }],
  ] as const) {
    const failed = runStep(report, env);
    assert.equal(failed.status, 1, name);
    assert.doesNotMatch(failed.stdout, /planwright-live-commit/, `${name}: no commit is reported`);
  }
});

test("[AC:84b40da8:ac_9] a malformed sha, one not on main, or one without an image fails before the VPS is contacted", () => {
  const guard = deploy.jobs.guard;
  const names = guard.steps.map((s) => s.name ?? s.uses);
  const firstSsh = guard.steps.findIndex((s) => /\bssh\b/.test(s.run ?? ""));
  for (const name of ["Refuse bad inputs", "Refuse a commit that isn't on the production branch", "Refuse a commit with no published image"]) {
    assert.ok(names.indexOf(name) < firstSsh, `"${name}" runs before the VPS is contacted`);
  }
  assert.equal(deploy.jobs.deploy.needs, "guard");

  const inputs = step(guard, "Refuse bad inputs");
  for (const env of [{ SHA: "abc123", MODE: "release" }, { SHA: UPPER, MODE: "release" }, { SHA: "", MODE: "release" },
    { SHA: NEW, MODE: "release", EXPECTED: "latest" }, { SHA: NEW, MODE: "deploy" }, { SHA: `${NEW}\n`, MODE: "release" }]) {
    assert.equal(runStep(inputs, env).status, 1, JSON.stringify(env));
  }
  assert.equal(runStep(inputs, { SHA: NEW, MODE: "release", EXPECTED: OLD }).status, 0);
  assert.equal(runStep(inputs, { SHA: NEW, MODE: "rollback" }).status, 0);

  const onMain = step(guard, "Refuse a commit that isn't on the production branch");
  const notOnMain = runStep(onMain, { SHA: NEW }, { git: 1 });
  assert.equal(notOnMain.status, 1);
  assert.match(notOnMain.log, new RegExp(`git merge-base --is-ancestor ${NEW} origin/main`));
  assert.equal(runStep(onMain, { SHA: NEW }, { git: 0 }).status, 0);

  const image = step(guard, "Refuse a commit with no published image");
  const noImage = runStep(image, { SHA: NEW }, { docker: 1 });
  assert.equal(noImage.status, 1);
  assert.match(noImage.stdout, /No image fz96tw\/nasihaonline-app:2{40} on Docker Hub/);
  const found = runStep(image, { SHA: NEW }, { docker: 0 });
  assert.equal(found.status, 0);
  assert.match(found.log, new RegExp(`imagetools inspect fz96tw/nasihaonline-worker:${NEW}`));
});

test("[AC:84b40da8:ac_10] production on neither expected_live_sha nor sha stops the release with the exact mismatch message", () => {
  const mismatch = step(deploy.jobs.guard, "Stop if production isn't where Planwright believes");
  const stopped = runStep(mismatch, { SHA: NEW, EXPECTED: OLD, LIVE: OTHER });
  assert.equal(stopped.status, 1);
  assert.equal(stopped.stdout.trim(), `::error title=planwright-live-mismatch::expected=${OLD} actual=${OTHER}`);
  assert.equal(runStep(mismatch, { SHA: NEW, EXPECTED: OLD, LIVE: OLD }).status, 0);
  assert.equal(runStep(mismatch, { SHA: NEW, EXPECTED: OLD, LIVE: NEW }).status, 0, "a retry after a failed rollout");
  assert.equal(runStep(mismatch, { SHA: NEW, EXPECTED: "", LIVE: OTHER }).status, 0, "no expected_live_sha: runs by hand");

  // It runs in the guard, after the live commit is read and before the deploy job can start.
  const names = deploy.jobs.guard.steps.map((s) => s.name);
  assert.ok(names.indexOf("Read what is live, and what was last attempted") < names.indexOf(mismatch.name));
  const read = runStep(step(deploy.jobs.guard, "Read what is live, and what was last attempted"), { FAKE_SSH_OUT: `live=${OTHER} attempted=none` });
  assert.equal(read.status, 0);
  assert.match(read.githubEnv, new RegExp(`^LIVE=${OTHER}$`, "m"));
  assert.equal(runStep(step(deploy.jobs.guard, "Read what is live, and what was last attempted"), { FAKE_SSH_OUT: "live= attempted=none" }).status, 1);

  // A release never goes backwards past what is live or was last attempted.
  const backwards = step(deploy.jobs.guard, "Refuse to release an older commit");
  assert.equal(backwards.if, "inputs.mode == 'release'");
  assert.equal(runStep(backwards, { SHA: NEW, LIVE: OLD, ATTEMPTED: "none" }, { git: 1 }).status, 1);
  assert.equal(runStep(backwards, { SHA: NEW, LIVE: OLD, ATTEMPTED: "none" }, { git: 0 }).status, 0);
});

test("[AC:84b40da8:ac_6] the run succeeds only once nasihaforyou.org is healthy and reports the deployed commit", () => {
  const job = deploy.jobs.deploy;
  const names = job.steps.map((s) => s.name);
  const confirm = step(job, "Confirm nasihaforyou.org serves this commit");
  assert.ok(names.indexOf("Deploy on the VPS") < names.indexOf(confirm.name));
  assert.match(confirm.run ?? "", /\$PROD_URL\/api\/health/);
  assert.equal(deploy.env.PROD_URL, "https://nasihaforyou.org");

  assert.equal(runStep(confirm, { SHA: NEW, FAKE_COMMIT: NEW }).status, 0);
  assert.equal(runStep(confirm, { SHA: NEW, FAKE_COMMIT: OLD }).status, 1, "the old version still serving");
  assert.equal(runStep(confirm, { SHA: NEW, FAKE_COMMIT: NEW, FAKE_CODE: "503" }).status, 1, "unhealthy");
  assert.equal(runStep(confirm, { SHA: NEW, FAKE_COMMIT: "" }).status, 1, "no commit reported");

  // Nothing can turn a failure into a success.
  assert.doesNotMatch(deployText, /continue-on-error/);
  const warm = step(job, "Warm the homepage");
  assert.equal(names.indexOf(warm.name), names.length - 1, "warming comes after the checks and can only warn");
});

test("[AC:84b40da8:ac_11] if the public site doesn't serve the new commit, the workflow deploys the previous one and fails", () => {
  const restore = step(deploy.jobs.deploy, "Put the previous version back");
  assert.match(restore.if ?? "", /failure\(\) && steps\.public\.outcome == 'failure'/);
  assert.equal(step(deploy.jobs.deploy, "Confirm nasihaforyou.org serves this commit").id, "public");
  assert.equal(deploy.jobs.deploy.env?.PREVIOUS, "${{ needs.guard.outputs.live }}");

  const rolledBack = runStep(restore, { SHA: NEW, PREVIOUS: OLD });
  assert.equal(rolledBack.status, 1, "the run still fails after a rollback");
  assert.equal(rolledBack.log.trim(), `ssh deploy ${OLD}`);
  assert.match(rolledBack.stdout, /Rolled back to 1{40}\. This run still fails/);

  const rollbackFailed = runStep(restore, { SHA: NEW, PREVIOUS: OLD, FAKE_SSH_EXIT: "1" });
  assert.equal(rollbackFailed.status, 1);
  assert.match(rollbackFailed.stdout, /Rolling back to 1{40} failed too/);
});

test("[AC:84b40da8:ac_13] deploys share one group that never cancels, and checks run outside it", () => {
  assert.equal(deploy.concurrency["cancel-in-progress"], false);
  assert.equal(deploy.concurrency.group, "${{ inputs.mode == 'check' && format('check-prod-{0}', github.run_id) || 'deploy-prod' }}");
  assert.match(readFileSync(GATE, "utf8"), /flock -n 9 \|\| fail "another deploy is running/);
});

test("[AC:84b40da8:ac_7] the workflow warms the homepage after the deploy, as deploy-vps.sh did", () => {
  const warm = step(deploy.jobs.deploy, "Warm the homepage");
  assert.match(warm.run ?? "", /community-desc-/);
  const warmed = runStep(warm, {});
  assert.equal(warmed.status, 0);
  assert.match(warmed.stdout, /::warning::The homepage still has no communities/);
});

test("[AC:84b40da8:ac_14] scripts/README.md covers the flow, one-time setup, rollback and its limits, and deploying by hand", () => {
  const readme = readFileSync(README, "utf8");
  for (const heading of [
    "## How a release works",
    "## One-time setup (the owner, by hand)",
    "## Rolling back",
    "**What a rollback does not undo:**",
    "## Deploying by hand (GitHub or Planwright unavailable)",
  ]) {
    assert.ok(readme.includes(heading), heading);
  }
  for (const fact of [/Database migrations and seeding/, /VPS_DEPLOY_SSH_KEY/, /VPS_SSH_KNOWN_HOSTS/, /DOCKERHUB_TOKEN/,
    /NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY/, /Deploy on Release/, /mode: rollback/, /\.\/scripts\/deploy-vps\.sh/, /NASIHA_IMAGE_TAG/]) {
    assert.match(readme, fact);
  }
});
