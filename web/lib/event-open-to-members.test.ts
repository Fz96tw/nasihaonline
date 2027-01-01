// "Open to all members" (PRD §4.6): the confirm dialog's warnings, and the
// PRD text for the one-way switch.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { openToMembersWarnings } from "./open-to-members-warnings.ts";

const prd = readFileSync(new URL("../../PRD.md", import.meta.url), "utf8");
const section = (heading: string, next: RegExp) => {
  const start = prd.indexOf(heading);
  assert.ok(start >= 0, `missing ${heading}`);
  const rest = prd.slice(start + heading.length);
  const end = rest.search(next);
  return end >= 0 ? rest.slice(0, end) : rest;
};

describe("Open to all members", () => {
  it("[AC:b83277a4:ac_6] warns before switching about an existing recording, chat transcript or discussion, and nothing otherwise", () => {
    assert.deepEqual(openToMembersWarnings({ hasRecordings: false, hasChatTranscript: false, hasDiscussion: false }), []);
    const all = openToMembersWarnings({ hasRecordings: true, hasChatTranscript: true, hasDiscussion: true });
    assert.equal(all.length, 3);
    assert.match(all[0], /recording/);
    assert.match(all[1], /chat transcript/);
    assert.match(all[2], /discussion/);
    assert.deepEqual(
      openToMembersWarnings({ hasRecordings: false, hasChatTranscript: false, hasDiscussion: true }).length,
      1,
    );

    // The button shows these in its confirm dialog before calling the API.
    const button = readFileSync(new URL("../components/calendar/open-to-members-button.tsx", import.meta.url), "utf8");
    assert.match(button, /openToMembersWarnings\(\{ hasRecordings, hasChatTranscript, hasDiscussion \}\)/);
    assert.match(button, /warnings\.map/);
    assert.match(button, /AlertDialog/);
  });

  it("[AC:b83277a4:ac_10] PRD §4.6, §11 and §12 describe the one-way switch to members-only", () => {
    const events = section("### 4.6 Events & Calendar", /\n### /);
    assert.match(events, /\*\*Opening a restricted event to all members \(new\):\*\*/);
    assert.match(events, /never becomes public/);
    assert.doesNotMatch(events, /The event stays invisible to everyone else exactly as before/);
    assert.doesNotMatch(events, /Converting an existing restricted event to public is a separate, later change/);

    const risks = section("## 11. Open Questions / Risks", /\n## /);
    assert.match(risks, /Opening a restricted event to others:.*Resolved \(2027-01-01\)/);

    const acceptance = section("## 12. Acceptance Criteria Summary", /\n## /);
    assert.match(acceptance, /open it to all members \(members-only, never public, one-way\)/);
  });
});
