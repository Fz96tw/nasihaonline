/**
 * Auto-lower for Nasiha Conference raise hand (components/calendar/raise-hand.tsx
 * useAutoLowerHand). People raise a hand, get their turn, and forget to put it
 * down, so the host ends up reminding them. This decides when a participant's
 * own raised hand should come down on its own: once they've actually spoken
 * (AUTO_LOWER_MIN_SPEECH_MS in total since raising, so a cough or a noisy room
 * doesn't count) and then either muted or stayed quiet for
 * AUTO_LOWER_SILENCE_MS. It never lowers while they're still talking, and a
 * hand that's waiting its turn without speaking stays up indefinitely.
 *
 * Pure and clock-free (the caller passes `now`) so it can be unit tested
 * without LiveKit. Create one tracker per raise; a re-raise gets a fresh one.
 */
export const AUTO_LOWER_MIN_SPEECH_MS = 3_000;
export const AUTO_LOWER_SILENCE_MS = 5_500;

export type AutoLowerTracker = {
  /** Feed every change of the participant's speaking state. Repeated values are ignored. */
  setSpeaking(speaking: boolean, now: number): void;
  /** Total speech since this tracker started, including a stretch still in progress. */
  spokenMs(now: number): number;
  /** True once the hand should come down. `muted` = the participant's mic is off right now. */
  shouldLower(now: number, muted: boolean): boolean;
};

export function createAutoLowerTracker(): AutoLowerTracker {
  let spokenMs = 0;
  let speakingSince: number | null = null;
  let lastSpokeAt: number | null = null;

  function setSpeaking(speaking: boolean, now: number) {
    if (speaking) {
      if (speakingSince === null) speakingSince = now;
      return;
    }
    if (speakingSince === null) return;
    spokenMs += Math.max(0, now - speakingSince);
    speakingSince = null;
    lastSpokeAt = now;
  }

  function total(now: number) {
    return spokenMs + (speakingSince === null ? 0 : Math.max(0, now - speakingSince));
  }

  return {
    setSpeaking,
    spokenMs: total,
    shouldLower(now, muted) {
      // A muted mic can't be speaking, whatever the last (possibly stale) speaking event said.
      if (muted) setSpeaking(false, now);
      if (speakingSince !== null) return false;
      if (spokenMs < AUTO_LOWER_MIN_SPEECH_MS) return false;
      if (muted) return true;
      return lastSpokeAt !== null && now - lastSpokeAt >= AUTO_LOWER_SILENCE_MS;
    },
  };
}
