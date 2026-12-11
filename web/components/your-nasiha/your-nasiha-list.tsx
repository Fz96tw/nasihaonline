"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { LayoutDashboard, Sparkles, X } from "lucide-react";
import { PageDim } from "@/components/ui/page-dim";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Sheet, SheetContent, SheetTitle } from "@/components/ui/sheet";
import { trackYourNasiha } from "@/lib/analytics";
import { cardKeyType, type EngagementCard, type HelpMode } from "@/lib/engagement-cards";
import { postCardAction } from "@/components/your-nasiha/card-actions";
import { CardDetail } from "@/components/your-nasiha/card-body";
import { HelpButtons, HelpChoicesPanel } from "@/components/your-nasiha/help-choices";
import { useYourNasiha } from "@/components/your-nasiha/your-nasiha-provider";

/** sm breakpoint — a popover from there up, a bottom sheet below. */
function useIsDesktop(): boolean {
  const [isDesktop, setIsDesktop] = useState(true);
  useEffect(() => {
    const query = window.matchMedia("(min-width: 640px)");
    const update = () => setIsDesktop(query.matches);
    update();
    query.addEventListener("change", update);
    return () => query.removeEventListener("change", update);
  }, []);
  return isDesktop;
}

function ListCard({
  card,
  careerStage,
  onAct,
  onHide,
  onPickHelp,
}: {
  card: EngagementCard;
  careerStage: string | null;
  onAct: (card: EngagementCard) => void;
  onHide: (card: EngagementCard) => void;
  onPickHelp: (mode: HelpMode) => void;
}) {
  return (
    <li className="relative rounded-[10px] border bg-card p-3 pr-8">
      <button
        type="button"
        onClick={() => onHide(card)}
        className="absolute right-2 top-2 rounded-sm p-0.5 text-muted-foreground focus:outline-none focus-visible:ring-2 focus-visible:ring-ring [@media(hover:hover)]:hover:text-foreground"
      >
        <X className="h-3.5 w-3.5" aria-hidden="true" />
        <span className="sr-only">Remove “{card.title}” from Your Nasiha</span>
      </button>
      <p className="text-sm font-medium leading-snug">{card.title}</p>
      <div className="mt-0.5">
        <CardDetail card={card} compact />
      </div>
      {card.action ? (
        <Link
          href={card.action.href}
          onClick={() => onAct(card)}
          className="mt-1.5 inline-block text-sm font-medium text-primary underline-offset-2 [@media(hover:hover)]:hover:underline"
        >
          {card.action.label} →
        </Link>
      ) : (
        <HelpButtons careerStage={careerStage} onPick={onPickHelp} className="mt-2" />
      )}
    </li>
  );
}

/**
 * The Your Nasiha button at the end of the What's New filter row, and the
 * list it opens (§4.19, spec §3.4): Need help? / Can help? at the top, then
 * every card that currently applies, then a link to the dashboard. A popover
 * on desktop, a bottom sheet on phones.
 */
export function YourNasihaListButton() {
  const ctx = useYourNasiha();
  const isDesktop = useIsDesktop();
  const [helpMode, setHelpMode] = useState<HelpMode | null>(null);
  const open = ctx?.listOpen ?? false;

  useEffect(() => {
    if (!open) setHelpMode(null);
  }, [open]);

  if (!ctx) return null;
  const { cards, careerStage, interestAreas } = ctx;
  const count = cards?.length ?? 0;

  function setOpen(next: boolean) {
    if (next && !open) trackYourNasiha("list-opened", { careerStage });
    ctx?.setListOpen(next);
  }

  function pickHelp(mode: HelpMode) {
    ctx?.noteHelpClick(mode, "list");
    setHelpMode(mode);
  }

  function act(card: EngagementCard) {
    postCardAction(card.key, "acted");
    ctx?.removeActedCard(card.key);
    trackYourNasiha("tile-clicked", { cardType: cardKeyType(card.key), careerStage, source: "list" });
    setOpen(false);
  }

  const body = helpMode ? (
    <HelpChoicesPanel
      mode={helpMode}
      interestAreas={interestAreas}
      onBack={() => setHelpMode(null)}
      onNavigate={() => setOpen(false)}
    />
  ) : (
    <div className="flex flex-col gap-3">
      <HelpButtons careerStage={careerStage} onPick={pickHelp} />
      {cards && cards.length > 0 ? (
        <ul className="flex flex-col gap-2">
          {cards.map((card) => (
            <ListCard
              key={card.key}
              card={card}
              careerStage={careerStage}
              onAct={act}
              onHide={(hidden) => ctx.hideCard(hidden.key)}
              onPickHelp={pickHelp}
            />
          ))}
        </ul>
      ) : (
        <p className="text-sm text-muted-foreground">
          {cards ? "You're all caught up. New requests and things waiting on you will show up here." : "Loading…"}
        </p>
      )}
      <Link
        href="/dashboard"
        onClick={() => setOpen(false)}
        className="flex items-center gap-1.5 self-start text-sm font-medium text-primary underline-offset-2 [@media(hover:hover)]:hover:underline"
      >
        <LayoutDashboard className="h-4 w-4" aria-hidden="true" />
        Open dashboard
      </Link>
    </div>
  );

  const trigger = (
    <button
      type="button"
      onClick={isDesktop ? undefined : () => setOpen(true)}
      aria-label={count > 0 ? `Your Nasiha, ${count} item${count === 1 ? "" : "s"}` : "Your Nasiha"}
      className="flex items-center gap-1.5 rounded-full border border-primary/40 bg-primary/5 px-2.5 py-0.5 text-[13px] font-medium text-primary transition-colors sm:px-3 sm:py-1 sm:text-sm [@media(hover:hover)]:hover:bg-primary/10"
    >
      <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
      Your Nasiha
      {count > 0 && (
        <span className="rounded-full bg-primary px-1.5 text-[11px] font-semibold leading-4 text-primary-foreground" aria-hidden="true">
          {count}
        </span>
      )}
    </button>
  );

  if (!isDesktop) {
    return (
      <>
        {trigger}
        <Sheet open={open} onOpenChange={setOpen}>
          <SheetContent side="bottom" className="max-h-[85vh] overflow-y-auto rounded-t-[16px] p-4 pt-5" data-no-swipe>
            <SheetTitle className="mb-3 text-base">Your Nasiha</SheetTitle>
            {body}
          </SheetContent>
        </Sheet>
      </>
    );
  }

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>{trigger}</PopoverTrigger>
      {/* Dims the page behind the open list, like the tile's scrim and the phone bottom sheet. */}
      <PageDim show={open} />
      <PopoverContent
        align="end"
        collisionPadding={12}
        // Never taller than the space below the button; the whole list scrolls.
        // z-[60]: above the PageDim scrim (z-50).
        className="z-[60] max-h-[min(640px,var(--radix-popover-content-available-height))] w-[360px] overflow-y-auto rounded-[10px] p-4"
        data-no-swipe
      >
        <p className="mb-3 text-sm font-semibold">Your Nasiha</p>
        {body}
      </PopoverContent>
    </Popover>
  );
}
