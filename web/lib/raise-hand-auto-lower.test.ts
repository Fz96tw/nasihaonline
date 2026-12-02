import { test } from "node:test";
import assert from "node:assert/strict";
import { AUTO_LOWER_MIN_SPEECH_MS, createAutoLowerTracker } from "./raise-hand-auto-lower.ts";

const s = 1_000;

test("[AC:00f31b41:ac_1] lowers once 3s of speech is reached, while still talking", () => {
  const t = createAutoLowerTracker();
  t.setSpeaking(true, 10 * s);
  assert.equal(t.shouldLower(10 * s + AUTO_LOWER_MIN_SPEECH_MS - 1), false);
  assert.equal(t.shouldLower(10 * s + AUTO_LOWER_MIN_SPEECH_MS), true);
});

test("[AC:00f31b41:ac_1] speech is cumulative across several short stretches", () => {
  const t = createAutoLowerTracker();
  t.setSpeaking(true, 0);
  t.setSpeaking(false, 1.5 * s);
  assert.equal(t.shouldLower(2 * s), false);
  t.setSpeaking(true, 2 * s);
  assert.equal(t.shouldLower(3.4 * s), false);
  assert.equal(t.shouldLower(3.5 * s), true);
});

test("[AC:00f31b41:ac_2] noise/echo after the participant stops can't hold the hand up", () => {
  const t = createAutoLowerTracker();
  t.setSpeaking(true, 0);
  t.setSpeaking(false, 4 * s);
  // Echo of the host replying keeps flipping speaking on and off — the hand is already due down.
  for (let i = 0; i < 10; i++) {
    t.setSpeaking(true, 5 * s + i * s);
    t.setSpeaking(false, 5.4 * s + i * s);
  }
  assert.equal(t.shouldLower(4 * s), true);
  assert.equal(t.shouldLower(20 * s), true);
});

test("[AC:00f31b41:ac_3] a raised hand with no speech never lowers", () => {
  const t = createAutoLowerTracker();
  assert.equal(t.shouldLower(10 * 60 * s), false);
});

test("[AC:00f31b41:ac_3] under 3s of speech (a cough, a short noise) never lowers", () => {
  const t = createAutoLowerTracker();
  t.setSpeaking(true, 0);
  t.setSpeaking(false, AUTO_LOWER_MIN_SPEECH_MS - 1);
  assert.equal(t.shouldLower(10 * 60 * s), false);
});

test("[AC:00f31b41:ac_4] a fresh tracker (re-raise or Undo) starts with no speech counted", () => {
  const first = createAutoLowerTracker();
  first.setSpeaking(true, 0);
  assert.equal(first.shouldLower(4 * s), true);
  const second = createAutoLowerTracker();
  assert.equal(second.spokenMs(10 * s), 0);
  assert.equal(second.shouldLower(20 * s), false);
});

test("repeated identical speaking events don't double count", () => {
  const t = createAutoLowerTracker();
  t.setSpeaking(true, 0);
  t.setSpeaking(true, 1 * s);
  t.setSpeaking(false, 2 * s);
  t.setSpeaking(false, 3 * s);
  assert.equal(t.spokenMs(3 * s), 2 * s);
});
