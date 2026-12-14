"use client";

import { getCsrfToken } from "@/lib/csrf-client";
import type { EngagementCardAction, SpotlightSeenRef } from "@/lib/spotlight";

/**
 * Fire-and-forget POST. `keepalive` lets a write finish after a click
 * navigates away, so navigation never waits on it. A failure is swallowed:
 * at worst a card shows once more, or one deck isn't counted for pacing.
 */
function post(url: string, body: unknown): void {
  void (async () => {
    try {
      const csrfToken = await getCsrfToken();
      await fetch(url, {
        method: "POST",
        keepalive: true,
        headers: { "content-type": "application/json", "x-csrf-token": csrfToken },
        body: JSON.stringify(body),
      });
    } catch {
      // Best effort.
    }
  })();
}

/** Records what the member did with a Spotlight card (§4.19). */
export function postCardAction(cardKey: string, action: EngagementCardAction): void {
  post("/api/me/engagement-cards", { cardKey, action });
}

/** Paces the deck: `shown` when it appears, `closed` (with whether anything was tapped) when it closes. */
export function postDeckEvent(event: { event: "shown" } | { event: "closed"; engaged: boolean }): void {
  post("/api/me/spotlight", event);
}

/** The Spotlight tab put these rail items on screen: they stop counting as new on every device (1.15). */
export function postSpotlightVisit(items: SpotlightSeenRef[]): void {
  post("/api/me/spotlight/visit", { items });
}

export type IntroduceResult = "sent" | "rate-limited" | "failed";

/**
 * "Send a hello" on a people card (§4.19). Unlike the writes above it
 * is awaited, so the card can say whether the message went out.
 */
export async function postIntroduction(recipientId: string): Promise<IntroduceResult> {
  try {
    const csrfToken = await getCsrfToken();
    const response = await fetch("/api/me/spotlight/introduce", {
      method: "POST",
      headers: { "content-type": "application/json", "x-csrf-token": csrfToken },
      body: JSON.stringify({ recipientId }),
    });
    if (response.ok) return "sent";
    return response.status === 429 ? "rate-limited" : "failed";
  } catch {
    return "failed";
  }
}
