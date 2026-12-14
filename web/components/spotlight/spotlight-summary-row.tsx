"use client";

import { useEffect, useRef } from "react";
import Link from "next/link";
import { Sparkles, X } from "lucide-react";
import { Avatar } from "@/components/ui/avatar";
import { useSpotlightSummary } from "@/components/spotlight/spotlight-summary-context";
import { trackSpotlight } from "@/lib/analytics";
import { showSpotlightSummary, summaryChips } from "@/lib/spotlight";

// The All feed's Spotlight summary row (PRD §4.19, 1.16): one row, placed once
// after about the 5th feed item, that names the most relevant new Spotlight
// item and counts what's new per kind. Each chip opens the Spotlight pane at
// its rail; Open Spotlight opens it at the top. Renders nothing when there's
// nothing new, the summary couldn't load, the member dismissed these counts,
// or the pane was already opened on this page view.

const chipClassName =
  "inline-flex items-center rounded-full border border-primary/40 bg-background px-3 py-1 text-sm font-medium text-primary focus:outline-none focus-visible:ring-2 focus-visible:ring-ring [@media(hover:hover)]:hover:bg-primary/10";

export function SpotlightSummaryRow() {
  const context = useSpotlightSummary();
  const summary = context?.summary ?? null;
  const visible = !!context && !context.spotlightOpened && showSpotlightSummary(summary);
  const tracked = useRef(false);

  // Shown: once per page view, by nothing but the event itself (no ids or content).
  useEffect(() => {
    if (!visible || tracked.current) return;
    tracked.current = true;
    trackSpotlight("summary-shown", { cardType: "spotlight-summary" });
  }, [visible]);

  if (!visible || !context || !summary) return null;
  const chips = summaryChips(summary.counts);

  return (
    <li data-spotlight-summary aria-labelledby="spotlight-summary-title" className="flex flex-col gap-3 bg-primary/[0.03] p-4">
      <div className="flex items-center gap-3">
        {summary.avatars.length > 0 ? (
          <div className="flex flex-shrink-0 -space-x-2" aria-hidden="true">
            {summary.avatars.map((face) => (
              <Avatar key={face.name} name={face.name} src={face.avatarUrl} size="sm" className="ring-2 ring-background" />
            ))}
          </div>
        ) : (
          <Sparkles className="h-5 w-5 flex-shrink-0 text-primary" aria-hidden="true" />
        )}
        <h2 id="spotlight-summary-title" className="min-w-0 flex-1 text-base font-semibold">
          Spotlight for you
        </h2>
        <button
          type="button"
          aria-label="Dismiss Spotlight for you"
          onClick={() => {
            context.dismissSummary();
            trackSpotlight("summary-dismissed", { cardType: "spotlight-summary" });
          }}
          className="-m-1 flex-shrink-0 rounded-full p-1 text-muted-foreground focus:outline-none focus-visible:ring-2 focus-visible:ring-ring [@media(hover:hover)]:hover:bg-accent [@media(hover:hover)]:hover:text-foreground"
        >
          <X className="h-4 w-4" aria-hidden="true" />
        </button>
      </div>

      {summary.top && (
        <p data-spotlight-summary-top className="text-sm">
          <Link href={summary.top.href} className="font-medium [@media(hover:hover)]:hover:text-primary">
            {summary.top.title}
          </Link>
          {summary.top.byline && <span className="text-muted-foreground"> · {summary.top.byline}</span>}
        </p>
      )}

      {/* Wraps instead of scrolling sideways, so a swipe here still switches panes. */}
      <div className="flex flex-wrap items-center gap-2">
        {chips.map((chip) => (
          <a
            key={chip.kind}
            data-spotlight-summary-chip={chip.kind}
            href={chip.href}
            onClick={(event) => {
              event.preventDefault();
              trackSpotlight("summary-chip", { cardType: chip.kind });
              context.openSpotlight(chip.kind);
            }}
            className={chipClassName}
          >
            {chip.label}
          </a>
        ))}
        <button
          type="button"
          data-spotlight-summary-open
          onClick={() => {
            trackSpotlight("summary-opened", { cardType: "spotlight-summary" });
            context.openSpotlight();
          }}
          className="ml-auto inline-flex items-center gap-1.5 rounded-full bg-primary px-3.5 py-1.5 text-sm font-medium text-primary-foreground focus:outline-none focus-visible:ring-2 focus-visible:ring-ring [@media(hover:hover)]:hover:bg-primary/90"
        >
          <Sparkles className="h-4 w-4" aria-hidden="true" />
          Open Spotlight
        </button>
      </div>
    </li>
  );
}
