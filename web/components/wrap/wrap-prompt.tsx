"use client";

import { useEffect, useRef, useState } from "react";
import Image from "next/image";
import Link from "next/link";
import { X } from "lucide-react";
import { postCardAction } from "@/components/spotlight/card-actions";
import { trackWrap, type WrapSurface } from "@/lib/analytics";
import { wrapCardKey, type WrapPrompt as WrapPromptData } from "@/lib/wrap";
import { wrapHref } from "@/lib/wrap-slides";

/**
 * The Nasiha Wrap card (PRD §4.21) on the dashboard and at the top of What's
 * New's All feed, linking to the member's full-screen wrap. × records the
 * member's own `wrap:{id}` dismissal through /api/me/engagement-cards, so it
 * holds on every device, on both surfaces, for that wrap only. Ordinary page
 * content: no dialog, portal or fixed positioning, and no hover styles.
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
    <section
      data-wrap-prompt={surface}
      aria-labelledby={`wrap-prompt-${surface}`}
      className="relative flex items-center gap-4 overflow-hidden rounded-[10px] bg-gradient-to-br from-blue-900 via-indigo-800 to-violet-700 p-4 text-white shadow-sm sm:p-5"
    >
      {/* The NASIHA logo in a white circle, since it's navy on white and the card is a dark gradient. */}
      <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-white p-2 shadow-sm">
        <Image src="/images/nasihalogo-cropped.png" alt="NASIHA" width={296} height={334} className="h-full w-auto" />
      </span>
      <div className="min-w-0 flex-1">
        <h2 id={`wrap-prompt-${surface}`} className="font-semibold leading-snug">
          {prompt.headline}
        </h2>
        <p className="text-sm text-white/80">
          {prompt.phase === "pilot" ? "You're one of the first to see it. " : ""}A quick look back at your time on NASIHA.
        </p>
      </div>
      <Link
        href={wrapHref(prompt.wrapId, surface)}
        onClick={() => trackWrap("card-opened", data)}
        // The site's standard button shape and type (components/ui/button, size sm), in white on the dark card,
        // without its hover colour (the wrap components use no hover effects).
        className="inline-flex h-9 shrink-0 items-center justify-center whitespace-nowrap rounded-md bg-white px-3 text-sm font-bold uppercase tracking-wide text-indigo-900 active:bg-white/90"
      >
        See your wrap
      </Link>
      <button
        type="button"
        onClick={dismiss}
        className="absolute right-1.5 top-1.5 rounded-full p-1 text-white/70 active:bg-white/20"
        aria-label="Dismiss"
      >
        <X className="h-4 w-4" />
      </button>
    </section>
  );
}
