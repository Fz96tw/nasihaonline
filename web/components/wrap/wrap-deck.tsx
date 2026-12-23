"use client";

import { useCallback, useEffect, useReducer, useRef, useState } from "react";
import Link from "next/link";
import { AnimatePresence, motion, useReducedMotion } from "framer-motion";
import { useHasMounted } from "@/lib/use-has-mounted";
import { ChevronLeft, ChevronRight, Pause, Play, X } from "lucide-react";
import {
  SLIDE_MS,
  autoAdvanceMs,
  deckReducer,
  keyAction,
  showStartHint,
  SLIDE_BACKGROUNDS,
  slideDirection,
  swipeIntent,
  tapDirection,
  type DeckAction,
  type DeckState,
  type WrapSlide,
} from "@/lib/wrap-slides";
import { WrapSlideView } from "./wrap-slide";

/**
 * Nasiha Wrap's story deck (PRD §4.21): full-screen slides on phones (a
 * centred 9:16 portrait card, at most 420 × 747, on wider screens) with progress
 * ticks, a pause button, swipe (touch events, the approach PaneSlider uses
 * because it works in mobile Safari and Firefox as well as Chromium), tap
 * left/right and arrow keys. The current tick's CSS animation is the timer:
 * when it ends the deck moves on, and pausing pauses it where it is. Under
 * reduced motion there's no animation, so no auto-advance; the member moves
 * by hand and every number shows its final value at once. No hover styles
 * anywhere in the deck (they stall swipes in mobile Safari).
 */
export function WrapDeck({ slides, imageHref, closeHref }: { slides: WrapSlide[]; imageHref: string; closeHref: string }) {
  // The server can't know the member's motion preference and renders as if
  // motion is on; useReducedMotion() already knows it on the client's first
  // render, so reading it straight away made the first client render differ
  // from the server's HTML (a hydration error under reduced motion). Match
  // the server until mounted, then switch.
  const prefersReduced = useReducedMotion() ?? false;
  const mounted = useHasMounted();
  const reduced = mounted && prefersReduced;
  const count = slides.length;
  const [state, dispatch] = useReducer(
    (s: DeckState, a: DeckAction) => deckReducer(s, a, count),
    { index: 0, paused: false },
  );
  // Once the member has left the cover, the start hint is gone for good.
  const [leftCover, setLeftCover] = useState(false);
  useEffect(() => {
    if (state.index > 0) setLeftCover(true);
  }, [state.index]);
  // Which way the last move went, so the new slide's colour sweeps in from the right (forward) or left (back).
  const previousIndex = useRef(0);
  const direction = slideDirection(previousIndex.current, state.index);
  useEffect(() => {
    previousIndex.current = state.index;
  }, [state.index]);
  const touch = useRef<{ x: number; y: number } | null>(null);
  const swiped = useRef(false);
  const autoMs = autoAdvanceMs(reduced);

  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      const action = keyAction(event.key);
      if (!action) return;
      event.preventDefault();
      dispatch(action);
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const onTouchStart = useCallback((event: React.TouchEvent) => {
    const point = event.touches[0];
    touch.current = { x: point.clientX, y: point.clientY };
    swiped.current = false;
  }, []);

  const onTouchEnd = useCallback((event: React.TouchEvent) => {
    const start = touch.current;
    touch.current = null;
    if (!start) return;
    const point = event.changedTouches[0];
    const intent = swipeIntent(point.clientX - start.x, point.clientY - start.y);
    if (intent) {
      swiped.current = true;
      dispatch({ type: intent });
    }
  }, []);

  const onClick = useCallback((event: React.MouseEvent<HTMLDivElement>) => {
    if (swiped.current) {
      swiped.current = false;
      return;
    }
    if ((event.target as Element).closest("a, button")) return;
    const rect = event.currentTarget.getBoundingClientRect();
    dispatch({ type: tapDirection(event.clientX - rect.left, rect.width) });
  }, []);

  const slide = slides[state.index];
  const atStart = state.index === 0;
  const atEnd = state.index === count - 1;

  return (
    // Phones: just the full-screen deck. Wider screens: ‹ › buttons either side of the card.
    <div className="flex w-full items-center justify-center sm:w-auto sm:gap-5">
      <DeskArrow direction="prev" hidden={atStart} onClick={() => dispatch({ type: "prev" })} />
      <div
        className="relative flex h-[100dvh] w-full touch-pan-y select-none flex-col overflow-hidden bg-slate-950 sm:h-[min(747px,calc(100dvh-3rem))] sm:w-[min(420px,calc((100dvh-3rem)*9/16))] sm:shrink-0 sm:rounded-[2rem] sm:shadow-2xl sm:ring-1 sm:ring-white/10"
        onTouchStart={onTouchStart}
        onTouchEnd={onTouchEnd}
        onClick={onClick}
        role="region"
        aria-roledescription="slide deck"
        aria-label="Your Nasiha Wrap"
      >
        {/* Each slide's own colour sweeps in over the last one (an instant swap under reduced motion). */}
        <AnimatePresence initial={false} custom={direction}>
          <motion.div
            key={state.index}
            custom={direction}
            className={`absolute inset-0 bg-gradient-to-br ${SLIDE_BACKGROUNDS[slide.kind]}`}
            variants={BACKGROUND_VARIANTS}
            initial={reduced ? false : "enter"}
            animate="center"
            exit={reduced ? undefined : "exit"}
            transition={{ duration: 0.55, ease: [0.32, 0.72, 0, 1] }}
            aria-hidden="true"
          />
        </AnimatePresence>
        {!reduced && <BackgroundShapes />}

        <div className="relative z-10 flex flex-col gap-3 px-4 pt-4">
          <div className="flex gap-1" aria-hidden="true">
            {slides.map((s, i) => (
              <div key={`${s.kind}-${i}`} className="h-1 flex-1 overflow-hidden rounded-full bg-white/25">
                {i < state.index && <div className="h-full w-full bg-white" />}
                {i === state.index &&
                  (autoMs === null ? (
                    <div className="h-full w-full bg-white" />
                  ) : (
                    <div
                      key={state.index}
                      data-testid="wrap-tick"
                      className="h-full bg-white"
                      style={{
                        animation: `wrap-tick ${autoMs}ms linear forwards`,
                        animationPlayState: state.paused ? "paused" : "running",
                      }}
                      onAnimationEnd={() => dispatch({ type: "tick" })}
                    />
                  ))}
              </div>
            ))}
          </div>
          <div className="flex items-center justify-between">
            <span className="text-xs font-medium uppercase tracking-widest text-white/70">
              {state.index + 1} / {count}
            </span>
            <div className="flex items-center gap-1">
              {autoMs !== null && (
                <button
                  type="button"
                  onClick={() => dispatch({ type: "togglePause" })}
                  className="rounded-full p-2 text-white active:bg-white/20"
                  aria-label={state.paused ? "Play" : "Pause"}
                >
                  {state.paused ? <Play className="h-5 w-5" /> : <Pause className="h-5 w-5" />}
                </button>
              )}
              <Link href={closeHref} className="rounded-full p-2 text-white active:bg-white/20" aria-label="Close">
                <X className="h-5 w-5" />
              </Link>
            </div>
          </div>
        </div>

        <div className="relative z-10 flex flex-1 items-center justify-center px-6 pb-10" aria-live="polite">
          <AnimatePresence mode="wait" initial={false} custom={direction}>
            <motion.div
              key={state.index}
              custom={direction}
              className="w-full max-w-md"
              variants={CONTENT_VARIANTS}
              initial={reduced ? false : "enter"}
              animate="center"
              exit={reduced ? undefined : "exit"}
              transition={{ duration: reduced ? 0 : 0.3 }}
            >
              <WrapSlideView slide={slide} reduced={reduced} imageHref={imageHref} onRestart={() => dispatch({ type: "goto", index: 0 })} />
            </motion.div>
          </AnimatePresence>
        </div>

        {showStartHint(state.index, leftCover) && <StartHint reduced={reduced} />}

        <style>{`@keyframes wrap-tick { from { width: 0% } to { width: 100% } }`}</style>
        <span className="sr-only">
          Slides move on every {Math.round(SLIDE_MS / 1000)} seconds. Use the arrow keys or swipe to move, and space to pause.
        </span>
      </div>
      <DeskArrow direction="next" hidden={atEnd} onClick={() => dispatch({ type: "next" })} />
    </div>
  );
}

/**
 * The cover's "how to move" hint: tap or swipe on phones, click or the arrow
 * key on wider screens. It nudges gently (still under reduced motion, where
 * slides don't advance by themselves) and goes once the member leaves the cover.
 */
function StartHint({ reduced }: { reduced: boolean }) {
  return (
    <div className="pointer-events-none absolute inset-x-0 bottom-6 z-10 flex justify-center" aria-hidden="true">
      <motion.span
        className="flex items-center gap-1 rounded-full bg-white/15 px-4 py-2 text-sm font-medium text-white"
        animate={reduced ? undefined : { x: [0, 6, 0] }}
        transition={reduced ? undefined : { duration: 1.4, repeat: Infinity, ease: "easeInOut" }}
      >
        <span className="sm:hidden">Tap or swipe to continue</span>
        <span className="hidden sm:inline">Click or press → to continue</span>
        <ChevronRight className="h-4 w-4" />
      </motion.span>
    </div>
  );
}

/** ‹ / › beside the card on wider screens (never on phones). Kept in place but invisible at the ends, so the card doesn't shift. */
function DeskArrow({ direction, hidden, onClick }: { direction: "prev" | "next"; hidden: boolean; onClick: () => void }) {
  const Icon = direction === "prev" ? ChevronLeft : ChevronRight;
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={hidden}
      aria-label={direction === "prev" ? "Previous slide" : "Next slide"}
      className={`hidden h-12 w-12 shrink-0 items-center justify-center rounded-full bg-white/10 text-white ring-1 ring-white/15 active:bg-white/25 sm:flex ${hidden ? "invisible" : ""}`}
    >
      <Icon className="h-6 w-6" />
    </button>
  );
}

// The colour layer: the new slide's background slides fully in over the old one, which eases back a little and dims.
const BACKGROUND_VARIANTS = {
  enter: (direction: 1 | -1) => ({ x: direction > 0 ? "100%" : "-100%" }),
  center: { x: "0%", opacity: 1 },
  exit: (direction: 1 | -1) => ({ x: direction > 0 ? "-25%" : "25%", opacity: 0.4 }),
};

// The slide's text follows the same direction.
const CONTENT_VARIANTS = {
  enter: (direction: 1 | -1) => ({ opacity: 0, x: direction > 0 ? 48 : -48 }),
  center: { opacity: 1, x: 0 },
  exit: (direction: 1 | -1) => ({ opacity: 0, x: direction > 0 ? -48 : 48 }),
};

/** Slow-drifting soft shapes behind the slides (not shown under reduced motion). */
function BackgroundShapes() {
  const shapes = [
    { className: "left-[-10%] top-[10%] h-64 w-64 bg-fuchsia-500/30", x: [0, 40, 0], y: [0, 30, 0], d: 14 },
    { className: "right-[-15%] top-[35%] h-80 w-80 bg-sky-400/25", x: [0, -30, 0], y: [0, 40, 0], d: 18 },
    { className: "bottom-[-10%] left-[20%] h-72 w-72 bg-amber-300/20", x: [0, 30, 0], y: [0, -30, 0], d: 16 },
  ];
  return (
    <div className="pointer-events-none absolute inset-0" aria-hidden="true">
      {shapes.map((s, i) => (
        <motion.div
          key={i}
          className={`absolute rounded-full blur-3xl ${s.className}`}
          animate={{ x: s.x, y: s.y }}
          transition={{ duration: s.d, repeat: Infinity, ease: "easeInOut" }}
        />
      ))}
    </div>
  );
}
