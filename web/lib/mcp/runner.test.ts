import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { McpToolError, notFound, runTool, type RunnerDeps } from "./runner.ts";
import type { LimitRule } from "./limits.ts";

type LogEntry = Parameters<RunnerDeps["log"]>[0];

function fakeDeps(limits: Record<string, number> = {}) {
  const counts = new Map<string, number>();
  const logs: LogEntry[] = [];
  const deps: RunnerDeps = {
    rateLimit: async (rule: LimitRule) => {
      const count = (counts.get(rule.key) ?? 0) + 1;
      counts.set(rule.key, count);
      const limit = limits[rule.key] ?? rule.limit;
      return { success: count <= limit, reset: Math.floor(Date.now() / 1000) + 30 };
    },
    log: async (entry) => {
      logs.push(entry);
    },
  };
  return { deps, logs, counts };
}

const member = { userId: "u1", clientId: "c1", permissions: ["member", "self"] as ("member" | "self")[] };
const readTool = { name: "library_search", kind: "read" as const, permission: "member" as const };
const adminTool = { name: "admin_kpi_report", kind: "admin" as const, permission: "admin" as const };

describe("MCP tool runner", () => {
  test("[AC:099d0789:ac_3] a tool the member isn't permitted to use is refused with a clear error and never runs", async () => {
    const { deps, logs } = fakeDeps();
    let ran = false;
    const result = await runTool(adminTool, member, async () => {
      ran = true;
      return { data: {}, text: "" };
    }, deps);
    assert.equal(ran, false);
    assert.equal(result.isError, true);
    assert.equal(result.content[0].text, "You don't have permission to use admin_kpi_report: it's only available to NASIHA admins.");
    assert.equal(logs[0].outcome, "denied");
  });

  test("[AC:099d0789:ac_5] exceeding the per-member rate limit returns a rate-limit error; another member is unaffected", async () => {
    const { deps } = fakeDeps({ "mcp:member:u1:min": 2 });
    const ok = async () => ({ data: { ok: true }, text: "ok" });
    assert.equal((await runTool(readTool, member, ok, deps)).isError, undefined);
    assert.equal((await runTool(readTool, member, ok, deps)).isError, undefined);
    const limited = await runTool(readTool, member, ok, deps);
    assert.equal(limited.isError, true);
    assert.match(limited.content[0].text, /^Rate limit reached for NASIHA tools\. Try again in \d+ seconds\.$/);

    // A different member (and so different Redis keys) still gets through —
    // the per-client bucket (600/min) is far from full.
    const other = { ...member, userId: "u2" };
    assert.equal((await runTool(readTool, other, ok, deps)).isError, undefined);
  });

  test("[INV:mcp-log-no-content] [AC:099d0789:ac_6] every call is logged with member, client, tool, outcome and target — never arguments or content", async () => {
    const { deps, logs } = fakeDeps();
    await runTool(readTool, member, async () => ({
      data: { title: "Secret clinical notes", body: "patient details" },
      text: "Found: Secret clinical notes",
      target: { type: "KnowledgeItem", id: "k1" },
    }), deps);
    assert.equal(logs.length, 1);
    const entry = logs[0];
    assert.deepEqual(Object.keys(entry).sort(), ["clientId", "durationMs", "outcome", "targetId", "targetType", "tool", "userId"]);
    assert.deepEqual(
      { ...entry, durationMs: 0 },
      { userId: "u1", clientId: "c1", tool: "library_search", outcome: "ok", targetType: "KnowledgeItem", targetId: "k1", durationMs: 0 },
    );
    assert.doesNotMatch(JSON.stringify(entry), /Secret|patient/);
  });

  test("tool errors map to clear messages and outcomes; unexpected errors are generic", async () => {
    const { deps, logs } = fakeDeps();
    const hidden = await runTool(readTool, member, async () => {
      throw notFound();
    }, deps);
    assert.equal(hidden.content[0].text, "Not found or not visible to you.");
    const invalid = await runTool(readTool, member, async () => {
      throw new McpToolError("Pick a date range of 90 days or less.");
    }, deps);
    assert.equal(invalid.content[0].text, "Pick a date range of 90 days or less.");
    const originalError = console.error;
    console.error = () => {};
    const crash = await runTool(readTool, member, async () => {
      throw new Error("db password leaked in message");
    }, deps);
    console.error = originalError;
    assert.equal(crash.content[0].text, "Something went wrong on NASIHA's side. Please try again later.");
    assert.deepEqual(logs.map((entry) => entry.outcome), ["denied", "invalid", "error"]);
  });

  test("admin tools also count against the per-member admin bucket", async () => {
    const { deps, counts } = fakeDeps();
    await runTool(adminTool, { ...member, permissions: ["member", "self", "steward", "admin"] }, async () => ({ data: {}, text: "" }), deps);
    assert.ok(Array.from(counts.keys()).some((key) => key.endsWith(":admin:hour")));
  });
});
