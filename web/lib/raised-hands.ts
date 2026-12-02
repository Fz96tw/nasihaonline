/**
 * Raise-hand attribute names shared by the browser (components/calendar/raise-hand.tsx)
 * and the server (lib/livekit.ts). Kept free of LiveKit/server imports so it can be
 * unit tested directly.
 */
export const HAND_RAISED_ATTR = "handRaised";
export const HAND_RAISED_AT_ATTR = "handRaisedAt";

/** Identities of everyone whose hand is currently up — what "Lower all" has to clear. */
export function raisedHandIdentities(participants: { identity: string; attributes?: Record<string, string> }[]): string[] {
  return participants.filter((p) => p.attributes?.[HAND_RAISED_ATTR] === "1").map((p) => p.identity);
}
