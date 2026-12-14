// Checks the Planwright verification setup: .planwright/verify.yml, the
// web/scripts/verify-tests.sh wrapper it calls, the DB tests' scratch-database
// guard, and that every project invariant has a guard test.
//
// Runs the wrapper for real on two fixture files (one unit, one DB-suite),
// writing to a temporary VERIFY_RESULTS_DIR so this run's own reports in
// web/test-results/ aren't overwritten.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { after, describe, test } from "node:test";
import { fileURLToPath } from "node:url";

const WEB_DIR = join(dirname(fileURLToPath(import.meta.url)), "..");
const REPO_DIR = join(WEB_DIR, "..");
const FIXTURES = ["web/lib/test-support/verify-fixtures/sample.test.ts", "web/lib/test-support/verify-fixtures/sample.db.test.ts"];

/** The project's invariants on Planwright. Keep in sync when one is added or retired. */
const INVARIANTS = [
  "accounts-only-via-approval",
  "analytics-no-personal-data",
  "any-sideways-scrolling-row-inside",
  "api-zod-validation",
  "applications-never-deleted",
  "board-sender-anonymous",
  "conduct-records-private",
  "content-visibility-everywhere",
  "csrf-on-mutations",
  "db-tests-scratch-only",
  "directory-opt-out-respected",
  "drafts-no-side-effects",
  "email-opt-outs-respected",
  "engagement-state-own-row",
  "files-signed-urls",
  "forum-community-gate",
  "guest-emails-private",
  "hours-balance-is-sum",
  "hours-no-self-confirm",
  "hours-survive-content-deletion",
  "ledger-append-only",
  "ledger-no-transfer-adjust-audited",
  "mcp-auth-fail-closed",
  "mcp-contributions-pending",
  "mcp-forbidden-actions",
  "mcp-live-role-permissions",
  "mcp-log-no-content",
  "mcp-no-existence-leak",
  "mcp-no-sensitive-fields",
  "mcp-two-step-writes",
  "mcp-web-parity",
  "meeting-links-private",
  "need-help-visible-to-all",
  "no-prompts-about-own-content",
  "same-site-redirects",
  "secrets-server-only",
  "sent-surveys-immutable",
  "server-side-auth",
  "spotlight-manual-never-paced",
  "uploaded-documents-download-only",
  "user-content-images-same-origin",
  "web-no-existence-leak",
  "your-nasiha-never-breaks-feed",
];

function testFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (name === "node_modules" || name.startsWith(".")) return [];
    if (statSync(path).isDirectory()) return testFiles(path);
    return name.endsWith(".test.ts") ? [path] : [];
  });
}

/** A child environment without the outer test runner's settings, which would turn the child into a subtest. */
function childEnv(extra: Record<string, string | undefined> = {}): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env, ...extra };
  delete env.NODE_TEST_CONTEXT;
  if (!("REFLECTION_TEST_DATABASE_URL" in extra) || extra.REFLECTION_TEST_DATABASE_URL === undefined) delete env.REFLECTION_TEST_DATABASE_URL;
  return env;
}

const tempDirs: string[] = [];
after(() => tempDirs.forEach((dir) => rmSync(dir, { recursive: true, force: true })));

/** Runs the wrapper from the repo root, as verify.yml does; returns its exit code and both reports. */
function runWrapper(args: string[]) {
  const out = mkdtempSync(join(tmpdir(), "verify-tests-"));
  tempDirs.push(out);
  const run = spawnSync("web/scripts/verify-tests.sh", args, {
    cwd: REPO_DIR,
    encoding: "utf8",
    env: childEnv({ VERIFY_RESULTS_DIR: relative(WEB_DIR, out) }),
  });
  const read = (name: string) => (existsSync(join(out, name)) ? readFileSync(join(out, name), "utf8") : null);
  return { status: run.status, output: run.stdout + run.stderr, unit: read("unit.xml"), db: read("db.xml") };
}

const testcases = (xml: string | null) => Array.from((xml ?? "").matchAll(/<testcase name="([^"]*)"/g)).map((match) => match[1]);
const ran = (xml: string | null) =>
  Array.from((xml ?? "").matchAll(/<testcase name="([^"]*)"[^>]*?(\/>|>([\s\S]*?)<\/testcase>)/g))
    .filter((match) => !/<skipped/.test(match[3] ?? ""))
    .map((match) => match[1]);

describe("Planwright verification setup", () => {
  const verifyYml = readFileSync(join(REPO_DIR, ".planwright/verify.yml"), "utf8");
  const wrapper = readFileSync(join(WEB_DIR, "scripts/verify-tests.sh"), "utf8");

  test("[AC:ccae3bd7:ac_1] verify.yml's commands all go through the wrapper, and its report paths are where the wrapper writes", () => {
    const command = (name: string) => verifyYml.match(new RegExp(`^${name}: (.+)$`, "m"))?.[1];
    assert.equal(command("run"), "web/scripts/verify-tests.sh --grep '{grep}'");
    assert.equal(command("files"), "web/scripts/verify-tests.sh {files}");
    assert.equal(command("full"), "web/scripts/verify-tests.sh");
    const reports = Array.from(verifyYml.matchAll(/\{ path: ([^,]+), format: junit \}/g)).map((match) => match[1]);
    assert.deepEqual(reports, ["web/test-results/unit.xml", "web/test-results/db.xml"]);
    assert.match(wrapper, /out=\$\{VERIFY_RESULTS_DIR:-test-results\}/);
    assert.match(wrapper, /--test-reporter-destination="\$out\/unit\.xml"/);
    assert.match(wrapper, /--test-reporter-destination="\$out\/db\.xml"/);
  });

  test("[AC:ccae3bd7:ac_1] run from the repo root with repo-root file paths, the wrapper runs both suites and writes both JUnit reports", () => {
    const { status, output, unit, db } = runWrapper(FIXTURES);
    assert.equal(status, 0, output);
    assert.deepEqual(testcases(unit).sort(), ["verify fixture unit [FX:keep]", "verify fixture unit unmarked"]);
    assert.deepEqual(testcases(db).sort(), ["verify fixture db [FX:keep]", "verify fixture db unmarked"]);
  });

  test("[AC:ccae3bd7:ac_2] --grep with a marker runs only the matching tests, in both the unit and DB suites", () => {
    const { status, output, unit, db } = runWrapper(["--grep", "\\[FX:keep\\]", ...FIXTURES]);
    assert.equal(status, 0, output);
    assert.deepEqual(ran(unit), ["verify fixture unit [FX:keep]"]);
    assert.deepEqual(ran(db), ["verify fixture db [FX:keep]"]);
  });

  test("[INV:db-tests-scratch-only] [AC:ccae3bd7:ac_3] every DB-backed test file refuses a database whose name lacks 'scratch' or 'test'", () => {
    const dbTests = testFiles(join(WEB_DIR, "lib")).filter((path) => path.endsWith(".db.test.ts") && !path.includes("verify-fixtures"));
    assert.ok(dbTests.length >= 30, `expected the DB suites, found ${dbTests.length}`);
    for (const path of dbTests) {
      const text = readFileSync(path, "utf8");
      const file = relative(WEB_DIR, path);
      assert.match(text, /const url = process\.env\.REFLECTION_TEST_DATABASE_URL;/, `${file} doesn't read REFLECTION_TEST_DATABASE_URL`);
      assert.match(text, /!url\s*\?\s*"set REFLECTION_TEST_DATABASE_URL/, `${file} doesn't skip when the variable is unset`);
      assert.match(text, /!\/scratch\|test\/i\.test\(dbName\)/, `${file} doesn't check the database name`);
      assert.match(text, /\{ skip \}/, `${file} doesn't apply the skip`);
    }
  });

  test("[INV:db-tests-scratch-only] [AC:ccae3bd7:ac_3] a DB test file skips its whole suite when the variable is unset or names a real database", () => {
    for (const url of [undefined, "postgresql://user:pass@127.0.0.1:1/nasiha"]) {
      const run = spawnSync(
        "npx",
        ["--no-install", "tsx", "--test", "--test-reporter=spec", "lib/ledger-rules.db.test.ts"],
        {
          cwd: WEB_DIR,
          encoding: "utf8",
          env: childEnv({ NODE_OPTIONS: "--require ./lib/test-support/stub-server-only.cjs", REFLECTION_TEST_DATABASE_URL: url }),
        },
      );
      const output = run.stdout + run.stderr;
      assert.equal(run.status, 0, output);
      // The whole suite is skipped before any test (or database connection) runs.
      assert.match(output, /﹣ Knowledge Hours ledger rules \(DB-backed\)/, output);
      assert.match(output, /ℹ pass 0/, output);
      assert.match(output, /ℹ fail 0/, output);
      assert.match(output, url ? /refusing to run against "nasiha"/ : /set REFLECTION_TEST_DATABASE_URL to a scratch database/);
    }
  });

  test("[AC:ccae3bd7:ac_4] every project invariant has at least one [INV:<id>] guard test", () => {
    const titles = testFiles(join(WEB_DIR, "lib")).map((path) => readFileSync(path, "utf8")).join("\n");
    const missing = INVARIANTS.filter((id) => !titles.includes(`[INV:${id}]`));
    assert.deepEqual(missing, []);
    const tagged = new Set(Array.from(titles.matchAll(/\[INV:([a-z0-9-]+)\]/g)).map((match) => match[1]));
    assert.deepEqual(Array.from(tagged).filter((id) => !INVARIANTS.includes(id)), [], "tests name an invariant that isn't on the list");
  });
});
