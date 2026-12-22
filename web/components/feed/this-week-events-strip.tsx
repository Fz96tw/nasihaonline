"use client";

import Image from "next/image";
import Link from "next/link";
import { createContext, Fragment, useCallback, useContext, useEffect, useRef, useState, type Dispatch, type ReactNode, type SetStateAction } from "react";
import { flushSync } from "react-dom";
import { CalendarDays, ChevronLeft, ChevronRight, X } from "lucide-react";
import type { WeekStripEvent } from "@/lib/events";
import { PageDim } from "@/components/ui/page-dim";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { useHasMounted } from "@/lib/use-has-mounted";
import { cn } from "@/lib/utils";

// An event with no scheduled end counts as over this long after it starts —
// same assumption as the feed's date badge (FeedEventDateBadge).
const ASSUMED_DURATION_MS = 60 * 60_000;

/** Most chips the "Upcoming" tail (events after this week) shows. */
const MAX_LATER_EVENTS = 20;

/**
 * Shared by the strip and the pill, only one of which is ever in the DOM, so
 * a view transition morphs one into the other. Sizing/timing for the morph
 * lives in globals.css (::view-transition-*(this-week)).
 */
const VIEW_TRANSITION_NAME = "this-week";

/** Start of the viewer's local week (Monday 00:00), offset by `weeks`. */
function localMonday(now: Date, weeks = 0): Date {
  const daysSinceMonday = (now.getDay() + 6) % 7;
  return new Date(now.getFullYear(), now.getMonth(), now.getDate() - daysSinceMonday + weeks * 7);
}

function isSameLocalDay(a: Date, b: Date): boolean {
  return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
}

/**
 * Runs a state update inside a view transition when the browser supports one
 * and the viewer hasn't asked for reduced motion; otherwise applies it
 * straight away — same end state either way. flushSync so React commits the
 * DOM change inside the transition's update callback, which is what the
 * browser snapshots as the "after" state.
 */
function withViewTransition(update: () => void) {
  const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  if (reduceMotion || typeof document.startViewTransition !== "function") {
    update();
    return;
  }
  document.startViewTransition(() => flushSync(update));
}

type WeekStripState = {
  /**
   * This week's events (in the viewer's own zone), then upcoming ones after
   * it — empty until mount. The first `weekCount` are this week's.
   */
  stripEvents: WeekStripEvent[];
  weekCount: number;
  hasMounted: boolean;
  now: Date;
  dismissed: boolean;
  dismiss: () => void;
  restore: () => void;
};

const WeekStripContext = createContext<WeekStripState | null>(null);

/**
 * What's New's events strip ("This week" / "Upcoming") state, shared by the strip under the filter
 * pills (ThisWeekEventsStrip) and the pill it collapses into at the end of
 * the pill row (ThisWeekPill).
 *
 * The × sets a cookie that expires at the viewer's next local Monday 00:00;
 * the page reads it to pass `initialDismissed`, so after a reload the pill is
 * server-rendered in the strip's place — no flash, no replayed animation.
 * Tapping the pill deletes the cookie and brings the strip back. Both
 * directions morph via a view transition (withViewTransition above).
 *
 * Which events fall in "this week", and their live/over state, depend on the
 * viewer's timezone and clock, so they're only computed after mount.
 */
export function WeekStripProvider({
  events,
  cookieName,
  initialDismissed,
  children,
}: {
  events: WeekStripEvent[];
  cookieName: string;
  initialDismissed: boolean;
  children: ReactNode;
}) {
  const hasMounted = useHasMounted();
  const [now, setNow] = useState(() => new Date());
  // The cookie itself is the source of truth once in the browser:
  // back/forward navigation (and any Router Cache hit) replays the RSC
  // payload rendered *before* the × was clicked, so `initialDismissed` can
  // be stale. On a fresh server render the two agree, so hydration matches.
  const [dismissed, setDismissed] = useState(() =>
    typeof document === "undefined"
      ? initialDismissed
      : document.cookie.split("; ").some((pair) => pair === `${cookieName}=1`),
  );

  useEffect(() => {
    const timer = setInterval(() => setNow(new Date()), 60_000);
    return () => clearInterval(timer);
  }, []);

  const weekStart = localMonday(now);
  const weekEnd = localMonday(now, 1);
  const weekEvents: WeekStripEvent[] = [];
  const laterEvents: WeekStripEvent[] = [];
  if (hasMounted) {
    // After this week, one (the next) occurrence per series, so a daily or
    // weekly series doesn't crowd out everything else.
    const laterSeries = new Set<string>();
    for (const event of events) {
      const start = new Date(event.startsAt);
      if (start < weekStart) continue;
      if (start < weekEnd) {
        weekEvents.push(event);
      } else if (laterEvents.length < MAX_LATER_EVENTS && !laterSeries.has(event.seriesId)) {
        laterSeries.add(event.seriesId);
        laterEvents.push(event);
      }
    }
  }
  const stripEvents = [...weekEvents, ...laterEvents];
  const weekCount = weekEvents.length;

  const dismiss = () => {
    document.cookie = `${cookieName}=1; path=/; expires=${weekEnd.toUTCString()}; samesite=lax`;
    withViewTransition(() => setDismissed(true));
  };
  const restore = () => {
    document.cookie = `${cookieName}=; path=/; max-age=0; samesite=lax`;
    withViewTransition(() => setDismissed(false));
  };

  return (
    <WeekStripContext.Provider value={{ stripEvents, weekCount, hasMounted, now, dismissed, dismiss, restore }}>
      {children}
    </WeekStripContext.Provider>
  );
}

function useWeekStrip(): WeekStripState | null {
  return useContext(WeekStripContext);
}

/**
 * The collapsed strip: a filter-row-style pill ("This week · N", or
 * "Upcoming · N" when nothing's left in this week) shown while the strip is
 * dismissed. Before mount the count isn't known yet (it depends on the
 * viewer's week), so the pill renders without it; it's hidden once mounted if
 * the strip would have nothing to show.
 */
export function ThisWeekPill() {
  const state = useWeekStrip();
  const buttonRef = useRef<HTMLButtonElement>(null);
  const wasDismissed = useRef(state?.dismissed ?? false);

  // Keyboard users who pressed × land on the pill that replaced the strip.
  useEffect(() => {
    if (state?.dismissed && !wasDismissed.current) buttonRef.current?.focus();
    wasDismissed.current = state?.dismissed ?? false;
  }, [state?.dismissed]);

  if (!state || !state.dismissed) return null;
  if (state.hasMounted && state.stripEvents.length === 0) return null;
  // Before mount, assume this week (the common case) — corrected on mount.
  const onlyLater = state.hasMounted && state.weekCount === 0;
  const count = onlyLater ? state.stripEvents.length : state.weekCount;
  return (
    <button
      ref={buttonRef}
      type="button"
      onClick={state.restore}
      title={onlyLater ? "Show upcoming events" : "Show this week's events"}
      style={{ viewTransitionName: VIEW_TRANSITION_NAME }}
      className="flex items-center gap-1.5 rounded-full border border-primary/40 bg-primary/5 px-2.5 py-0.5 text-[13px] font-medium text-primary sm:px-3 sm:py-1 sm:text-sm transition-colors hover:bg-primary/10"
    >
      <CalendarDays className="h-3.5 w-3.5" aria-hidden="true" />
      {onlyLater ? "Upcoming" : "This week"}
      {state.hasMounted && <span aria-label={`${count} events`}>· {count}</span>}
    </button>
  );
}

/**
 * What's New's events strip: this week's events (Monday–Sunday in the
 * viewer's own timezone) as small chips, earliest first, so an event
 * published weeks ago is still findable the week it happens, then the
 * upcoming events after this week in the same row, past a thin divider.
 * The heading reads "Happening this week" and switches to "Upcoming events" once the row is
 * scrolled into the later events (or when there's nothing this week). Events
 * already over stay, tagged "Ended", so the strip covers what happened
 * this week too. Deliberately static — no auto-scroll: one row that scrolls sideways by
 * swipe/trackpad (data-no-swipe keeps that from flipping the All/Following
 * panes), with arrow buttons on wider screens when it overflows. On load the
 * row starts at the first event that isn't over yet, so earlier days' done
 * events sit off to the left instead of taking the first slots.
 *
 * Before mount the frame renders at its final height with no chips, so the
 * feed doesn't shift down when they fill in.
 */
export function ThisWeekEventsStrip() {
  const state = useWeekStrip();
  const hasMounted = state?.hasMounted ?? false;
  const rowRef = useRef<HTMLUListElement>(null);
  const sectionRef = useRef<HTMLElement>(null);
  const wasDismissed = useRef(state?.dismissed ?? false);
  const [canScroll, setCanScroll] = useState({ left: false, right: false });
  const [scrolledIntoLater, setScrolledIntoLater] = useState(false);
  // The one chip whose details card is open — held here, not per chip, so
  // opening one card always closes any other.
  const [openChipId, setOpenChipId] = useState<string | null>(null);
  // When the row last scrolled — hover previews hold off while it's moving,
  // so a trackpad swipe across the strip doesn't flash a card per chip.
  const lastRowScrollAt = useRef(0);
  const rowScrolledRecently = useCallback(
    () => performance.now() - lastRowScrollAt.current < SCROLL_QUIET_MS,
    [],
  );

  const updateCanScroll = useCallback(() => {
    const row = rowRef.current;
    if (!row) return;
    const left = row.scrollLeft > 1;
    const right = row.scrollLeft + row.clientWidth < row.scrollWidth - 1;
    setCanScroll({ left, right });
    // "Upcoming" once the first chip in view is a later one (past its
    // midpoint), or — when the row is too short to scroll that far — once
    // it's been scrolled all the way to the end with later chips in view.
    const firstLater = row.querySelector<HTMLElement>("[data-later]");
    if (!firstLater) {
      setScrolledIntoLater(false);
      return;
    }
    const laterStart = firstLater.offsetLeft - row.offsetLeft;
    const viewStart = row.scrollLeft + parseFloat(getComputedStyle(row).scrollPaddingLeft || "0");
    setScrolledIntoLater(
      laterStart <= viewStart + firstLater.offsetWidth / 2 ||
        (left && !right && laterStart < row.scrollLeft + row.clientWidth),
    );
  }, []);

  // Once the chips exist, jump (no animation) to the first one not yet over —
  // on first load and again each time the strip is restored from the pill.
  const visible = !!state && !state.dismissed;
  useEffect(() => {
    const row = rowRef.current;
    if (!hasMounted || !visible || !row) return;
    const first = row.querySelector<HTMLElement>("[data-upcoming]");
    // Leaves the scroll-padding gap so the previous (done) chip peeks
    // out under the left fade, hinting there's more that way.
    if (first) row.scrollLeft = first.offsetLeft - row.offsetLeft - parseFloat(getComputedStyle(row).scrollPaddingLeft || "0");
    updateCanScroll();
    window.addEventListener("resize", updateCanScroll);
    return () => window.removeEventListener("resize", updateCanScroll);
  }, [hasMounted, visible, updateCanScroll]);

  useTouchScrollFallback(rowRef, hasMounted && visible);

  // Restored from the pill: move focus to the strip it brought back.
  useEffect(() => {
    if (visible && wasDismissed.current) sectionRef.current?.focus();
    wasDismissed.current = !visible;
  }, [visible]);

  if (!state || state.dismissed) return null;
  const { stripEvents, weekCount, now, dismiss } = state;
  if (hasMounted && stripEvents.length === 0) return null;
  const showingLater = hasMounted && (weekCount === 0 || scrolledIntoLater);
  const heading = showingLater ? "Upcoming events" : "Happening this week";

  return (
    <section
      ref={sectionRef}
      tabIndex={-1}
      aria-label={showingLater ? "Upcoming events" : "This week's events"}
      style={{ viewTransitionName: VIEW_TRANSITION_NAME }}
      className="rounded-[10px] border bg-card px-3 py-2.5 shadow-sm outline-none"
    >
      {/* One scrim for the whole strip, keyed on "any card open", so moving
          from chip to chip doesn't blink it off and on. */}
      <PageDim show={openChipId !== null} />
      <div className="mb-2 flex items-center justify-between gap-2">
        <h2 className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
          <CalendarDays className="h-3.5 w-3.5" aria-hidden="true" />
          {heading}
        </h2>
        <div className="flex items-center gap-1">
          <Link href="/calendar" className="rounded px-1.5 py-0.5 text-xs font-medium text-primary hover:underline">
            Events Calendar →
          </Link>
          <button
            type="button"
            onClick={dismiss}
            aria-label="Collapse the events strip into the filter row"
            title="Collapse"
            className="rounded p-1 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
          >
            <X className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        </div>
      </div>
      <div className="relative">
        <ul
          ref={rowRef}
          data-no-swipe
          onScroll={() => {
            lastRowScrollAt.current = performance.now();
            updateCanScroll();
          }}
          className="-mx-1 flex min-h-[52px] scroll-px-8 gap-2 overflow-x-auto px-1 sm:scroll-px-11 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
        >
          {stripEvents.map((event, index) => (
            <Fragment key={event.id}>
              {index === weekCount && index > 0 && (
                <li className="my-1 w-px shrink-0 self-stretch bg-border" aria-hidden="true" />
              )}
              <WeekChip
                event={event}
                now={now}
                later={index >= weekCount}
                open={openChipId === event.id}
                setOpenChipId={setOpenChipId}
                anyCardOpen={openChipId !== null}
                rowScrolledRecently={rowScrolledRecently}
              />
            </Fragment>
          ))}
          {/* Trailing space so, scrolled to the end, the last chip sits fully
              clear of the right edge fade (w-6 / sm:w-12, with the row's
              gap-2) instead of half under it. The row deliberately has no
              scroll-snap: adding a snap-end here coincided with Firefox and
              Safari on phones refusing leftward finger swipes, and snapping
              can also pull the row back short of its end. */}
          <li className="w-4 shrink-0 sm:w-10" aria-hidden="true" />
        </ul>
        {canScroll.left && <ScrollButton direction="left" onClick={() => scrollRow(rowRef.current, -1)} />}
        {canScroll.right && <ScrollButton direction="right" onClick={() => scrollRow(rowRef.current, 1)} />}
      </div>
    </section>
  );
}

/** Sideways travel before a touch counts as a sideways drag (the fallback waits for twice this before taking over). */
const FALLBACK_DRAG_PX = 16;
/** Per-16ms decay of the fling after a fallback drag (lower stops sooner). */
const FLING_DECAY = 0.95;

/**
 * Scrolls the row from touch events when the browser doesn't. In iOS WebKit
 * (Safari, DuckDuckGo) a finger swipe starting on a chip's body would at
 * times — typically after the page had been scrolled vertically — not scroll
 * the row at all, while one starting on the banner chip's date badge always
 * did. CSS changes didn't cure it (translateZ on the chip made it worse), so
 * this drives scrollLeft itself, with a fling on release, whenever the row
 * hasn't moved natively by the time the finger has travelled sideways
 * 2 × FALLBACK_DRAG_PX. Where native scrolling works it moves the row first, a
 * scroll the fallback didn't cause, and the fallback stays out of it.
 * Listeners are passive, so they never block the browser's own handling.
 */
function useTouchScrollFallback(rowRef: React.RefObject<HTMLElement>, enabled: boolean) {
  useEffect(() => {
    const row = rowRef.current;
    if (!enabled || !row) return;

    type Drag = { x: number; y: number; startLeft: number; axis: "x" | "y" | null; native: boolean; driving: boolean; lastX: number; lastT: number; velocity: number };
    let drag: Drag | null = null;
    // scrollLeft the fallback last set, to tell its own scroll events from the browser's.
    let expectedLeft: number | null = null;
    let fling = 0;

    const stopFling = () => {
      cancelAnimationFrame(fling);
      fling = 0;
      expectedLeft = null;
    };
    const setLeft = (left: number) => {
      row.scrollLeft = left;
      expectedLeft = row.scrollLeft;
    };

    const onScroll = () => {
      if (expectedLeft !== null && Math.abs(row.scrollLeft - expectedLeft) <= 1) return;
      expectedLeft = null;
      if (drag) drag.native = true;
    };
    const onTouchStart = (e: TouchEvent) => {
      stopFling();
      const t = e.touches[0];
      drag =
        e.touches.length === 1
          ? { x: t.clientX, y: t.clientY, startLeft: row.scrollLeft, axis: null, native: false, driving: false, lastX: t.clientX, lastT: e.timeStamp, velocity: 0 }
          : null;
    };
    const onTouchMove = (e: TouchEvent) => {
      if (!drag || e.touches.length !== 1) return;
      const t = e.touches[0];
      const dx = t.clientX - drag.x;
      const dy = t.clientY - drag.y;
      if (!drag.axis) {
        if (Math.abs(dx) < FALLBACK_DRAG_PX && Math.abs(dy) < FALLBACK_DRAG_PX) return;
        drag.axis = Math.abs(dx) > Math.abs(dy) ? "x" : "y";
      }
      if (drag.axis !== "x") return;
      if (!drag.driving && Math.abs(row.scrollLeft - drag.startLeft) > 1) drag.native = true;
      if (drag.native) {
        drag.driving = false;
        return;
      }
      // Give native scrolling a little longer to show itself before taking over.
      if (!drag.driving && Math.abs(dx) < 2 * FALLBACK_DRAG_PX) return;
      drag.driving = true;
      setLeft(drag.startLeft - dx);
      const dt = e.timeStamp - drag.lastT;
      if (dt > 0) drag.velocity = 0.8 * ((t.clientX - drag.lastX) / dt) + 0.2 * drag.velocity;
      drag.lastX = t.clientX;
      drag.lastT = e.timeStamp;
    };
    const onTouchEnd = (e: TouchEvent) => {
      const ended = drag;
      drag = null;
      if (!ended?.driving || ended.native) return;
      // A pause before lifting the finger means no fling.
      let velocity = e.timeStamp - ended.lastT > 100 ? 0 : -ended.velocity; // px/ms, in scrollLeft's direction
      let last = performance.now();
      const step = (now: number) => {
        const dt = now - last;
        last = now;
        const before = row.scrollLeft;
        setLeft(before + velocity * dt);
        velocity *= Math.pow(FLING_DECAY, dt / 16);
        // Stop once slow, or at either end (scrollLeft clamps, so it didn't move).
        if (Math.abs(velocity) < 0.02 || Math.abs(row.scrollLeft - before) < 0.5) {
          fling = 0;
          return;
        }
        fling = requestAnimationFrame(step);
      };
      if (Math.abs(velocity) >= 0.02) fling = requestAnimationFrame(step);
    };

    row.addEventListener("scroll", onScroll, { passive: true });
    row.addEventListener("touchstart", onTouchStart, { passive: true });
    row.addEventListener("touchmove", onTouchMove, { passive: true });
    row.addEventListener("touchend", onTouchEnd, { passive: true });
    row.addEventListener("touchcancel", onTouchEnd, { passive: true });
    return () => {
      stopFling();
      row.removeEventListener("scroll", onScroll);
      row.removeEventListener("touchstart", onTouchStart);
      row.removeEventListener("touchmove", onTouchMove);
      row.removeEventListener("touchend", onTouchEnd);
      row.removeEventListener("touchcancel", onTouchEnd);
    };
  }, [rowRef, enabled]);
}

function scrollRow(row: HTMLUListElement | null, direction: 1 | -1) {
  if (row) row.scrollBy({ left: direction * row.clientWidth * 0.8, behavior: "smooth" });
}

/** Desktop-only edge arrow (phones swipe), over a fade so a cut-off chip reads as "more this way". */
function ScrollButton({ direction, onClick }: { direction: "left" | "right"; onClick: () => void }) {
  const Icon = direction === "left" ? ChevronLeft : ChevronRight;
  return (
    <div
      className={cn(
        "pointer-events-none absolute inset-y-0 flex w-6 items-center sm:w-12 from-card via-card/90 to-transparent",
        // -left-1/-right-1 match the row's -mx-1, so the fade reaches the
        // scroller's real clip edge instead of leaving a 4px sliver of chip.
        direction === "left" ? "-left-1 justify-start bg-gradient-to-r" : "-right-1 justify-end bg-gradient-to-l",
      )}
    >
      <button
        type="button"
        onClick={onClick}
        aria-label={direction === "left" ? "Earlier events" : "Later events"}
        className="pointer-events-auto hidden h-7 w-7 items-center justify-center rounded-full border bg-background shadow-sm transition-colors hover:bg-accent sm:flex"
      >
        <Icon className="h-4 w-4" aria-hidden="true" />
      </button>
    </div>
  );
}

/** How long a hover-opened card waits before closing, so the mouse can cross the gap onto it. */
const HOVER_CLOSE_DELAY_MS = 150;
/** How long the mouse has to rest on a chip before its card opens (unless another card is already open). */
const HOVER_OPEN_DELAY_MS = 500;
/** How long after the strip row last scrolled before a hover can open a card. */
const SCROLL_QUIET_MS = 300;

/**
 * One event in the strip. With a banner, the banner fills the chip behind a
 * dark gradient (white text, frosted date badge); finished events keep
 * their colour and get a small "Ended" tag in the corner. Without one, a plain bordered chip — no stock fallback, so a
 * banner actually marks an event that has its own artwork. Same size either
 * way. The banner goes through next/image at chip width and loads lazily, so
 * a full-size upload is never sent for a 200px chip.
 *
 * The chip is a link to the event page. With a mouse, hovering previews a
 * details card (ChipDetails), which stays open while the pointer moves onto
 * it, and a click goes straight to the event page. A tap (touch has no
 * hover) or Enter opens the card instead, pinned until a tap outside, Escape,
 * or a scroll of the page or strip row; its "Details →" link goes to the
 * event page. Only one card is open at a time (the strip holds which). The
 * card is a Radix popover, portalled out of the row's overflow-x scroller.
 */
function WeekChip({
  event,
  now,
  later,
  open,
  setOpenChipId,
  anyCardOpen,
  rowScrolledRecently,
}: {
  event: WeekStripEvent;
  now: Date;
  later: boolean;
  open: boolean;
  setOpenChipId: Dispatch<SetStateAction<string | null>>;
  anyCardOpen: boolean;
  rowScrolledRecently: () => boolean;
}) {
  const start = new Date(event.startsAt);
  const end = event.endsAt ? new Date(event.endsAt) : new Date(start.getTime() + ASSUMED_DURATION_MS);
  const over = event.meetingEnded || now >= end;
  const live = !over && now >= start;
  const today = isSameLocalDay(start, now);
  const weekday = start.toLocaleDateString(undefined, { weekday: "short" });
  // After this week the weekday alone is ambiguous, so the badge shows the month.
  const badgeLabel = later ? start.toLocaleDateString(undefined, { month: "short" }) : weekday;
  const time = start.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
  const banner = event.imageUrl;

  // Opened by a tap or keypress (stays until dismissed) rather than a mouse hover preview.
  const pinned = useRef(false);
  const closeTimer = useRef<number>();
  // pointerType of the press that's about to become a click — "" for a
  // keyboard-initiated click, which fires no pointerdown.
  const pressPointerType = useRef("");
  const chipRef = useRef<HTMLAnchorElement>(null);
  const cardRef = useRef<HTMLDivElement>(null);
  const openTimer = useRef<number>();
  useEffect(
    () => () => {
      window.clearTimeout(closeTimer.current);
      window.clearTimeout(openTimer.current);
    },
    [],
  );

  const cancelPendingOpen = () => {
    window.clearTimeout(openTimer.current);
    openTimer.current = undefined;
  };
  const openCard = (pin: boolean) => {
    window.clearTimeout(closeTimer.current);
    cancelPendingOpen();
    pinned.current = pin;
    setOpenChipId(event.id);
  };
  // Only closes this chip's card — a late hover-close timer mustn't shut a
  // card another chip has since opened.
  const closeCard = useCallback(() => {
    window.clearTimeout(closeTimer.current);
    pinned.current = false;
    setOpenChipId((current) => (current === event.id ? null : current));
  }, [event.id, setOpenChipId]);

  // Scrolling the page or the strip row closes the card. Other scrollers —
  // e.g. the auto-sliding "From the web" carousel — don't contain the chip,
  // so they leave it open.
  useEffect(() => {
    if (!open) return;
    const onScroll = (e: Event) => {
      const target = e.target;
      if (target === document || (target instanceof Node && target.contains(chipRef.current))) closeCard();
    };
    // A touch anywhere outside the chip and its card closes it straight away,
    // so starting a swipe of the strip (or the page) dismisses it even where
    // the browser is slow to report the scroll (iOS Safari during momentum
    // scrolling). Radix's own outside-dismiss deliberately waits for a click
    // on touch screens, which a swipe never produces. Mouse presses are left
    // to Radix.
    const onPointerDown = (e: PointerEvent) => {
      if (e.pointerType === "mouse") return;
      const target = e.target;
      if (target instanceof Node && (chipRef.current?.contains(target) || cardRef.current?.contains(target))) return;
      closeCard();
    };
    window.addEventListener("scroll", onScroll, { capture: true, passive: true });
    window.addEventListener("pointerdown", onPointerDown, { capture: true });
    return () => {
      window.removeEventListener("scroll", onScroll, { capture: true });
      window.removeEventListener("pointerdown", onPointerDown, { capture: true });
    };
  }, [open, closeCard]);

  // Hover intent: the mouse has to rest on the chip for HOVER_OPEN_DELAY_MS,
  // and the row must have been still for SCROLL_QUIET_MS, before the card
  // opens — re-checked when the timer fires, since a trackpad scroll slides
  // chips under a stationary pointer. Once some card is open, moving to
  // another chip switches straight away.
  const tryHoverOpen = () => {
    openTimer.current = undefined;
    if (!chipRef.current?.matches(":hover")) return;
    if (rowScrolledRecently()) openTimer.current = window.setTimeout(tryHoverOpen, SCROLL_QUIET_MS);
    else openCard(false);
  };
  const hoverOpen = (e: React.PointerEvent) => {
    if (e.pointerType !== "mouse" || open) return;
    window.clearTimeout(closeTimer.current);
    if (anyCardOpen && !rowScrolledRecently()) openCard(false);
    else if (openTimer.current === undefined) openTimer.current = window.setTimeout(tryHoverOpen, HOVER_OPEN_DELAY_MS);
  };
  // The pointer moving onto the open card itself keeps it open.
  const keepOpen = (e: React.PointerEvent) => {
    if (e.pointerType === "mouse") window.clearTimeout(closeTimer.current);
  };
  const hoverClose = (e: React.PointerEvent) => {
    if (e.pointerType !== "mouse") return;
    cancelPendingOpen();
    if (pinned.current) return;
    window.clearTimeout(closeTimer.current);
    closeTimer.current = window.setTimeout(closeCard, HOVER_CLOSE_DELAY_MS);
  };
  // A mouse click is a plain link click to the event page (so ⌘/ctrl-click
  // and middle-click still open a tab). A tap or Enter opens the card
  // instead — touch has no hover to preview it — or closes it if it's
  // already pinned open. preventDefault stops both the navigation and
  // Radix's own toggle.
  const onChipClick = (e: React.MouseEvent) => {
    const pointerType = pressPointerType.current;
    pressPointerType.current = "";
    if (pointerType === "mouse") {
      closeCard();
      return;
    }
    e.preventDefault();
    if (open && pinned.current) closeCard();
    else openCard(true);
  };
  // Radix closing it (outside click, Escape).
  const onOpenChange = (next: boolean) => {
    if (!next) closeCard();
  };

  return (
    <li
      className="relative shrink-0"
      data-upcoming={over ? undefined : ""}
      data-later={later ? "" : undefined}
    >
      <Popover open={open} onOpenChange={onOpenChange}>
        <PopoverTrigger asChild>
          {/* Hover effects are mouse-only ([@media(hover:hover)]) and the chip
              isn't draggable: on phones, a touch otherwise "hovers" the chip
              (zooming its banner mid-gesture) and a drag starting on a
              link/image can be taken as dragging it rather than scrolling
              the row — both suspected of stalling finger swipes on the strip
              in Safari and Firefox. */}
          <Link
            ref={chipRef}
            href={event.href}
            draggable={false}
            onPointerDown={(e) => (pressPointerType.current = e.pointerType)}
            onClick={onChipClick}
            onPointerEnter={hoverOpen}
            onPointerMove={hoverOpen}
            onPointerLeave={hoverClose}
            className={cn(
              "group relative flex w-[200px] select-none items-center gap-2 overflow-hidden rounded-lg border px-2 py-1.5 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
              banner ? "border-transparent text-white" : "[@media(hover:hover)]:hover:bg-accent/50",
              open && !banner && "bg-accent/50",
            )}
          >
            {banner && (
              <>
                <Image
                  src={banner}
                  alt=""
                  fill
                  sizes="200px"
                  draggable={false}
                  className="object-cover transition-transform duration-300 [@media(hover:hover)]:group-hover:scale-105"
                />
                <span
                  className="absolute inset-0 bg-gradient-to-r from-black/65 via-black/35 to-black/5 transition-colors [@media(hover:hover)]:group-hover:from-black/55"
                  aria-hidden="true"
                />
              </>
            )}
            <span
              className={cn(
                "relative flex w-9 shrink-0 flex-col items-center rounded-md py-1 leading-none",
                banner
                  ? today && !over
                    ? "bg-primary text-primary-foreground"
                    : "bg-white/20 text-white ring-1 ring-inset ring-white/30 backdrop-blur-sm"
                  : over
                    ? "bg-muted text-muted-foreground"
                    : today
                      ? "bg-primary text-primary-foreground"
                      : "bg-primary/10 text-primary",
              )}
              aria-hidden="true"
            >
              <span className="text-[10px] font-semibold uppercase">{badgeLabel}</span>
              <span className="text-base font-bold">{start.getDate()}</span>
            </span>
            <span className="relative min-w-0">
              <span className="sr-only">
                {start.toLocaleDateString(undefined, { weekday: "long", month: "long", day: "numeric" })},{" "}
              </span>
              <span
                className={cn(
                  "flex items-center gap-1 text-xs",
                  banner ? "text-white/90 [text-shadow:0_1px_2px_rgba(0,0,0,0.7)]" : "text-muted-foreground",
                )}
              >
                {over ? (
                  <span>
                    {today ? "Today" : weekday} · {time}
                  </span>
                ) : live ? (
                  <>
                    <span className={cn("h-1.5 w-1.5 rounded-full", banner ? "bg-green-400" : "bg-green-600")} aria-hidden="true" />
                    <span className={cn("font-medium", banner ? "text-green-300" : "text-green-700")}>Live now</span>
                  </>
                ) : (
                  <span>
                    {today ? "Today" : weekday} · {time}
                  </span>
                )}
              </span>
              <span
                className={cn("block truncate text-sm font-medium", banner && "[text-shadow:0_1px_3px_rgba(0,0,0,0.8)]")}
              >
                {event.title}
              </span>
            </span>
            {over && (
              <span
                className={cn(
                  "absolute right-1 top-1 rounded-full px-1.5 py-px text-[10px] font-semibold uppercase leading-4 tracking-wide",
                  banner ? "bg-black/60 text-white backdrop-blur-sm" : "bg-muted text-muted-foreground",
                )}
              >
                Ended
              </span>
            )}
          </Link>
        </PopoverTrigger>
        <PopoverContent
          ref={cardRef}
          align="start"
          sideOffset={6}
          collisionPadding={8}
          hideWhenDetached
          onPointerEnter={keepOpen}
          onPointerLeave={hoverClose}
          // A hover preview mustn't pull focus off whatever the mouse user was
          // doing; a pinned card takes focus so keyboard users land on its link.
          onOpenAutoFocus={(e) => !pinned.current && e.preventDefault()}
          onCloseAutoFocus={(e) => e.preventDefault()}
          // z-[60]: above the strip's PageDim scrim (z-50).
          className="z-[60] w-[280px] max-w-[calc(100vw-16px)] px-3 py-2"
        >
          <ChipDetails event={event} />
        </PopoverContent>
      </Popover>
    </li>
  );
}

/** The chip's card: full date and time, title, subtitle, host, co-hosts, and the link to the event page. */
function ChipDetails({ event }: { event: WeekStripEvent }) {
  const start = new Date(event.startsAt);
  const when = `${start.toLocaleDateString(undefined, { weekday: "long", month: "long", day: "numeric" })} · ${start.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" })}`;

  return (
    <>
      <p className="text-xs text-muted-foreground">{when}</p>
      <p className="mt-0.5 text-sm font-semibold leading-snug">{event.title}</p>
      {event.subtitle && <p className="text-xs leading-snug text-muted-foreground">{event.subtitle}</p>}
      {(event.hostName || event.coHostNames.length > 0) && (
        <dl className="mt-1.5 space-y-0.5 border-t pt-1.5 text-xs">
          {event.hostName && (
            <div className="flex gap-1">
              <dt className="text-muted-foreground">Host:</dt>
              <dd className="font-medium">{event.hostName}</dd>
            </div>
          )}
          {event.coHostNames.length > 0 && (
            <div className="flex gap-1">
              <dt className="shrink-0 text-muted-foreground">{event.coHostNames.length > 1 ? "Co-hosts:" : "Co-host:"}</dt>
              <dd className="font-medium">{event.coHostNames.join(", ")}</dd>
            </div>
          )}
        </dl>
      )}
      <div className="mt-2 flex justify-end">
        <Link href={event.href} className="rounded text-xs font-medium text-primary hover:underline">
          Details →
        </Link>
      </div>
    </>
  );
}
