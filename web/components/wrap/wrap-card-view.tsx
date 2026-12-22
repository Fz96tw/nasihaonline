"use client";

import { useId } from "react";
import Image from "next/image";
import Link from "next/link";
import { X } from "lucide-react";

// The site's standard button shape and type (components/ui/button, size sm), in white on the dark card,
// without its hover colour (the wrap components use no hover effects).
const BUTTON =
  "inline-flex h-9 shrink-0 items-center justify-center self-start whitespace-nowrap rounded-md bg-white px-3 text-sm font-bold uppercase tracking-wide text-indigo-900 active:bg-white/90 sm:self-auto";

/**
 * How the Nasiha Wrap card looks (PRD §4.21), shared by the real card
 * (WrapPrompt) and the admin form's live preview so they can't drift apart.
 * The admin's card message is the only text, large and bold. Phones stack the
 * logo and message above the button; wider screens put them in one row. The
 * right edge is kept clear for the ×. In `preview` mode nothing is a link or
 * a button.
 */
export function WrapCardView({
  headline,
  href,
  onOpen,
  onDismiss,
  preview = false,
}: {
  headline: string;
  href?: string;
  onOpen?: () => void;
  onDismiss?: () => void;
  preview?: boolean;
}) {
  const titleId = useId();
  return (
    <section
      aria-labelledby={titleId}
      className="relative flex flex-col gap-3 overflow-hidden rounded-[10px] bg-gradient-to-br from-blue-900 via-indigo-800 to-violet-700 p-4 pr-11 text-white shadow-sm sm:flex-row sm:items-center sm:gap-5 sm:p-5 sm:pr-12"
    >
      <div className="flex min-w-0 flex-1 items-center gap-3">
        {/* The NASIHA logo in a white circle, since it's navy on white and the card is a dark gradient. */}
        <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-white p-2 shadow-sm">
          <Image src="/images/nasihalogo-cropped.png" alt="NASIHA" width={296} height={334} className="h-full w-auto" />
        </span>
        <h2 id={titleId} className="min-w-0 break-words text-lg font-bold leading-snug sm:text-xl">
          {headline}
        </h2>
      </div>
      {preview || !href ? (
        <span className={`${BUTTON} ml-[3.25rem] sm:ml-0`}>See your wrap</span>
      ) : (
        <Link href={href} onClick={onOpen} className={`${BUTTON} ml-[3.25rem] sm:ml-0`}>
          See your wrap
        </Link>
      )}
      {preview || !onDismiss ? (
        <span className="absolute right-2 top-2 p-1 text-white/70" aria-hidden="true">
          <X className="h-4 w-4" />
        </span>
      ) : (
        <button
          type="button"
          onClick={onDismiss}
          className="absolute right-2 top-2 rounded-full p-1 text-white/70 active:bg-white/20"
          aria-label="Dismiss"
        >
          <X className="h-4 w-4" />
        </button>
      )}
    </section>
  );
}
