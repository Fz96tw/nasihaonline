"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { Sparkles, X } from "lucide-react";
import { Avatar } from "@/components/ui/avatar";
import { chipClassName } from "@/components/ui/chip";
import { useSpotlightSummary } from "@/components/spotlight/spotlight-summary-context";
import { BUBBLE_LINE, SpeechBubble, sectionTone } from "@/components/spotlight/spotlight-rails";
import { trackSpotlight } from "@/lib/analytics";
import {
  ADD_INTERESTS_HREF,
  SUMMARY_DISMISS_DAYS,
  SUMMARY_SLIDE_MS,
  carouselRotates,
  nextSlideIndex,
  personalHeading,
  showSpotlightSummary,
  slidePass,
  slidePick,
  slideStartOffsets,
  spotlightHref,
  summaryChips,
  summaryOpenKind,
} from "@/lib/spotlight";
import { cn } from "@/lib/utils";

// The All feed's Spotlight summary row (PRD §4.19, 1.16; a carousel since
// 1.20): one row, placed once after about the 5th feed item, that cycles
// through one person per Spotlight category every SUMMARY_SLIDE_MS, showing
// the category's next person (or question) each time it comes round. The
// count chips under it double as the carousel's position: the chip for the
// slide on screen is highlighted. Tapping the slide or a chip opens the
// Spotlight pane at the top, unfiltered (All), so the member explores from there. It shows whenever the summary
// loaded (new or not; an empty Spotlight gets an add-interests slide) unless
// the member dismissed it recently, and renders nothing if it couldn't load.

/** How long the "Hidden for N days" note stays in the row's place after the x. */
const DISMISSED_NOTE_MS = 6000;

const countChipClassName =
  "inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-sm font-medium transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-ring";
const countChipIdle = "border-primary/40 bg-background text-primary [@media(hover:hover)]:hover:bg-primary/10";
const countChipActive = "border-primary bg-primary text-primary-foreground";

/** True while the member's system asks for reduced motion (live, so changing the setting applies at once). */
function usePrefersReducedMotion(): boolean {
  const [reduced, setReduced] = useState(false);
  useEffect(() => {
    const query = window.matchMedia("(prefers-reduced-motion: reduce)");
    const update = () => setReduced(query.matches);
    update();
    query.addEventListener("change", update);
    return () => query.removeEventListener("change", update);
  }, []);
  return reduced;
}

export function SpotlightSummaryRow() {
  const context = useSpotlightSummary();
  const summary = context?.summary ?? null;
  const firstName = summary?.firstName ?? null;
  const visible = !!context && showSpotlightSummary(summary);
  const tracked = useRef(false);
  const rowRef = useRef<HTMLLIElement>(null);
  const [index, setIndex] = useState(0);
  // How many times the carousel has looped back to its first slide: each loop shows each category's next pick.
  const [pass, setPass] = useState(0);
  // Where each category's rotation starts on this page view (random unless it has something new). Set after
  // mount, so the server's render and the first client render agree; until then every category starts at its first.
  const [offsets, setOffsets] = useState<ReturnType<typeof slideStartOffsets>>({});
  // Just dismissed on this page view: a short note in the row's place says what the x did (phones show no tooltip).
  const [justDismissed, setJustDismissed] = useState(false);
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const [onScreen, setOnScreen] = useState(false);
  const reducedMotion = usePrefersReducedMotion();
  const slides = summary?.slides ?? [];
  const slideCount = slides.length;
  const rotating = visible && carouselRotates({ slideCount, reducedMotion, hovered, focused, onScreen });

  // Shown: once per page view, by nothing but the event itself (no ids or content).
  useEffect(() => {
    if (!visible || tracked.current) return;
    tracked.current = true;
    trackSpotlight("summary-shown", { cardType: "spotlight-summary" });
  }, [visible]);

  // A new random start whenever the slides themselves change (a new summary), not on every render.
  const slidesKey = (summary?.slides ?? []).map((item) => `${item.kind}:${item.more.length}`).join("|");
  useEffect(() => {
    setOffsets(slideStartOffsets(summary?.slides ?? []));
    // eslint-disable-next-line react-hooks/exhaustive-deps -- keyed on slidesKey, the slides' shape
  }, [slidesKey]);

  // The note goes after a few seconds.
  useEffect(() => {
    if (!justDismissed) return;
    const timer = window.setTimeout(() => setJustDismissed(false), DISMISSED_NOTE_MS);
    return () => window.clearTimeout(timer);
  }, [justDismissed]);

  // Off screen, the carousel holds still (and resumes where it was).
  useEffect(() => {
    const row = rowRef.current;
    if (!visible || !row) return;
    if (typeof IntersectionObserver === "undefined") {
      setOnScreen(true);
      return;
    }
    const observer = new IntersectionObserver(([entry]) => setOnScreen(entry.isIntersecting), { threshold: 0.5 });
    observer.observe(row);
    return () => observer.disconnect();
  }, [visible]);

  // No timer: the progress line's own animation moves the carousel on when it ends (below), so holding it
  // (hover, focus, off screen) pauses the line and the rotation together and they never drift apart.

  if (justDismissed) {
    return (
      <li data-spotlight-summary-dismissed role="status" className="px-4 py-3 text-center text-sm text-muted-foreground">
        Hidden for {SUMMARY_DISMISS_DAYS} days, or until something new shows up in Spotlight.
      </li>
    );
  }

  if (!visible || !context || !summary) return null;

  // With reduced motion, always the first slide.
  const current = reducedMotion || slideCount === 0 ? 0 : index % slideCount;
  const slide = slides[current] ?? null;
  const pick = slide ? slidePick(slide, pass + (offsets[slide.kind] ?? 0)) : null;
  const tone = sectionTone(slide?.kind ?? "people");
  // Once the pane has been opened on this page view, nothing in it is new any more.
  const showNew = !context.spotlightOpened;
  const chips = summaryChips(summary);

  const dismissHint = `Hide for ${SUMMARY_DISMISS_DAYS} days, or until something new shows up in Spotlight`;
  const dismiss = (
    <button
      type="button"
      // The browser's own tooltip (mouse hover), like other controls; the label says the same for screen readers.
      title={dismissHint}
      aria-label={`Dismiss Spotlight for you. ${dismissHint}`}
      onClick={() => {
        setJustDismissed(true);
        context.dismissSummary();
        trackSpotlight("summary-dismissed", { cardType: "spotlight-summary" });
      }}
      className="relative z-[2] -m-1 flex-shrink-0 rounded-full p-1 text-muted-foreground focus:outline-none focus-visible:ring-2 focus-visible:ring-ring [@media(hover:hover)]:hover:bg-accent [@media(hover:hover)]:hover:text-foreground"
    >
      <X className="h-4 w-4" aria-hidden="true" />
    </button>
  );

  if (!slide || !pick) {
    // Nothing in any category: ask for interests instead (1.20).
    return (
      <li data-spotlight-summary data-spotlight-summary-empty aria-labelledby="spotlight-summary-title" className={cn("flex flex-col gap-3 border-l-4 p-4", tone.band)}>
        <div className="flex items-center gap-3">
          <Sparkles className="h-5 w-5 flex-shrink-0 text-primary" aria-hidden="true" />
          <h2 id="spotlight-summary-title" className="min-w-0 flex-1 text-base font-semibold">
            Spotlight
          </h2>
          {dismiss}
        </div>
        <p className="text-sm text-muted-foreground">Add your interests to see who you can help and meet.</p>
        <div>
          <Link href={ADD_INTERESTS_HREF} className={chipClassName("primary")}>
            Add interests
          </Link>
        </div>
      </li>
    );
  }

  const slideLabel = `${slide.eyebrow}: ${pick.name}${pick.title ? `, ${pick.title}` : ""}. Open in Spotlight`;

  return (
    <li
      ref={rowRef}
      data-spotlight-summary
      aria-labelledby="spotlight-summary-title"
      aria-roledescription="carousel"
      className={cn(
        // The colour of the category on screen (the Spotlight section's own), changing with the slide.
        "flex flex-col gap-3 border-l-4 p-4 transition-colors duration-500 motion-reduce:transition-none",
        tone.band,
      )}
      onPointerEnter={(event) => {
        // Mouse only: a tap on a phone fires pointerenter too, and would hold the carousel for good.
        if (event.pointerType === "mouse") setHovered(true);
      }}
      onPointerLeave={() => setHovered(false)}
      onFocus={() => setFocused(true)}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setFocused(false);
      }}
    >
      {/* "Spotlight" as a small label, then the category on screen as the heading, in the category's colour:
          the category is what tells the member what they're looking at. */}
      <div className="flex items-start gap-3">
        <div className="min-w-0 flex-1">
          <p aria-hidden="true" className={cn("flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider", tone.label)}>
            <Sparkles className="h-4 w-4 flex-shrink-0" />
            Spotlight
          </p>
          <h2 id="spotlight-summary-title" className="mt-1 text-lg font-bold leading-snug sm:text-xl">
            <span className="sr-only">Spotlight: {personalHeading(slide.kind, slide.eyebrow, firstName)}</span>
            {/* Every category's heading stacked in one grid cell and crossfaded with its slide, so the row is
                as tall as the longest heading and never jumps as the slides change. */}
            <span aria-hidden="true" className="grid">
              {slides.map((item, slideIndex) => (
                <span
                  key={item.kind}
                  data-spotlight-summary-eyebrow
                  data-active={slideIndex === current ? "true" : undefined}
                  className={cn(
                    "transition-opacity duration-500 ease-in-out [grid-area:1/1] motion-reduce:transition-none",
                    sectionTone(item.kind).label,
                    slideIndex === current ? "opacity-100" : "opacity-0",
                  )}
                >
                  {personalHeading(item.kind, item.eyebrow, firstName)}
                </span>
              ))}
            </span>
          </h2>
        </div>
        {dismiss}
      </div>

      {/* Slides stacked in one grid cell and crossfaded (never slid sideways, so a swipe here still switches panes). */}
      <div className="relative grid">
        {slides.map((item, slideIndex) => {
          // Each category's own pick for its latest loop, so a slide fading out keeps its face.
          const shown = slidePick(item, slidePass(slideIndex, current, pass) + (offsets[item.kind] ?? 0));
          return (
            <div
              key={item.kind}
              data-spotlight-summary-slide={item.kind}
              data-active={slideIndex === current ? "true" : undefined}
              aria-hidden="true"
              className={cn(
                "flex gap-7 transition-opacity duration-500 ease-in-out [grid-area:1/1] motion-reduce:transition-none",
                slideIndex === current ? "opacity-100" : "pointer-events-none opacity-0",
              )}
            >
              <Avatar name={shown.name} src={shown.avatarUrl} size="lg" className="mt-3 h-14 w-14 flex-shrink-0 text-lg" />
              <div className="flex min-w-0 flex-1 flex-col gap-1.5">
                <span className="truncate text-sm font-semibold">{shown.name}</span>
                {/* White on the row's category colour, so the question stands out from the band behind it. */}
                <SpeechBubble kind={item.kind} white>
                  <p className="text-sm font-medium text-muted-foreground">{shown.line ?? BUBBLE_LINE[item.kind]}</p>
                  {shown.title && <p className="line-clamp-2 text-base font-bold leading-snug">{shown.title}</p>}
                </SpeechBubble>
              </div>
            </div>
          );
        })}
        {/* The whole slide opens the pane at the top, under All; the mentors slide opens Mentors available (summaryOpenKind). */}
        <a
          data-spotlight-summary-open
          href={spotlightHref(summaryOpenKind(slide.kind))}
          aria-label={slideLabel}
          onClick={(event) => {
            event.preventDefault();
            trackSpotlight("summary-opened", { cardType: slide.kind });
            context.openSpotlight(summaryOpenKind(slide.kind));
          }}
          className="absolute inset-0 z-[1] rounded-lg focus:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        />
      </div>

      {/* The chips: counts, and the carousel's position. Wraps instead of scrolling sideways, so a swipe here still switches panes. */}
      <div className="flex flex-wrap items-center gap-2">
        {chips.map((chip) => {
          const active = chip.kind === slide.kind;
          return (
            <a
              key={chip.kind}
              data-spotlight-summary-chip={chip.kind}
              data-active={active ? "true" : undefined}
              aria-current={active ? "true" : undefined}
              href={chip.href}
              onClick={(event) => {
                event.preventDefault();
                trackSpotlight("summary-chip", { cardType: chip.kind });
                context.openSpotlight(summaryOpenKind(chip.kind));
              }}
              className={cn(countChipClassName, active ? countChipActive : countChipIdle)}
            >
              {chip.label}
              {showNew && chip.hasNew && (
                <>
                  <span data-spotlight-summary-new aria-hidden="true" className="h-2 w-2 flex-shrink-0 rounded-full bg-orange-500" />
                  <span className="sr-only">, new</span>
                </>
              )}
            </a>
          );
        })}
      </div>

      {/* Fills while the slide shows; when it's full the next slide fades in. Paused with the carousel; none with reduced motion or one slide. */}
      {slideCount > 1 && !reducedMotion && (
        <div aria-hidden="true" className="h-1 overflow-hidden rounded-full bg-black/10">
          <div
            key={`${pass}-${current}`}
            data-spotlight-summary-progress
            className={cn("h-full animate-spotlight-progress rounded-full", tone.fill)}
            style={{ animationDuration: `${SUMMARY_SLIDE_MS}ms`, animationPlayState: rotating ? "running" : "paused" }}
            onAnimationEnd={() => {
              const next = nextSlideIndex(current, slideCount);
              if (next === 0) setPass((at) => at + 1);
              setIndex(next);
            }}
          />
        </div>
      )}
    </li>
  );
}
