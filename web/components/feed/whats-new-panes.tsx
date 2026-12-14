"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { FollowingFeed } from "@/components/feed/following-feed";
import { PaneSlider, type Pane } from "@/components/shared/pane-slider";
import { SpotlightPane } from "@/components/spotlight/spotlight-rails";
import { showSpotlightDot, whatsNewPaneIds, type SpotlightNewCounts, type WhatsNewPaneId } from "@/lib/spotlight";
import { cn } from "@/lib/utils";

const PANE_LABELS: Record<WhatsNewPaneId, string> = { all: "All", following: "Following", spotlight: "Spotlight" };

/** Slightly tighter pills on phones, so All | Following | Spotlight fit beside the title. */
const tabClassName = (selected: boolean) =>
  cn(
    "rounded-full px-2.5 py-1 text-[13px] font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring sm:px-3 sm:text-sm",
    selected ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:text-foreground",
  );

/**
 * The Spotlight pill's label: an orange dot when something in the Spotlight
 * is new since the member last opened it (1.15), named for screen readers
 * too, never by colour alone.
 */
function SpotlightLabel({ hasNew }: { hasNew: boolean }) {
  return (
    <span className="inline-flex items-center gap-1.5">
      {PANE_LABELS.spotlight}
      {hasNew && (
        <>
          <span data-spotlight-dot aria-hidden="true" className="h-2 w-2 flex-shrink-0 rounded-full bg-orange-500" />
          <span className="sr-only">, new items</span>
        </>
      )}
    </span>
  );
}

/**
 * Whether the Spotlight has anything new (1.15). Loaded after the feed, never
 * holding it up; a failed load just means no dot. Opening the pane clears it
 * here at once (the pane records the visit for the member's other devices),
 * and a count that arrives after that is ignored.
 */
function useSpotlightDot(spotlightOpen: boolean): boolean {
  const [hasNew, setHasNew] = useState(false);
  const opened = useRef(spotlightOpen);
  if (spotlightOpen) opened.current = true;

  useEffect(() => {
    if (opened.current) return;
    let cancelled = false;
    fetch("/api/me/spotlight/new", { cache: "no-store" })
      .then((response) => (response.ok ? (response.json() as Promise<SpotlightNewCounts>) : null))
      .then((counts) => {
        if (!cancelled && !opened.current) setHasNew(showSpotlightDot(counts));
      })
      .catch(() => {
        // No dot: the pill and the feed work as before.
      });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (spotlightOpen) setHasNew(false);
  }, [spotlightOpen]);

  return hasNew && !opened.current;
}

/**
 * Keeps ?view= in the address bar in step with the pane (All has none), so a
 * reload or Back from a card's link lands on the same pane. The hash only
 * means something on the Spotlight pane, so switching away drops it.
 */
function syncViewParam(id: WhatsNewPaneId) {
  try {
    const url = new URL(window.location.href);
    if (id === "all") url.searchParams.delete("view");
    else url.searchParams.set("view", id);
    if (id !== "spotlight") url.hash = "";
    window.history.replaceState(window.history.state, "", url);
  } catch {
    // Only a convenience: the pane still switches.
  }
}

/**
 * What's New as sliding panes: the full feed (All), Following (only members
 * the viewer follows; only for members who follow someone) and Spotlight (the
 * discovery rails, §4.19 / 1.13). The slide/tabs/swipe behavior lives in the
 * shared PaneSlider. Rendered for every member outside search.
 */
export function WhatsNewPanes({
  header,
  allPaneControls,
  allPane,
  currentUserId,
  showFollowing,
  initialPane,
}: {
  /** The title — the tabs sit to its right (or wrap under it on narrow phones). */
  header: ReactNode;
  /** Controls under the title that only apply to the All pane (the "Show only my communities" checkbox) — hidden elsewhere. */
  allPaneControls?: ReactNode;
  /** The ordinary feed: type pills + list. Server-rendered by the page. */
  allPane: ReactNode;
  currentUserId: string;
  /** Whether the member follows anyone; the Following pane only exists if so. */
  showFollowing: boolean;
  /** From ?view= (see whatsNewInitialPane). */
  initialPane: WhatsNewPaneId;
}) {
  const [active, setActive] = useState<string>(initialPane);
  const spotlightHasNew = useSpotlightDot(active === "spotlight");

  const content: Record<WhatsNewPaneId, ReactNode> = {
    all: allPane,
    following: <FollowingFeed active={active === "following"} currentUserId={currentUserId} />,
    spotlight: <SpotlightPane active={active === "spotlight"} />,
  };
  const panes: Pane[] = whatsNewPaneIds(showFollowing).map((id) => ({
    id,
    label: id === "spotlight" ? <SpotlightLabel hasNew={spotlightHasNew} /> : PANE_LABELS[id],
    // The chevrons' "Show Spotlight", whatever the pill shows.
    ariaLabel: PANE_LABELS[id],
    content: content[id],
  }));

  return (
    <PaneSlider
      idPrefix="whats-new"
      tabsLabel="What's New view"
      value={active}
      onValueChange={(id) => {
        setActive(id);
        syncViewParam(id as WhatsNewPaneId);
      }}
      panes={panes}
      tabClassName={tabClassName}
      renderTabs={({ tabs, active: current }) => (
        <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
          <div className="flex min-w-0 flex-col gap-1.5">
            {header}
            {current === "all" && allPaneControls}
          </div>
          {tabs}
        </div>
      )}
    />
  );
}
