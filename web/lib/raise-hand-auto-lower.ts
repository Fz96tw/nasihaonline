/**
 * Auto-lower for Nasiha Conference raise hand (components/calendar/raise-hand.tsx
 * useAutoLowerHand). People raise a hand, get their turn, and forget to put it
 * down, so the host ends up reminding them. Same rule as Google Meet: once the
 * participant has actually started speaking — AUTO_LOWER_MIN_SPEECH_MS in total
 * since raising, so a cough or a burst of noise doesn't count — they have the
 * floor and the hand comes down, even mid-sentence. A hand that's waiting its
 * turn without speaking stays up indefinitely.
 *
 * Deliberately does NOT wait for the participant to finish (the first version
 * did): on a phone, loudspeaker echo of whoever replies, or room noise boosted
 * by the mic's automatic gain, keeps registering as "speaking", so a silence
 * window after the turn may never complete (seen on iOS Safari, 2026-12-02).
 *
 * Pure and clock-free (the caller passes `now`) so it can be unit tested
 * without LiveKit. Create one tracker per raise; a re-raise gets a fresh one.
 */
export const AUTO_LOWER_MIN_SPEECH_MS = 3_000;

export type AutoLowerTracker = {
  /** Feed every change of the participant's speaking state. Repeated values are ignored. */
  setSpeaking(speaking: boolean, now: number): void;
  /** Total speech since this tracker started, including a stretch still in progress. */
  spokenMs(now: number): number;
  /** True once the hand should come down. */
  shouldLower(now: number): boolean;
};

export function createAutoLowerTracker(): AutoLowerTracker {
  let spokenMs = 0;
  let speakingSince: number | null = null;

  function total(now: number) {
    return spokenMs + (speakingSince === null ? 0 : Math.max(0, now - speakingSince));
  }

  return {
    setSpeaking(speaking, now) {
      if (speaking) {
        if (speakingSince === null) speakingSince = now;
        return;
      }
      if (speakingSince === null) return;
      spokenMs += Math.max(0, now - speakingSince);
      speakingSince = null;
    },
    spokenMs: total,
    shouldLower(now) {
      return total(now) >= AUTO_LOWER_MIN_SPEECH_MS;
    },
  };
}
