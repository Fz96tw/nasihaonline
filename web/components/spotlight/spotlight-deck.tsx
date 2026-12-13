"use client";

import { useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent } from "react";
import Link from "next/link";
import * as DialogPrimitive from "@radix-ui/react-dialog";
import { AnimatePresence, motion, useDragControls, useReducedMotion, type PanInfo } from "framer-motion";
import {
  ChevronLeft,
  ChevronRight,
  HandHeart,
  Megaphone,
  MessageCircleQuestion,
  Sparkles,
  UserRoundPen,
  Users,
  X,
  type LucideIcon,
} from "lucide-react";
import { Avatar } from "@/components/ui/avatar";
import { Button } from "@/components/ui/button";
import { HelpButtons, HelpChoicesDialog } from "@/components/help/help-choices";
import { postCardAction, postDeckEvent } from "@/components/spotlight/card-actions";
import { trackSpotlight } from "@/lib/analytics";
import type { HelpMode } from "@/lib/help-choices";
import {
  DECK_VISIT_STORAGE_KEY,
  TRIGGER_DWELL_MS,
  autoDeckCards,
  cardKeyType,
  deckSwipeOutcome,
  hasSpotlight,
  hasUnseenCard,
  isDeckDue,
  isRepeatingKind,
  scrolledPastRows,
  type SpotlightCard,
  type SpotlightCardKind,
  type SpotlightData,
} from "@/lib/spotlight";
import { cn } from "@/lib/utils";

type CloseMethod = "x" | "scrim" | "esc" | "swipe" | "done" | "navigate";
/** auto: floated in mid-scroll and paced; manual: opened from the ✨ button, never paced. */
type DeckMode = "auto" | "manual";

const KIND_STYLE: Record<SpotlightCardKind, { icon: LucideIcon; accent: string; iconTint: string }> = {
  help: { icon: HandHeart, accent: "from-amber-400/30 via-orange-300/10", iconTint: "bg-amber-500/15 text-amber-600 dark:text-amber-400" },
  unanswered: {
    icon: MessageCircleQuestion,
    accent: "from-sky-400/30 via-cyan-300/10",
    iconTint: "bg-sky-500/15 text-sky-600 dark:text-sky-400",
  },
  people: { icon: Users, accent: "from-violet-400/30 via-fuchsia-300/10", iconTint: "bg-violet-500/15 text-violet-600 dark:text-violet-400" },
  "new-members": {
    icon: Sparkles,
    accent: "from-emerald-400/30 via-teal-300/10",
    iconTint: "bg-emerald-500/15 text-emerald-600 dark:text-emerald-400",
  },
  onboarding: { icon: UserRoundPen, accent: "from-primary/30 via-primary/10", iconTint: "bg-primary/15 text-primary" },
  launch: { icon: Megaphone, accent: "from-primary/30 via-primary/10", iconTint: "bg-primary/15 text-primary" },
};

/** Reads and sets the one-deck-per-visit flag. Null when storage is blocked: then no deck shows at all. */
function visitFlag(): { shown: boolean; claim: () => void } | null {
  try {
    const shown = !!sessionStorage.getItem(DECK_VISIT_STORAGE_KEY);
    return { shown, claim: () => sessionStorage.setItem(DECK_VISIT_STORAGE_KEY, "1") };
  } catch {
    return null;
  }
}

/** The top edge of every What's New feed row, in page order (FeedRow marks them data-feed-row). */
function feedRowTops(): number[] {
  return Array.from(document.querySelectorAll<HTMLElement>("[data-feed-row]")).map((row) => row.getBoundingClientRect().top);
}

/**
 * Waits for the trigger, about 8 feed rows scrolled or 30s on the feed (tab
 * visible), whichever comes first, then calls onTrigger once.
 */
function useDeckTrigger(enabled: boolean, onTrigger: (trigger: "scroll" | "dwell") => void) {
  const fired = useRef(false);
  const callback = useRef(onTrigger);
  callback.current = onTrigger;

  useEffect(() => {
    if (!enabled) return;
    const fire = (trigger: "scroll" | "dwell") => {
      if (fired.current) return;
      fired.current = true;
      callback.current(trigger);
    };

    let frame = 0;
    const onScroll = () => {
      if (frame) return;
      frame = window.requestAnimationFrame(() => {
        frame = 0;
        if (scrolledPastRows(feedRowTops())) fire("scroll");
      });
    };

    let visibleMs = 0;
    const TICK = 1000;
    const timer = window.setInterval(() => {
      if (document.visibilityState !== "visible") return;
      visibleMs += TICK;
      if (visibleMs >= TRIGGER_DWELL_MS) fire("dwell");
    }, TICK);

    window.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      window.removeEventListener("scroll", onScroll);
      window.clearInterval(timer);
      if (frame) window.cancelAnimationFrame(frame);
    };
  }, [enabled]);
}

/**
 * The Spotlight on What's New (§4.19): up to four discovery cards that float
 * in mid-scroll over a blurred, dimmed feed, at most once a day, plus a ✨
 * button at the end of the filter row that opens them on demand. Built on the
 * Radix dialog (focus trap, Esc, focus returns on close). Move between cards
 * by swiping sideways, the arrow keys or the chevron buttons; close by
 * swiping down, ×, a click on the scrim or Esc.
 *
 * autoOpen: whether the paced mid-scroll deck may float in (plain browse view
 * only); the button works on any filter.
 */
export function SpotlightDeck({
  data,
  interestAreas,
  autoOpen,
}: {
  data: SpotlightData;
  interestAreas: string[];
  autoOpen: boolean;
}) {
  const { careerStage } = data;
  const [open, setOpen] = useState(false);
  const [mode, setMode] = useState<DeckMode>("auto");
  const [cards, setCards] = useState<SpotlightCard[]>(data.cards);
  // Keys viewed this visit, in either mode: they stop the glow and are skipped
  // by a later automatic deck.
  const [viewedKeys, setViewedKeys] = useState<ReadonlySet<string>>(() => new Set());
  const [index, setIndex] = useState(0);
  const [direction, setDirection] = useState(1);
  const [helpMode, setHelpMode] = useState<HelpMode | null>(null);
  const engagedRef = useRef(false);
  const methodRef = useRef<CloseMethod | null>(null);
  const viewed = useRef(new Set<string>());
  const viewedThisDeck = useRef(new Set<string>());
  const reduceMotion = useReducedMotion();
  const dragControls = useDragControls();
  const cardRef = useRef<HTMLDivElement>(null);

  // Decide once, on mount, whether this visit may get a deck at all.
  const [armed, setArmed] = useState(false);
  useEffect(() => {
    if (!autoOpen || data.cards.length === 0) return;
    if (!isDeckDue(data.lastShownAt, data.ignoredStreak, new Date())) return;
    const flag = visitFlag();
    // Storage blocked: fail closed rather than risk a deck on every visit.
    if (!flag || flag.shown) return;
    setArmed(true);
    // Once per mount.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useDeckTrigger(armed && !open, (trigger) => {
    const flag = visitFlag();
    if (!flag || flag.shown) return;
    // Cards already viewed from the ✨ button don't pop up again this visit.
    const remaining = autoDeckCards(data.cards, viewed.current);
    if (remaining.length === 0) return;
    flag.claim();
    openDeck("auto", remaining);
    postDeckEvent({ event: "shown" });
    trackSpotlight("deck-shown", { careerStage, cardCount: remaining.length, trigger });
  });

  function openDeck(next: DeckMode, deck: SpotlightCard[]) {
    engagedRef.current = false;
    viewedThisDeck.current = new Set();
    setMode(next);
    setCards(deck);
    setIndex(0);
    setDirection(1);
    setOpen(true);
  }

  /** The ✨ button: the on-demand deck, seen cards included, and never paced. */
  function openOnDemand() {
    if (open || data.manualCards.length === 0) return;
    openDeck("manual", data.manualCards);
    trackSpotlight("deck-shown", { careerStage, cardCount: data.manualCards.length, trigger: "manual" });
  }

  const card = cards[index];

  // Record each card the first time it comes up: discovery cards never come
  // back once seen; onboarding cards count a showing for their schedule.
  useEffect(() => {
    if (!open || !card) return;
    viewedThisDeck.current.add(card.key);
    if (viewed.current.has(card.key)) return;
    viewed.current.add(card.key);
    setViewedKeys(new Set(viewed.current));
    postCardAction(card.key, isRepeatingKind(card.kind) ? "shown" : "seen");
    trackSpotlight("card-viewed", { cardType: cardKeyType(card.key), careerStage });
  }, [open, card, careerStage]);

  if (!hasSpotlight(data)) return null;
  const glowing = hasUnseenCard(data.cards, viewedKeys);

  function close(method: CloseMethod) {
    if (!open) return;
    setOpen(false);
    // Only the automatic deck is paced: opening it from the button never
    // stamps the day or touches the ignored-deck streak.
    if (mode === "auto") postDeckEvent({ event: "closed", engaged: engagedRef.current });
    trackSpotlight("deck-closed", {
      careerStage,
      method,
      engaged: engagedRef.current,
      cardCount: viewedThisDeck.current.size,
      trigger: mode === "manual" ? "manual" : undefined,
    });
  }

  function go(step: 1 | -1) {
    const next = index + step;
    if (next < 0) return;
    if (next >= cards.length) {
      close("done");
      return;
    }
    setDirection(step);
    setIndex(next);
  }

  /** An item, See all or the primary button was tapped: counts as engaging, then the link navigates. */
  function onEngage(target: SpotlightCard) {
    engagedRef.current = true;
    postCardAction(target.key, "acted");
    trackSpotlight("card-clicked", { cardType: cardKeyType(target.key), careerStage });
    close("navigate");
  }

  function onOptOut(target: SpotlightCard) {
    postCardAction(target.key, "opted_out");
    trackSpotlight("card-opted-out", { cardType: cardKeyType(target.key), careerStage });
    go(1);
  }

  function onHelpPick(helpPick: HelpMode) {
    engagedRef.current = true;
    postCardAction(card.key, "acted");
    trackSpotlight(helpPick === "need" ? "need-help" : "can-help", { careerStage, source: "spotlight" });
    close("navigate");
    setHelpMode(helpPick);
  }

  function onKeyDown(event: ReactKeyboardEvent) {
    if (event.key === "ArrowRight") {
      event.preventDefault();
      go(1);
    } else if (event.key === "ArrowLeft") {
      event.preventDefault();
      go(-1);
    }
  }

  // Touch/pen drags only: a mouse drag would fight text selection and links.
  function onPointerDown(event: ReactPointerEvent) {
    if (event.pointerType === "mouse") return;
    dragControls.start(event);
  }

  function onDragEnd(_: unknown, info: PanInfo) {
    const rect = cardRef.current?.getBoundingClientRect();
    const distance = Math.hypot(info.offset.x, info.offset.y);
    const speed = Math.hypot(info.velocity.x, info.velocity.y) / 1000;
    const outcome = deckSwipeOutcome({
      dx: info.offset.x,
      dy: info.offset.y,
      width: rect?.width ?? 1,
      height: rect?.height ?? 1,
      elapsedMs: speed > 0 ? distance / speed : Number.POSITIVE_INFINITY,
    });
    if (outcome === "next") go(1);
    else if (outcome === "prev") go(-1);
    else if (outcome === "close") {
      methodRef.current = "swipe";
      close("swipe");
    }
  }

  const style = card ? KIND_STYLE[card.kind] : KIND_STYLE.help;
  const Icon = style.icon;
  const titleId = "spotlight-card-title";
  const slide = reduceMotion ? 0 : 60;

  return (
    <>
      <SpotlightButton glowing={glowing} onClick={openOnDemand} />

      {card && (
      <DialogPrimitive.Root
        open={open}
        onOpenChange={(next) => {
          if (!next) close(methodRef.current ?? "x");
          methodRef.current = null;
        }}
      >
        <DialogPrimitive.Portal>
          <DialogPrimitive.Overlay
            className={cn(
              "fixed inset-0 z-50 bg-black/15 backdrop-blur-[2px] duration-300",
              "data-[state=open]:animate-in data-[state=open]:fade-in-0 data-[state=closed]:animate-out data-[state=closed]:fade-out-0",
            )}
          />
          {/* Centering wrapper: pointer-events-none so a click beside the deck reaches the scrim. */}
          <div className="pointer-events-none fixed inset-0 z-50 flex items-center justify-center p-4">
            <DialogPrimitive.Content
              data-no-swipe
              data-spotlight-deck
              aria-labelledby={titleId}
              aria-describedby={undefined}
              aria-roledescription="carousel"
              onKeyDown={onKeyDown}
              onEscapeKeyDown={() => {
                methodRef.current = "esc";
              }}
              onPointerDownOutside={() => {
                methodRef.current = "scrim";
              }}
              className={cn(
                "pointer-events-auto relative w-full max-w-[420px] outline-none duration-300",
                "data-[state=open]:animate-in data-[state=open]:fade-in-0 data-[state=open]:zoom-in-90 data-[state=open]:slide-in-from-bottom-8",
                "data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=closed]:zoom-out-95",
                "motion-reduce:data-[state=open]:zoom-in-100 motion-reduce:data-[state=open]:slide-in-from-bottom-0 motion-reduce:data-[state=closed]:zoom-out-100",
              )}
            >
              {/* The next card peeking out behind this one. */}
              {index < cards.length - 1 && (
                <div
                  aria-hidden="true"
                  className="absolute inset-x-4 -bottom-2.5 top-3 rounded-2xl border border-white/20 bg-background/35 shadow-lg backdrop-blur-md"
                />
              )}

              <AnimatePresence mode="popLayout" initial={false} custom={direction}>
                <motion.div
                  key={card.key}
                  ref={cardRef}
                  custom={direction}
                  initial={{ opacity: 0, x: direction * slide, scale: reduceMotion ? 1 : 0.97 }}
                  animate={{ opacity: 1, x: 0, scale: 1 }}
                  exit={{ opacity: 0, x: -direction * slide, scale: reduceMotion ? 1 : 0.97 }}
                  transition={{ type: reduceMotion ? "tween" : "spring", stiffness: 380, damping: 34, duration: 0.2 }}
                  drag
                  dragControls={dragControls}
                  dragListener={false}
                  dragSnapToOrigin
                  dragElastic={0.5}
                  onDragEnd={onDragEnd}
                  onPointerDown={onPointerDown}
                  style={{ touchAction: "none" }}
                  className="relative overflow-hidden rounded-2xl border border-white/40 bg-background/65 shadow-2xl backdrop-blur-xl backdrop-saturate-150 dark:border-white/10"
                  role="group"
                  aria-roledescription="slide"
                  aria-label={`${index + 1} of ${cards.length}`}
                >
                  <div aria-hidden="true" className={cn("pointer-events-none absolute inset-x-0 top-0 h-28 bg-gradient-to-b to-transparent", style.accent)} />

                  <div className="relative p-5">
                    {/* Progress: one segment per card. */}
                    <div className="mb-4 flex gap-1" aria-hidden="true">
                      {cards.map((c, i) => (
                        <span
                          key={c.key}
                          className={cn(
                            "h-1 flex-1 rounded-full transition-colors duration-300",
                            i <= index ? "bg-foreground/70" : "bg-foreground/15",
                          )}
                        />
                      ))}
                    </div>

                    <div className="mb-3 flex items-center justify-between gap-2">
                      <span className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                        <span className={cn("flex h-7 w-7 items-center justify-center rounded-full", style.iconTint)}>
                          <Icon className="h-4 w-4" aria-hidden="true" />
                        </span>
                        {card.eyebrow}
                      </span>
                      <button
                        type="button"
                        onClick={() => {
                          methodRef.current = "x";
                          close("x");
                        }}
                        className="rounded-full p-1.5 text-muted-foreground focus:outline-none focus-visible:ring-2 focus-visible:ring-ring [@media(hover:hover)]:hover:bg-foreground/5"
                      >
                        <X className="h-4 w-4" aria-hidden="true" />
                        <span className="sr-only">Close</span>
                      </button>
                    </div>

                    <DialogPrimitive.Title id={titleId} className="text-lg font-semibold leading-snug">
                      {card.title}
                    </DialogPrimitive.Title>
                    {card.body && <p className="mt-1 text-sm text-muted-foreground">{card.body}</p>}

                    {card.items.length > 0 && (
                      <ul className="mt-4 flex flex-col gap-1.5">
                        {card.items.map((item) => (
                          <li key={item.id}>
                            <Link
                              href={item.href}
                              onClick={() => onEngage(card)}
                              className="flex items-center gap-3 rounded-xl border border-foreground/5 bg-background/45 px-3 py-2.5 transition-colors [@media(hover:hover)]:hover:bg-accent"
                            >
                              {item.avatar && <Avatar name={item.avatar.name} src={item.avatar.src} size="sm" />}
                              <span className="min-w-0 flex-1">
                                <span className="block truncate text-sm font-medium">{item.title}</span>
                                {item.subtitle && <span className="block truncate text-xs text-muted-foreground">{item.subtitle}</span>}
                              </span>
                              <ChevronRight className="h-4 w-4 flex-shrink-0 text-muted-foreground" aria-hidden="true" />
                            </Link>
                          </li>
                        ))}
                      </ul>
                    )}

                    <div className="mt-4 flex flex-col gap-2">
                      {card.action && (
                        <Button asChild className="self-start">
                          <Link href={card.action.href} onClick={() => onEngage(card)}>
                            {card.action.label} →
                          </Link>
                        </Button>
                      )}
                      {card.kind === "launch" && <HelpButtons careerStage={careerStage} onPick={onHelpPick} />}
                      {card.seeAll && (
                        <Link
                          href={card.seeAll.href}
                          onClick={() => onEngage(card)}
                          className="self-start text-sm font-medium text-primary underline-offset-2 [@media(hover:hover)]:hover:underline"
                        >
                          {card.seeAll.label} →
                        </Link>
                      )}
                      {isRepeatingKind(card.kind) && (
                        <button
                          type="button"
                          onClick={() => onOptOut(card)}
                          className="self-start text-xs text-muted-foreground underline-offset-2 [@media(hover:hover)]:hover:underline"
                        >
                          Don&apos;t remind me
                        </button>
                      )}
                    </div>
                  </div>

                  <div className="relative flex items-center justify-between border-t border-foreground/5 px-3 py-2">
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      onClick={() => go(-1)}
                      disabled={index === 0}
                      aria-label="Previous card"
                    >
                      <ChevronLeft className="h-4 w-4" aria-hidden="true" />
                    </Button>
                    <span className="text-xs tabular-nums text-muted-foreground" aria-live="polite">
                      {index + 1} of {cards.length}
                    </span>
                    {index < cards.length - 1 ? (
                      <Button type="button" variant="ghost" size="sm" onClick={() => go(1)} aria-label="Next card">
                        <ChevronRight className="h-4 w-4" aria-hidden="true" />
                      </Button>
                    ) : (
                      <Button type="button" variant="ghost" size="sm" onClick={() => go(1)}>
                        Done
                      </Button>
                    )}
                  </div>
                </motion.div>
              </AnimatePresence>
            </DialogPrimitive.Content>
          </div>
        </DialogPrimitive.Portal>
      </DialogPrimitive.Root>
      )}

      {/* The launch card's Need help? / Can help? open the same choices as the + menu. */}
      <HelpChoicesDialog
        mode={helpMode}
        interestAreas={interestAreas}
        onOpenChange={(next) => {
          if (!next) setHelpMode(null);
        }}
      />
    </>
  );
}

/**
 * The ✨ button at the end of the What's New filter row: opens the Spotlight
 * on demand. While the automatic deck still holds a card not viewed this
 * visit it glows with a gentle pulse; under reduced motion the glow is still
 * (motion-safe only).
 */
export function SpotlightButton({ glowing, onClick }: { glowing: boolean; onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      data-spotlight-button
      data-glowing={glowing ? "true" : undefined}
      aria-label={glowing ? "Spotlight: new for you" : "Spotlight"}
      title="Spotlight"
      className={cn(
        "relative flex items-center justify-center rounded-full border border-primary/40 bg-primary/5 px-2.5 py-0.5 text-primary transition-colors sm:px-3 sm:py-1",
        "focus:outline-none focus-visible:ring-2 focus-visible:ring-ring [@media(hover:hover)]:hover:bg-primary/10",
        glowing && "shadow-[0_0_10px_2px] shadow-primary/40",
      )}
    >
      {glowing && (
        <span
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 rounded-full ring-2 ring-primary/50 motion-safe:animate-ping motion-safe:[animation-duration:2s]"
        />
      )}
      <Sparkles className="h-3.5 w-3.5 sm:h-4 sm:w-4" aria-hidden="true" />
    </button>
  );
}
