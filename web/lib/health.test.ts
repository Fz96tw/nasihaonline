import assert from "node:assert/strict";
import { test } from "node:test";
import { buildCommit, runHealthChecks } from "./health.ts";

const ok = () => Promise.resolve(1);
const SECRET = "postgresql://nasiha:hunter2@postgres:5432/nasiha";
const fail = () => Promise.reject(new Error(`connect ECONNREFUSED ${SECRET}`));
const hang = () => new Promise(() => {});

test("[AC:c64899ce:ac_1] returns 200 with ok:true when Postgres and Redis respond", async () => {
  const result = await runHealthChecks({ db: ok, redis: ok }, undefined, null);
  assert.equal(result.status, 200);
  assert.deepEqual(result.body, { ok: true, db: "ok", redis: "ok", commit: null });
});

test("[AC:c64899ce:ac_2] returns 503 naming Postgres when the database is unreachable", async () => {
  const result = await runHealthChecks({ db: fail, redis: ok }, undefined, null);
  assert.equal(result.status, 503);
  assert.deepEqual(result.body, { ok: false, db: "down", redis: "ok", commit: null });
});

test("[AC:c64899ce:ac_2] returns 503 naming Redis when Redis is unreachable", async () => {
  const result = await runHealthChecks({ db: ok, redis: fail }, undefined, null);
  assert.equal(result.status, 503);
  assert.deepEqual(result.body, { ok: false, db: "ok", redis: "down", commit: null });
});

test("[AC:c64899ce:ac_2] a probe that hangs past the timeout counts as down", async () => {
  const started = Date.now();
  const result = await runHealthChecks({ db: hang, redis: ok }, 50);
  assert.equal(result.status, 503);
  assert.equal(result.body.db, "down");
  assert.ok(Date.now() - started < 1000, "should give up at the timeout, not wait for the probe");
});

test("[AC:c64899ce:ac_2] a probe that throws synchronously counts as down", async () => {
  const result = await runHealthChecks({
    db: () => {
      throw new Error(SECRET);
    },
    redis: ok,
  });
  assert.equal(result.status, 503);
  assert.equal(result.body.db, "down");
});

test("[AC:c64899ce:ac_2] error details never appear in the response body", async () => {
  const result = await runHealthChecks({ db: fail, redis: fail });
  const json = JSON.stringify(result.body);
  assert.ok(!json.includes("hunter2"));
  assert.ok(!json.includes("ECONNREFUSED"));
  assert.deepEqual(Object.keys(result.body).sort(), ["commit", "db", "ok", "redis"]);
});

const COMMIT = "ccbd699d0123456789abcdef0123456789abcdef";

test("[AC:84b40da8:ac_3] reports the full build commit next to the database and Redis results", async () => {
  const healthy = await runHealthChecks({ db: ok, redis: ok }, undefined, buildCommit(COMMIT));
  assert.equal(healthy.status, 200);
  assert.deepEqual(healthy.body, { ok: true, db: "ok", redis: "ok", commit: COMMIT });

  // Still reported when a dependency is down, so a deploy can tell an unhealthy new version from an old one.
  const unhealthy = await runHealthChecks({ db: fail, redis: ok }, undefined, buildCommit(COMMIT));
  assert.equal(unhealthy.status, 503);
  assert.deepEqual(unhealthy.body, { ok: false, db: "down", redis: "ok", commit: COMMIT });
});

test("[AC:84b40da8:ac_3] [AC:84b40da8:ac_12] the commit is null unless it is a full 40-character SHA", () => {
  assert.equal(buildCommit(COMMIT), COMMIT);
  assert.equal(buildCommit(` ${COMMIT.toUpperCase()}\n`), COMMIT);
  for (const bad of [undefined, "", "ccbd699d", "latest", `${COMMIT}0`, "g".repeat(40), `${COMMIT.slice(0, 39)};`]) {
    assert.equal(buildCommit(bad), null, `${JSON.stringify(bad)} must not be reported as a commit`);
  }
});

test("[AC:84b40da8:ac_3] reads GIT_COMMIT from the environment by default", () => {
  const saved = process.env.GIT_COMMIT;
  try {
    process.env.GIT_COMMIT = COMMIT;
    assert.equal(buildCommit(), COMMIT);
    delete process.env.GIT_COMMIT;
    assert.equal(buildCommit(), null);
  } finally {
    if (saved === undefined) delete process.env.GIT_COMMIT;
    else process.env.GIT_COMMIT = saved;
  }
});
