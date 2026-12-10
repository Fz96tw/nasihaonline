"use client";

import { useEffect } from "react";
import type { EngagementCard } from "@/lib/engagement-cards";
import { useYourNasiha } from "@/components/your-nasiha/your-nasiha-provider";
import { YourNasihaTile } from "@/components/your-nasiha/your-nasiha-tile";

/**
 * Receives the server-built cards once their Suspense boundary resolves:
 * hands the list to the provider, and mounts the pop-up tile when one was picked.
 */
export function YourNasihaLoaded({
  listCards,
  popupCard,
  showTile,
}: {
  listCards: EngagementCard[];
  popupCard: EngagementCard | null;
  /** False outside the plain browse view (a type filter is active). */
  showTile: boolean;
}) {
  const ctx = useYourNasiha();
  const loadCards = ctx?.loadCards;
  useEffect(() => {
    loadCards?.(listCards);
  }, [listCards, loadCards]);

  if (!showTile || !popupCard) return null;
  const moreCount = listCards.filter((card) => card.key !== popupCard.key).length;
  return <YourNasihaTile card={popupCard} moreCount={moreCount} />;
}
