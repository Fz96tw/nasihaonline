// Keeps PRD.md in step with invited members on public events (§4.6, §12).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const prd = readFileSync(new URL("../../PRD.md", import.meta.url), "utf8");
const section = (heading: string, next: RegExp) => {
  const start = prd.indexOf(heading);
  assert.ok(start >= 0, `missing ${heading}`);
  const rest = prd.slice(start + heading.length);
  const end = rest.search(next);
  return end >= 0 ? rest.slice(0, end) : rest;
};

test("[AC:3bc51d94:ac_10] PRD §4.6 and §12 describe invited members on public and members-only events", () => {
  const events = section("### 4.6 Events & Calendar", /\n### /);
  assert.match(events, /\*\*Invited members on public and members-only events \(new\):\*\*/);
  assert.match(events, /left out of the community "new event" announcement/);
  assert.doesNotMatch(events, /public events have no member invite list/);

  const acceptance = section("## 12. Acceptance Criteria Summary", /\n## /);
  assert.match(acceptance, /invite specific members to a public or members-only event/);
});
