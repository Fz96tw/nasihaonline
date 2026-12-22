"use client";

import { useEffect, useRef, useState } from "react";
import { postCardAction } from "@/components/spotlight/card-actions";
import { trackWrap, type WrapSurface } from "@/lib/analytics";
import { wrapCardKey, type WrapPrompt as WrapPromptData } from "@/lib/wrap";
import { wrapHref } from "@/lib/wrap-slides";
import { WrapCardView } from "./wrap-card-view";

/**
 * The Nasiha Wrap card (PRD §4.21) on the dashboard and at the top of What's
 * New's All feed, linking to the member's full-screen wrap. Its look lives in
 * WrapCardView (shared with the admin preview). × records the member's own
 * `wrap:{id}` dismissal through /api/me/engagement-cards, so it holds on
 * every device, on both surfaces, for that wrap only. Ordinary page content:
 * no dialog, portal or fixed positioning, and no hover styles.
 */
export function WrapPrompt({ prompt, surface }: { prompt: WrapPromptData; surface: WrapSurface }) {
  const [hidden, setHidden] = useState(false);
  const tracked = useRef(false);
  const data = { surface, phase: prompt.phase };

  useEffect(() => {
    if (tracked.current) return;
    tracked.current = true;
    trackWrap("card-viewed", { surface, phase: prompt.phase });
  }, [surface, prompt.phase]);

  if (hidden) return null;

  function dismiss() {
    setHidden(true);
    postCardAction(wrapCardKey(prompt.wrapId), "opted_out");
    trackWrap("card-dismissed", data);
  }

  return (
    <div data-wrap-prompt={surface}>
      <WrapCardView
        headline={prompt.headline}
        href={wrapHref(prompt.wrapId, surface)}
        onOpen={() => trackWrap("card-opened", data)}
        onDismiss={dismiss}
      />
    </div>
  );
}
