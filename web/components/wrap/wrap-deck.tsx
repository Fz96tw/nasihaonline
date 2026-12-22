"use client";

import { useCallback, useEffect, useReducer, useRef } from "react";
import Link from "next/link";
import { AnimatePresence, motion, useReducedMotion } from "framer-motion";
import { Pause, Play, X } from "lucide-react";
import {
  SLIDE_MS,
  autoAdvanceMs,
  deckReducer,
  keyAction,
  swipeIntent,
  tapDirection,
  type DeckAction,
  type DeckState,
  type WrapSlide,
} from "@/lib/wrap-slides";
import { WrapSlideView } from "./wrap-slide";

/**
 * Nasiha Wrap's story deck (PRD §4.21): full-screen slides on phones (a
 * centred 420px phone-shaped card on wider screens) with progress
 * ticks, a pause button, swipe (touch events, the approach PaneSlider uses
 * because it works in mobile Safari and Firefox as well as Chromium), tap
 * left/right and arrow keys. The current tick's CSS animation is the timer:
 * when it ends the deck moves on, and pausing pauses it where it is. Under
 * reduced motion there's no animation, so no auto-advance; the member moves
 * by hand and every number shows its final value at once. No hover styles
 * anywhere in the deck (they stall swipes in mobile Safari).
 */
export function WrapDeck({ slides, imageHref, closeHref }: { slides: WrapSlide[]; imageHref: string; closeHref: string }) {
  const reduced = useReducedMotion() ?? false;
  const count = slides.length;
  const [state, dispatch] = useReducer(
    (s: DeckState, a: DeckAction) => deckReducer(s, a, count),
    { index: 0, paused: false },
  );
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

  return (
    <div
      className="relative flex h-[100dvh] w-full touch-pan-y select-none flex-col overflow-hidden bg-gradient-to-br from-blue-950 via-indigo-900 to-violet-900 sm:h-[min(860px,calc(100dvh-3rem))] sm:w-[420px] sm:rounded-[2rem] sm:shadow-2xl sm:ring-1 sm:ring-white/10"
      onTouchStart={onTouchStart}
      onTouchEnd={onTouchEnd}
      onClick={onClick}
      role="region"
      aria-roledescription="slide deck"
      aria-label="Your Nasiha Wrap"
    >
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
        <AnimatePresence mode="wait" initial={false}>
          <motion.div
            key={state.index}
            className="w-full max-w-md"
            initial={reduced ? false : { opacity: 0, x: 40 }}
            animate={{ opacity: 1, x: 0 }}
            exit={reduced ? { opacity: 1 } : { opacity: 0, x: -40 }}
            transition={{ duration: reduced ? 0 : 0.35 }}
          >
            <WrapSlideView slide={slide} reduced={reduced} imageHref={imageHref} />
          </motion.div>
        </AnimatePresence>
      </div>

      <style>{`@keyframes wrap-tick { from { width: 0% } to { width: 100% } }`}</style>
      <span className="sr-only">
        Slides move on every {Math.round(SLIDE_MS / 1000)} seconds. Use the arrow keys or swipe to move, and space to pause.
      </span>
    </div>
  );
}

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
