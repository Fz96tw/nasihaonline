"use client";

import { getCsrfToken } from "@/lib/csrf-client";
import type { EngagementCardAction } from "@/lib/engagement-cards";

/**
 * Records what the member did with a Your Nasiha card (§4.19). Fire and
 * forget: `keepalive` lets an "acted" write finish after the click navigates
 * away, so navigation never waits on it, and a failure only means the card
 * may pop up once more.
 */
export function postCardAction(cardKey: string, action: EngagementCardAction): void {
  void (async () => {
    try {
      const csrfToken = await getCsrfToken();
      await fetch("/api/me/engagement-cards", {
        method: "POST",
        keepalive: true,
        headers: { "content-type": "application/json", "x-csrf-token": csrfToken },
        body: JSON.stringify({ cardKey, action }),
      });
    } catch {
      // Best effort.
    }
  })();
}
