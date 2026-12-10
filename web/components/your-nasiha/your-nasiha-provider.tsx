"use client";

import { createContext, useCallback, useContext, useMemo, useState, type ReactNode } from "react";
import { LAUNCH_CARD_KEY, type EngagementCard, type HelpMode } from "@/lib/engagement-cards";
import { trackYourNasiha } from "@/lib/analytics";
import { postCardAction } from "@/components/your-nasiha/card-actions";
import { HelpChoicesDialog } from "@/components/your-nasiha/help-choices";

type YourNasihaContextValue = {
  /** null until the cards' own Suspense boundary has streamed in. */
  cards: EngagementCard[] | null;
  loadCards: (cards: EngagementCard[]) => void;
  /** × on a card in the list: hides it there for good. */
  hideCard: (key: string) => void;
  /** Drops an informational card after its action was clicked (it won't be listed again). */
  removeActedCard: (key: string) => void;
  listOpen: boolean;
  setListOpen: (open: boolean) => void;
  careerStage: string | null;
  interestAreas: string[];
  /** Need help? / Can help? clicked somewhere. Tracks it and ends the launch tile. */
  noteHelpClick: (mode: HelpMode, source: string) => void;
  /** Opens the Need help? / Can help? choices as a dialog (tile, + menu). */
  openHelpDialog: (mode: HelpMode, source: string) => void;
};

const YourNasihaContext = createContext<YourNasihaContextValue | null>(null);

export function useYourNasiha(): YourNasihaContextValue | null {
  return useContext(YourNasihaContext);
}

/**
 * Shared state for the What's New Your Nasiha pieces (§4.19): the list
 * button/popover, the pop-up tile, and the + menu's Get help / Offer help.
 * The tile's "+N more" opens the list, and every Need help? / Can help?
 * click ends the launch tile, so they need one owner.
 */
export function YourNasihaProvider({
  careerStage,
  interestAreas,
  children,
}: {
  careerStage: string | null;
  interestAreas: string[];
  children: ReactNode;
}) {
  // The cards are computed in their own Suspense boundary so a slow query never
  // delays the feed; YourNasihaCards hands them over here once they arrive.
  const [cards, setCards] = useState<EngagementCard[] | null>(null);
  const loadCards = useCallback((loaded: EngagementCard[]) => setCards(loaded), []);
  const [listOpen, setListOpen] = useState(false);
  const [dialogMode, setDialogMode] = useState<HelpMode | null>(null);

  const hideCard = useCallback((key: string) => {
    setCards((current) => current?.filter((card) => card.key !== key) ?? null);
    postCardAction(key, "hidden");
  }, []);

  const removeActedCard = useCallback((key: string) => {
    setCards((current) => current?.filter((card) => card.key !== key || card.kind === "waiting") ?? null);
  }, []);

  const noteHelpClick = useCallback(
    (mode: HelpMode, source: string) => {
      trackYourNasiha(mode === "need" ? "need-help" : "can-help", { careerStage, source });
      if (cards?.some((card) => card.key === LAUNCH_CARD_KEY)) {
        postCardAction(LAUNCH_CARD_KEY, "acted");
        setCards((current) => current?.filter((card) => card.key !== LAUNCH_CARD_KEY) ?? null);
      }
    },
    [cards, careerStage],
  );

  const openHelpDialog = useCallback(
    (mode: HelpMode, source: string) => {
      noteHelpClick(mode, source);
      setDialogMode(mode);
    },
    [noteHelpClick],
  );

  const value = useMemo(
    () => ({ cards, loadCards, hideCard, removeActedCard, listOpen, setListOpen, careerStage, interestAreas, noteHelpClick, openHelpDialog }),
    [cards, loadCards, hideCard, removeActedCard, listOpen, careerStage, interestAreas, noteHelpClick, openHelpDialog],
  );

  return (
    <YourNasihaContext.Provider value={value}>
      {children}
      <HelpChoicesDialog
        mode={dialogMode}
        interestAreas={interestAreas}
        onOpenChange={(open) => {
          if (!open) setDialogMode(null);
        }}
      />
    </YourNasihaContext.Provider>
  );
}
