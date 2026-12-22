import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { helpSkillIdsToSave, showHelpSkillsPicker } from "./help-skills.ts";

describe("help request skills (form rules)", () => {
  it("[AC:bd979f9b:ac_1] the skills picker shows only while I'm asking for help is ticked", () => {
    assert.equal(showHelpSkillsPicker(true, 55), true);
    assert.equal(showHelpSkillsPicker(false, 55), false);
    // Nothing to pick: no empty picker.
    assert.equal(showHelpSkillsPicker(true, 0), false);
  });

  it("[AC:bd979f9b:ac_1] unticking clears the picked skills; ticked keeps them once each", () => {
    assert.deepEqual(helpSkillIdsToSave(false, ["a", "b"]), []);
    assert.deepEqual(helpSkillIdsToSave(true, ["a", "b", "a"]), ["a", "b"]);
    assert.deepEqual(helpSkillIdsToSave(true, undefined), []);
  });
});
