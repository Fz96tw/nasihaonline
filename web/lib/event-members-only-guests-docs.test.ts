// Keeps PRD.md in step with external guests on members-only events (§4.6, §12).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

const prd = readFileSync(new URL("../../PRD.md", import.meta.url), "utf8");
const section = (heading: string, next: RegExp) => {
  const start = prd.indexOf(heading);
  assert.ok(start >= 0, `missing ${heading}`);
  const rest = prd.slice(start + heading.length);
  const end = rest.search(next);
  return end >= 0 ? rest.slice(0, end) : rest;
};

// Wrapped in describe() so the JUnit report nests it in a <testsuite> like the other suites.
describe("PRD: external guests on members-only events", () => {
  it("[AC:d43ff4d3:ac_11] PRD §4.6 and §12 describe external guests on members-only events", () => {
    const events = section("### 4.6 Events & Calendar", /\n### /);
    assert.match(events, /\*\*External guests on members-only events \(new\):\*\*/);
    assert.match(events, /link guests wait for approval on any event that isn't `open`/);
    assert.doesNotMatch(events, /Members-only events take invited members only, no external guests/);

    const acceptance = section("## 12. Acceptance Criteria Summary", /\n## /);
    assert.match(acceptance, /members-only event's host can email external guests personal join links/);
  });
});
