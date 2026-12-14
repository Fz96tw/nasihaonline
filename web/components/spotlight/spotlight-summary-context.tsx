"use client";

import { createContext, useContext } from "react";
import type { SpotlightRailKind, SpotlightSummary } from "@/lib/spotlight";

/**
 * What What's New shares with the All feed's Spotlight summary row (1.16):
 * the summary (loaded once with the pill's dot; null until loaded or if it
 * failed), whether the Spotlight pane has been opened on this page view, and
 * how to open it (at a rail, or at the top) or dismiss the row.
 */
export type SpotlightSummaryContextValue = {
  summary: SpotlightSummary | null;
  spotlightOpened: boolean;
  openSpotlight: (kind?: SpotlightRailKind) => void;
  dismissSummary: () => void;
};

export const SpotlightSummaryContext = createContext<SpotlightSummaryContextValue | null>(null);

/** Null outside What's New's panes (e.g. during a search), where there's no row. */
export function useSpotlightSummary(): SpotlightSummaryContextValue | null {
  return useContext(SpotlightSummaryContext);
}
