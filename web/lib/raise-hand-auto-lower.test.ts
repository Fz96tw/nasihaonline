import { test } from "node:test";
import assert from "node:assert/strict";
import { AUTO_LOWER_MIN_SPEECH_MS, AUTO_LOWER_SILENCE_MS, createAutoLowerTracker } from "./raise-hand-auto-lower.ts";

const s = 1_000;

test("[AC:d0b5d3a5:ac_1] speaking 3s+ then staying silent lowers the hand after the silence window", () => {
  const t = createAutoLowerTracker();
  t.setSpeaking(true, 0);
  t.setSpeaking(false, 4 * s);
  assert.equal(t.shouldLower(4 * s + AUTO_LOWER_SILENCE_MS - 1, false), false);
  assert.equal(t.shouldLower(4 * s + AUTO_LOWER_SILENCE_MS, false), true);
});

test("[AC:d0b5d3a5:ac_1] speech is cumulative across several short stretches", () => {
  const t = createAutoLowerTracker();
  t.setSpeaking(true, 0);
  t.setSpeaking(false, 1.5 * s);
  t.setSpeaking(true, 2 * s);
  t.setSpeaking(false, 3.6 * s);
  assert.equal(t.spokenMs(3.6 * s), 3.1 * s);
  assert.equal(t.shouldLower(3.6 * s + AUTO_LOWER_SILENCE_MS, false), true);
});

test("[AC:d0b5d3a5:ac_1] silence is measured from the last time they stopped speaking", () => {
  const t = createAutoLowerTracker();
  t.setSpeaking(true, 0);
  t.setSpeaking(false, 4 * s);
  t.setSpeaking(true, 8 * s);
  t.setSpeaking(false, 9 * s);
  assert.equal(t.shouldLower(4 * s + AUTO_LOWER_SILENCE_MS, false), false);
  assert.equal(t.shouldLower(9 * s + AUTO_LOWER_SILENCE_MS, false), true);
});

test("[AC:d0b5d3a5:ac_2] muting after speaking 3s+ lowers the hand immediately", () => {
  const t = createAutoLowerTracker();
  t.setSpeaking(true, 0);
  t.setSpeaking(false, 4 * s);
  assert.equal(t.shouldLower(4.2 * s, true), true);
});

test("[AC:d0b5d3a5:ac_2] muting mid-sentence (no speaking=false event yet) still lowers once 3s were spoken", () => {
  const t = createAutoLowerTracker();
  t.setSpeaking(true, 0);
  assert.equal(t.shouldLower(5 * s, true), true);
});

test("[AC:d0b5d3a5:ac_3] a raised hand with no speech never lowers, muted or not", () => {
  const t = createAutoLowerTracker();
  assert.equal(t.shouldLower(10 * 60 * s, false), false);
  assert.equal(t.shouldLower(10 * 60 * s, true), false);
});

test("[AC:d0b5d3a5:ac_3] speech under the threshold (a cough, background noise) never lowers", () => {
  const t = createAutoLowerTracker();
  t.setSpeaking(true, 0);
  t.setSpeaking(false, AUTO_LOWER_MIN_SPEECH_MS - 1);
  assert.equal(t.shouldLower(10 * 60 * s, false), false);
  assert.equal(t.shouldLower(10 * 60 * s, true), false);
});

test("[AC:d0b5d3a5:ac_4] never lowers while the participant is still speaking", () => {
  const t = createAutoLowerTracker();
  t.setSpeaking(true, 0);
  assert.equal(t.shouldLower(60 * s, false), false);
  assert.equal(t.spokenMs(60 * s), 60 * s);
});

test("[AC:d0b5d3a5:ac_4] resuming speech inside the silence window cancels the pending lower", () => {
  const t = createAutoLowerTracker();
  t.setSpeaking(true, 0);
  t.setSpeaking(false, 4 * s);
  t.setSpeaking(true, 6 * s);
  assert.equal(t.shouldLower(4 * s + AUTO_LOWER_SILENCE_MS + s, false), false);
});

test("[AC:d0b5d3a5:ac_6] a fresh tracker (re-raise) starts with no speech counted", () => {
  const first = createAutoLowerTracker();
  first.setSpeaking(true, 0);
  first.setSpeaking(false, 4 * s);
  const second = createAutoLowerTracker();
  assert.equal(second.spokenMs(10 * s), 0);
  assert.equal(second.shouldLower(20 * s, false), false);
});

test("repeated identical speaking events don't double count", () => {
  const t = createAutoLowerTracker();
  t.setSpeaking(true, 0);
  t.setSpeaking(true, 1 * s);
  t.setSpeaking(false, 2 * s);
  t.setSpeaking(false, 3 * s);
  assert.equal(t.spokenMs(3 * s), 2 * s);
});
