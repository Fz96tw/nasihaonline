"use client";

import { useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type TouchEvent as ReactTouchEvent } from "react";
import * as DialogPrimitive from "@radix-ui/react-dialog";
import { AnimatePresence, motion, useReducedMotion } from "framer-motion";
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
import { Button } from "@/components/ui/button";
import { HelpChoicesDialog } from "@/components/help/help-choices";
import { postCardAction, postDeckEvent, postIntroduction } from "@/components/spotlight/card-actions";
import { SpotlightConversation, type IntroState } from "@/components/spotlight/spotlight-conversation";
import { useIsPhone } from "@/hooks/use-is-phone";
import { useReminderSessions } from "@/hooks/use-reminder-sessions";
import { trackSpotlight } from "@/lib/analytics";
import type { HelpMode } from "@/lib/help-choices";
import {
  eventIsLive,
  DECK_VISIT_STORAGE_KEY,
  TRIGGER_DWELL_MS,
  autoDeckCards,
  cardKeyType,
  deckStep,
  deckSwipeOutcome,
  hasSpotlight,
  hasUnseenCard,
  isDeckDue,
  isRepeatingKind,
  scrolledPastRows,
  type SpotlightCard,
  type SpotlightCardKind,
  type SpotlightData,
  type SpotlightPerson,
} from "@/lib/spotlight";
import { cn } from "@/lib/utils";

type CloseMethod = "x" | "scrim" | "esc" | "swipe" | "done" | "navigate" | "button";
/** auto: floated in mid-scroll and paced; manual: opened from the ✨ button, never paced. */
type DeckMode = "auto" | "manual";

// One brand-blue look for every card; the icon alone tells the card types apart.
const KIND_ICON: Record<SpotlightCardKind, LucideIcon> = {
  help: HandHeart,
  unanswered: MessageCircleQuestion,
  people: Users,
  "new-members": Sparkles,
  onboarding: UserRoundPen,
  launch: Megaphone,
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
 * visible), whichever comes first, then calls onTrigger once. While held()
 * is true the trigger keeps waiting (it rechecks on every scroll and every
 * second), so it fires once the hold lifts.
 */
function useDeckTrigger(enabled: boolean, held: () => boolean, onTrigger: (trigger: "scroll" | "dwell") => void) {
  const fired = useRef(false);
  const callback = useRef(onTrigger);
  callback.current = onTrigger;
  const isHeld = useRef(held);
  isHeld.current = held;

  useEffect(() => {
    if (!enabled) return;
    const fire = (trigger: "scroll" | "dwell") => {
      if (fired.current || isHeld.current()) return;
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
  // "Send a hello" per member id, for this page view.
  const [intros, setIntros] = useState<Record<string, IntroState>>({});
  const [helpMode, setHelpMode] = useState<HelpMode | null>(null);
  const engagedRef = useRef(false);
  const methodRef = useRef<CloseMethod | null>(null);
  const viewed = useRef(new Set<string>());
  const viewedThisDeck = useRef(new Set<string>());
  const reduceMotion = useReducedMotion();
  const cardRef = useRef<HTMLDivElement>(null);
  // The sheet lines up with the What's New feed column (its content box), not the window.
  const [frame, setFrame] = useState<{ left: number; width: number } | null>(null);
  // Phones get the bottom sheet; tablets and desktop a corner popup (same split
  // as the event reminder: popup on desktop, drawer on phones).
  const isPhone = useIsPhone();
  const corner = !isPhone;
  useEffect(() => {
    if (!open || corner) return;
    const measure = () => {
      const feed = document.querySelector<HTMLElement>("[data-spotlight-frame]");
      if (!feed) return setFrame(null);
      const rect = feed.getBoundingClientRect();
      const style = window.getComputedStyle(feed);
      const padLeft = parseFloat(style.paddingLeft) || 0;
      const padRight = parseFloat(style.paddingRight) || 0;
      setFrame({ left: rect.left + padLeft, width: rect.width - padLeft - padRight });
    };
    measure();
    window.addEventListener("resize", measure);
    return () => window.removeEventListener("resize", measure);
  }, [open, corner]);
  // The corner popup sits above the event reminder card when that is showing, never over it.
  const [cornerBottom, setCornerBottom] = useState(16);
  useEffect(() => {
    if (!open || !corner) return;
    const measure = () => {
      const reminder = document.querySelector<HTMLElement>("[data-session-reminder]");
      setCornerBottom(reminder ? 16 + reminder.offsetHeight + 12 : 16);
    };
    measure();
    const timer = window.setInterval(measure, 1000);
    return () => window.clearInterval(timer);
  }, [open, corner]);
  // Swipes are read, never followed: the sheet stays put under the finger (like
  // the live-events sheet) and the gesture is judged when the finger lifts.
  const swipeStart = useRef<{ x: number; y: number; t: number; scrollTop: number } | null>(null);
  // The scrollable body: a swipe down only closes when it starts and ends scrolled to the top.
  const bodyRef = useRef<HTMLDivElement>(null);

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

  // Hold the automatic deck while an event is live, so it never covers the
  // "Join now" notice (same query, and cache, as the session reminder). Until
  // the reminders load it holds too; if they fail, it doesn't.
  const reminders = useReminderSessions(armed ? "/api/session-reminders" : null);
  const holdForEvent = () =>
    reminders.isError ? false : reminders.data === undefined || eventIsLive(reminders.data, Date.now());

  useDeckTrigger(armed && !open, holdForEvent, (trigger) => {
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

  /** The ✨ button toggles: opens the on-demand deck, or closes whichever deck is open. */
  function toggleFromButton() {
    if (open) close("button");
    else openOnDemand();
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

  /** Arrows, chevrons, swipes and "Next": between cards (a people card's members have their own carousel). */
  function go(step: 1 | -1) {
    const next = deckStep(cards.length, index, step);
    if (next === null) return;
    if (next === "done") {
      close("done");
      return;
    }
    setDirection(step);
    setIndex(next);
  }

  /** One tap sends the template Inbox message; the deck stays open whatever happens. */
  async function onIntroduce(target: SpotlightPerson) {
    const state = intros[target.id];
    if (state === "sending" || state === "sent") return;
    setIntros((prev) => ({ ...prev, [target.id]: "sending" }));
    const result = await postIntroduction(target.id);
    setIntros((prev) => ({ ...prev, [target.id]: result }));
    if (result === "sent") {
      engagedRef.current = true;
      postCardAction(card.key, "acted");
      trackSpotlight("introduced", { cardType: cardKeyType(card.key), careerStage });
    }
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
    // Skip the rest of this card, people included.
    const nextCard = index + 1;
    if (nextCard >= cards.length) {
      close("done");
      return;
    }
    setDirection(1);
    setIndex(nextCard);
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

  // Touch only: a mouse drag would fight text selection and links. Touch events
  // (not pointer events) because pointer events are cancelled as soon as the
  // browser starts scrolling the sheet's body, which swallowed swipes down.
  function onTouchStart(event: ReactTouchEvent) {
    // The people carousel scrolls on its own; its swipes never change card.
    if ((event.target as Element).closest("[data-spotlight-carousel]") || event.touches.length !== 1) {
      swipeStart.current = null;
      return;
    }
    const touch = event.touches[0];
    swipeStart.current = { x: touch.clientX, y: touch.clientY, t: event.timeStamp, scrollTop: bodyRef.current?.scrollTop ?? 0 };
  }

  function onTouchEnd(event: ReactTouchEvent) {
    const start = swipeStart.current;
    swipeStart.current = null;
    const touch = event.changedTouches[0];
    if (!start || !touch) return;
    const rect = cardRef.current?.getBoundingClientRect();
    const outcome = deckSwipeOutcome({
      dx: touch.clientX - start.x,
      dy: touch.clientY - start.y,
      width: rect?.width ?? 1,
      height: rect?.height ?? 1,
      elapsedMs: Math.max(1, event.timeStamp - start.t),
    });
    if (outcome === "next") go(1);
    else if (outcome === "prev") go(-1);
    else if (outcome === "close") {
      // Scrolling a long card back up isn't a close: only when it was already at the top.
      if (start.scrollTop > 0 || (bodyRef.current?.scrollTop ?? 0) > 0) return;
      methodRef.current = "swipe";
      close("swipe");
    }
  }

  const Icon = card ? KIND_ICON[card.kind] : HandHeart;
  const titleId = "spotlight-card-title";
  const slide = reduceMotion ? 0 : 60;

  return (
    <>
      <SpotlightButton glowing={glowing} open={open} onClick={toggleFromButton} />

      {card && (
      <DialogPrimitive.Root
        open={open}
        // Desktop corner popup: non-modal, so the page stays usable (scroll, click, type).
        modal={!corner}
        onOpenChange={(next) => {
          if (!next) close(methodRef.current ?? "x");
          methodRef.current = null;
        }}
      >
        <DialogPrimitive.Portal>
          {!corner && (
          <DialogPrimitive.Overlay
            className={cn(
              // Dims the page like the app's other dialogs (components/ui/dialog.tsx), no blur;
              // a tap on it closes the sheet.
              "fixed inset-0 z-50 bg-black/40 duration-300",
              "data-[state=open]:animate-in data-[state=open]:fade-in-0 data-[state=closed]:animate-out data-[state=closed]:fade-out-0",
            )}
          />
          )}
          {/* Phones: bottom-sheet wrapper, pointer-events-none so a tap above the sheet reaches the scrim.
              Desktop: a corner popup, bottom right like the event reminder. */}
          <div
            className={
              corner
                ? "pointer-events-none fixed right-4 z-50 w-[24rem] max-w-[calc(100vw-2rem)]"
                : "pointer-events-none fixed inset-x-0 bottom-0 z-50"
            }
            style={
              corner
                ? { bottom: cornerBottom }
                : frame
                  ? { left: frame.left, width: frame.width, right: "auto" }
                  : undefined
            }
          >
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
              onPointerDownOutside={(event) => {
                // Corner popup: clicks on the page are just clicks on the page.
                if (corner) return event.preventDefault();
                methodRef.current = "scrim";
              }}
              onFocusOutside={(event) => {
                if (corner) event.preventDefault();
              }}
              onOpenAutoFocus={(event) => {
                // An automatic corner popup never pulls focus away from what the member is doing.
                if (corner && mode === "auto") event.preventDefault();
              }}
              className={cn(
                "pointer-events-auto relative w-full outline-none duration-300",
                "data-[state=open]:animate-in data-[state=open]:fade-in-0 data-[state=open]:slide-in-from-bottom-full",
                "data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=closed]:slide-out-to-bottom-full",
                "motion-reduce:data-[state=open]:slide-in-from-bottom-0 motion-reduce:data-[state=closed]:slide-out-to-bottom-0",
              )}
            >
              <AnimatePresence mode="popLayout" initial={false} custom={direction}>
                <motion.div
                  key={card.key}
                  ref={cardRef}
                  custom={direction}
                  initial={{ opacity: 0, x: direction * slide, scale: reduceMotion ? 1 : 0.97 }}
                  animate={{ opacity: 1, x: 0, scale: 1 }}
                  exit={{ opacity: 0, x: -direction * slide, scale: reduceMotion ? 1 : 0.97 }}
                  transition={{ type: reduceMotion ? "tween" : "spring", stiffness: 380, damping: 34, duration: 0.2 }}
                  // No drag: the sheet never moves under the finger. Sideways swipes change
                  // card and a swipe down closes, judged on lift (onPointerUp).
                  onTouchStart={onTouchStart}
                  onTouchEnd={onTouchEnd}
                  onTouchCancel={() => {
                    swipeStart.current = null;
                  }}
                  style={{ touchAction: "none" }}
                  // Same look as the live-events sheet (components/sessions/live-events-drawer.tsx): frosted card, rounded top, soft upward shadow.
                  className={cn(
                    "relative overflow-hidden bg-card/90 supports-[backdrop-filter]:bg-card/60 supports-[backdrop-filter]:backdrop-blur-xl",
                    corner
                      ? "rounded-xl border shadow-lg"
                      : "rounded-t-2xl border border-b-0 shadow-[0_-8px_28px_-10px_rgba(0,0,0,0.35)]",
                  )}
                  role="group"
                  aria-roledescription="slide"
                  aria-label={`${index + 1} of ${cards.length}`}
                >
                  {/* Grab handle (phones): the sheet closes with a swipe down. */}
                  {!corner && (
                    <div aria-hidden="true" className="flex h-3 items-center justify-center">
                      <span className="h-1 w-10 rounded-full bg-muted-foreground/40" />
                    </div>
                  )}

                  {/* Capped so the sheet never covers most of the screen; long cards scroll. */}
                  <div ref={bodyRef} className={cn("relative max-h-[60dvh] overflow-y-auto overscroll-contain px-4 pb-3", corner ? "pt-3" : "pt-2")}>
                    {/* One compact header row: card icon, progress (one segment per card), close. */}
                    <div className="mb-2 flex items-center gap-2.5">
                      <span className="flex h-7 w-7 flex-shrink-0 items-center justify-center rounded-full bg-primary/15 text-primary">
                        <Icon className="h-3.5 w-3.5" aria-hidden="true" />
                      </span>
                      <div className="flex flex-1 gap-1" aria-hidden="true">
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
                      <button
                        type="button"
                        onClick={() => {
                          methodRef.current = "x";
                          close("x");
                        }}
                        className="-mr-1 rounded-full p-1.5 text-muted-foreground focus:outline-none focus-visible:ring-2 focus-visible:ring-ring [@media(hover:hover)]:hover:bg-foreground/5"
                      >
                        <X className="h-4 w-4" aria-hidden="true" />
                        <span className="sr-only">Close</span>
                      </button>
                    </div>

                    <SpotlightConversation
                      card={card}
                      titleId={titleId}
                      careerStage={careerStage}
                      intros={intros}
                      onEngage={() => onEngage(card)}
                      onNext={() => go(1)}
                      onOptOut={() => onOptOut(card)}
                      onHelpPick={onHelpPick}
                      onIntroduce={onIntroduce}
                    />
                  </div>

                  <div className="relative flex items-center justify-between border-t border-foreground/5 px-2 pb-[max(0.25rem,env(safe-area-inset-bottom))] pt-1">
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      onClick={() => go(-1)}
                      disabled={deckStep(cards.length, index, -1) === null}
                      aria-label="Previous"
                    >
                      <ChevronLeft className="h-4 w-4" aria-hidden="true" />
                    </Button>
                    <span className="text-xs tabular-nums text-muted-foreground" aria-live="polite">
                      {index + 1} of {cards.length}
                    </span>
                    {deckStep(cards.length, index, 1) !== "done" ? (
                      <Button type="button" variant="ghost" size="sm" onClick={() => go(1)} aria-label="Next">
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
export function SpotlightButton({ glowing, open, onClick }: { glowing: boolean; open: boolean; onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      data-spotlight-button
      data-glowing={glowing ? "true" : undefined}
      aria-label={glowing ? "Spotlight: new for you" : "Spotlight"}
      aria-expanded={open}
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
