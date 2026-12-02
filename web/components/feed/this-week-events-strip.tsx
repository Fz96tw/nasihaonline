"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { CalendarDays, Check, ChevronLeft, ChevronRight, X } from "lucide-react";
import type { WeekStripEvent } from "@/lib/events";
import { useHasMounted } from "@/lib/use-has-mounted";
import { cn } from "@/lib/utils";

// An event with no scheduled end counts as over this long after it starts —
// same assumption as the feed's date badge (FeedEventDateBadge).
const ASSUMED_DURATION_MS = 60 * 60_000;

/** Start of the viewer's local week (Monday 00:00), offset by `weeks`. */
function localMonday(now: Date, weeks = 0): Date {
  const daysSinceMonday = (now.getDay() + 6) % 7;
  return new Date(now.getFullYear(), now.getMonth(), now.getDate() - daysSinceMonday + weeks * 7);
}

function isSameLocalDay(a: Date, b: Date): boolean {
  return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
}

/**
 * What's New's "This week" strip: this week's events (Monday–Sunday in the
 * viewer's own timezone) as small chips, earliest first, so an event
 * published weeks ago is still findable the week it happens. Events already
 * over stay, muted with a check, so the strip covers what happened this week
 * too. Deliberately static — no auto-scroll: one row that scrolls sideways by
 * swipe/trackpad (data-no-swipe keeps that from flipping the All/Following
 * panes), with arrow buttons on wider screens when it overflows. On load the
 * row starts at the first event that isn't over yet, so earlier days' done
 * events sit off to the left instead of taking the first slots.
 *
 * The × hides it until next Monday via a cookie that expires then (local
 * time); the page skips rendering the strip while that cookie exists, so a
 * dismissed strip never flashes on load.
 *
 * Which events fall in "this week", and their live/over state, depend on the
 * viewer's timezone and clock, so the chips only fill in after mount; the
 * frame renders at its final height first so the feed doesn't shift down.
 */
export function ThisWeekEventsStrip({ events, cookieName }: { events: WeekStripEvent[]; cookieName: string }) {
  const hasMounted = useHasMounted();
  const [now, setNow] = useState(() => new Date());
  const [dismissed, setDismissed] = useState(false);
  const rowRef = useRef<HTMLUListElement>(null);
  const [canScroll, setCanScroll] = useState({ left: false, right: false });

  useEffect(() => {
    const timer = setInterval(() => setNow(new Date()), 60_000);
    return () => clearInterval(timer);
  }, []);

  const updateCanScroll = useCallback(() => {
    const row = rowRef.current;
    if (!row) return;
    setCanScroll({ left: row.scrollLeft > 1, right: row.scrollLeft + row.clientWidth < row.scrollWidth - 1 });
  }, []);

  // Once the chips exist, jump (no animation) to the first one not yet over.
  useEffect(() => {
    const row = rowRef.current;
    if (!hasMounted || !row) return;
    const first = row.querySelector<HTMLElement>("[data-upcoming]");
    // Leaves the scroll-padding gap so the previous (done) chip peeks
    // out under the left fade, hinting there's more that way.
    if (first) row.scrollLeft = first.offsetLeft - row.offsetLeft - parseFloat(getComputedStyle(row).scrollPaddingLeft || "0");
    updateCanScroll();
    window.addEventListener("resize", updateCanScroll);
    return () => window.removeEventListener("resize", updateCanScroll);
  }, [hasMounted, updateCanScroll]);

  if (dismissed) return null;

  const weekStart = localMonday(now);
  const weekEnd = localMonday(now, 1);
  const weekEvents = hasMounted
    ? events.filter((event) => {
        const start = new Date(event.startsAt);
        return start >= weekStart && start < weekEnd;
      })
    : [];
  if (hasMounted && weekEvents.length === 0) return null;

  const dismiss = () => {
    document.cookie = `${cookieName}=1; path=/; expires=${weekEnd.toUTCString()}; samesite=lax`;
    setDismissed(true);
  };

  return (
    <section aria-label="This week's events" className="rounded-[10px] border bg-card px-3 py-2.5 shadow-sm">
      <div className="mb-2 flex items-center justify-between gap-2">
        <h2 className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
          <CalendarDays className="h-3.5 w-3.5" aria-hidden="true" />
          This week
        </h2>
        <div className="flex items-center gap-1">
          <Link href="/calendar" className="rounded px-1.5 py-0.5 text-xs font-medium text-primary hover:underline">
            Events Calendar →
          </Link>
          <button
            type="button"
            onClick={dismiss}
            aria-label="Hide this week's events until next week"
            title="Hide until next week"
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
          onScroll={updateCanScroll}
          className="-mx-1 flex min-h-[52px] snap-x scroll-px-8 gap-2 overflow-x-auto px-1 sm:scroll-px-11 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
        >
          {weekEvents.map((event) => (
            <WeekChip key={event.id} event={event} now={now} />
          ))}
        </ul>
        {canScroll.left && <ScrollButton direction="left" onClick={() => scrollRow(rowRef.current, -1)} />}
        {canScroll.right && <ScrollButton direction="right" onClick={() => scrollRow(rowRef.current, 1)} />}
      </div>
    </section>
  );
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
        direction === "left" ? "left-0 justify-start bg-gradient-to-r" : "right-0 justify-end bg-gradient-to-l",
      )}
    >
      <button
        type="button"
        onClick={onClick}
        aria-label={direction === "left" ? "Earlier this week" : "Later this week"}
        className="pointer-events-auto hidden h-7 w-7 items-center justify-center rounded-full border bg-background shadow-sm transition-colors hover:bg-accent sm:flex"
      >
        <Icon className="h-4 w-4" aria-hidden="true" />
      </button>
    </div>
  );
}

function WeekChip({ event, now }: { event: WeekStripEvent; now: Date }) {
  const start = new Date(event.startsAt);
  const end = event.endsAt ? new Date(event.endsAt) : new Date(start.getTime() + ASSUMED_DURATION_MS);
  const over = event.meetingEnded || now >= end;
  const live = !over && now >= start;
  const today = isSameLocalDay(start, now);
  const weekday = start.toLocaleDateString(undefined, { weekday: "short" });
  const time = start.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });

  return (
    <li className="relative shrink-0 snap-start" data-upcoming={over ? undefined : ""}>
      <Link
        href={event.href}
        className={cn(
          "flex w-[200px] items-center gap-2 rounded-lg border px-2 py-1.5 transition-colors hover:bg-accent/50",
          over && "opacity-60",
        )}
      >
        <span
          className={cn(
            "flex w-9 shrink-0 flex-col items-center rounded-md py-1 leading-none",
            over
              ? "bg-muted text-muted-foreground"
              : today
                ? "bg-primary text-primary-foreground"
                : "bg-primary/10 text-primary",
          )}
          aria-hidden="true"
        >
          <span className="text-[10px] font-semibold uppercase">{weekday}</span>
          <span className="text-base font-bold">{start.getDate()}</span>
        </span>
        <span className="min-w-0">
          <span className="sr-only">
            {start.toLocaleDateString(undefined, { weekday: "long", month: "long", day: "numeric" })},{" "}
          </span>
          <span className="flex items-center gap-1 text-xs text-muted-foreground">
            {over ? (
              <>
                <Check className="h-3 w-3" aria-hidden="true" />
                <span>Done · {time}</span>
              </>
            ) : live ? (
              <>
                <span className="h-1.5 w-1.5 rounded-full bg-green-600" aria-hidden="true" />
                <span className="font-medium text-green-700">Live now</span>
              </>
            ) : (
              <span>
                {today ? "Today" : weekday} · {time}
              </span>
            )}
          </span>
          <span className="block truncate text-sm font-medium" title={event.title}>
            {event.title}
          </span>
        </span>
      </Link>
    </li>
  );
}
