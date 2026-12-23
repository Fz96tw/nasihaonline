"use client";

import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import Link from "next/link";
import { ArrowRight, Check, ChevronDown, Loader2, RotateCw } from "lucide-react";
import { FollowMemberButton } from "@/components/members/follow-member-button";
import { Avatar } from "@/components/ui/avatar";
import { Badge } from "@/components/ui/badge";
import { chipClassName } from "@/components/ui/chip";
import { postCardAction, postIntroduction, postSpotlightVisit } from "@/components/spotlight/card-actions";
import { MemberPills, ReplyChip, type IntroState } from "@/components/spotlight/spotlight-conversation";
import { trackSpotlight } from "@/lib/analytics";
import type { Tier } from "@/lib/generated/prisma/enums";
import { DIRECTORY_TIER_LABELS, TIER_BADGE_VARIANT } from "@/lib/members";
import {
  RAIL_ANCHORS,
  RAIL_MAX_ITEMS,
  RAIL_PARAM,
  activeRailFilter,
  cardKeyType,
  helloLabel,
  railFilterPills,
  railFromLocation,
  railFooter,
  personBubbleLine,
  personalHeading,
  railItemRefs,
  railOnScreen,
  visibleRails,
  type RailFilterPill,
  type SpotlightCard,
  type SpotlightCardKind,
  type SpotlightItem,
  type SpotlightNewCounts,
  type SpotlightPerson,
  type SpotlightRailsData,
} from "@/lib/spotlight";
import { cn } from "@/lib/utils";

// What's New's Spotlight tab (PRD §4.19, 1.13): the discovery cards laid out
// like the What's New feed, one bordered list of full-width rows split by the
// feed's thick grey dividers, with a section heading per kind. Loaded from
// GET /api/me/spotlight the first time the pane is opened (most visits never
// open it), like the Following pane. A failed load stays inside this pane:
// the All and Following panes never depend on it.

type Status = "idle" | "loading" | "ready" | "error";

/** What the member in a row says in their speech bubble, by section. */
export const BUBBLE_LINE: Partial<Record<SpotlightCardKind, string>> = {
  help: "Can you help?",
  unanswered: "Please share your thoughts",
  people: "We like the same things!",
  mentors: "I'm happy to mentor!",
  "new-members": "Hi, I just joined!",
};

/**
 * A bubble's colours, one colour family per section so they're easy to tell apart (rose for help, beige for
 * questions, blue for shared interests, violet for mentors, green for new members), in their palest shade so the page stays light.
 * `box` styles the bubble; the tail is an SVG, so it gets the same colours as plain CSS values (`base` is the
 * bubble's fill, `stroke` its border).
 */
type BubbleTone = { box: string; base: string; tint: string; stroke: string };
const BUBBLE_TONES: Partial<Record<SpotlightCardKind, BubbleTone>> = {
  // Tailwind rose-50 / rose-200.
  help: { box: "border-rose-200 bg-rose-50", base: "#fff1f2", tint: "transparent", stroke: "#fecdd3" },
  // Beige (no Tailwind shade): a warm, light tan.
  unanswered: { box: "border-[#e8dcc4] bg-[#faf6ee]", base: "#faf6ee", tint: "transparent", stroke: "#e8dcc4" },
  // emerald-50 / emerald-200.
  mentors: { box: "border-violet-200 bg-violet-50", base: "#f5f3ff", tint: "transparent", stroke: "#ddd6fe" },
  "new-members": { box: "border-emerald-200 bg-emerald-50", base: "#ecfdf5", tint: "transparent", stroke: "#a7f3d0" },
};
// The people section: blue-50 / blue-200.
const BUBBLE_TONE_DEFAULT: BubbleTone = { box: "border-blue-200 bg-blue-50", base: "#eff6ff", tint: "transparent", stroke: "#bfdbfe" };

// The tail, 24×16, base on the bubble's left edge, tapering to a point at the avatar.
const TAIL_FILL = "M24 0 Q14 3 1 2 Q12 9 24 14 Z";
const TAIL_EDGE = "M24 0.5 Q14 3 1 2 Q12 9 24 14";

/** A speech bubble whose tail points left at the row's avatar. As wide as its text (long titles wrap at the row's width), not the full row. */
export function SpeechBubble({
  kind,
  children,
  className,
  white = false,
}: {
  kind: SpotlightCardKind;
  children: ReactNode;
  className?: string;
  /** A white fill (keeping the section's border), for a bubble on a background already in the section's colour. */
  white?: boolean;
}) {
  const tone = BUBBLE_TONES[kind] ?? BUBBLE_TONE_DEFAULT;
  return (
    <div
      data-spotlight-bubble
      className={cn("relative max-w-full self-start rounded-2xl border px-3.5 py-2.5", tone.box, white && "bg-white", className)}
    >
      <svg aria-hidden="true" width="24" height="16" viewBox="0 0 24 16" className="absolute -left-6 top-4 overflow-visible">
        <path d={TAIL_FILL} style={{ fill: white ? "#ffffff" : tone.base }} />
        <path d={TAIL_FILL} style={{ fill: tone.tint }} />
        <path d={TAIL_EDGE} fill="none" strokeWidth="1" strokeLinejoin="round" style={{ stroke: tone.stroke }} />
      </svg>
      {children}
    </div>
  );
}

/**
 * Each section's colours (the same family as its speech bubbles). `heading` is the Spotlight page's section
 * heading: a pale band with a solid bar down its left edge (opaque, so rows scrolling under the sticky heading never
 * show through). `band`, `label` and `fill` colour the All feed's Spotlight row (1.20) for the slide on screen, a
 * shade stronger so it stands out in the feed.
 */
export type SectionTone = { heading: string; band: string; label: string; fill: string };
const SECTION_TONES: Partial<Record<SpotlightCardKind, SectionTone>> = {
  help: { heading: "border-l-rose-400 bg-rose-50", band: "border-l-rose-500 bg-rose-100", label: "text-rose-800", fill: "bg-rose-500" },
  unanswered: {
    heading: "border-l-[#c2a878] bg-[#faf6ee]",
    band: "border-l-[#c2a878] bg-[#f3ead9]",
    label: "text-[#6f5733]",
    fill: "bg-[#c2a878]",
  },
  mentors: {
    heading: "border-l-violet-400 bg-violet-50",
    band: "border-l-violet-500 bg-violet-100",
    label: "text-violet-800",
    fill: "bg-violet-500",
  },
  "new-members": {
    heading: "border-l-emerald-400 bg-emerald-50",
    band: "border-l-emerald-500 bg-emerald-100",
    label: "text-emerald-800",
    fill: "bg-emerald-500",
  },
};
const SECTION_TONE_DEFAULT: SectionTone = {
  heading: "border-l-blue-400 bg-blue-50",
  band: "border-l-blue-500 bg-blue-100",
  label: "text-blue-800",
  fill: "bg-blue-500",
};

export function sectionTone(kind: SpotlightCardKind): SectionTone {
  return SECTION_TONES[kind] ?? SECTION_TONE_DEFAULT;
}

/** A row: the same padding and hover as a What's New feed row. The avatar and bubble on top, then one line under both. */
const ROW = "group relative flex flex-col gap-3 p-4 transition-colors [@media(hover:hover)]:hover:bg-accent/50";
/**
 * The whole row is clickable: an invisible link stretched over it (the question, or the member's profile), under
 * the row's own buttons and links (ROW_ABOVE). Keyboard and screen readers use the title/name link and the button,
 * so this one stays out of the tab order and the accessibility tree.
 */
function RowLink({ href, onClick }: { href: string; onClick: () => void }) {
  return <Link data-spotlight-row-link href={href} onClick={onClick} tabIndex={-1} aria-hidden="true" className="absolute inset-0 z-[1]" />;
}
/** Lifts a control above RowLink so it keeps its own click. */
const ROW_ABOVE = "relative z-[2]";
/** The avatar, then (past room for the tail) the name line over the bubble. */
const ROW_TOP = "flex gap-7";
/** Drops the avatar so its middle meets the tail's point, under the name line. */
const ROW_AVATAR = "mt-3 h-16 w-16 flex-shrink-0 text-lg";
const ROW_SPEECH = "flex min-w-0 flex-1 flex-col gap-1.5";
/** Under the avatar and bubble, from the row's left edge: the details, and the button at the end of the same line. */
const ROW_FOOT = "flex flex-wrap items-center gap-x-3 gap-y-2";
const ROW_ACTION = `${ROW_ABOVE} ml-auto flex flex-shrink-0 items-center gap-2`;

/** The member's membership level beside their name, the same badge the feed and Directory use. */
function TierBadge({ tier }: { tier: Tier | null | undefined }) {
  if (!tier) return null;
  return (
    <Badge data-spotlight-tier={tier} variant={TIER_BADGE_VARIANT[tier]} className="flex-shrink-0">
      {DIRECTORY_TIER_LABELS[tier]}
    </Badge>
  );
}

function ThreadRow({
  card,
  item,
  onEngage,
  onFollow,
}: {
  card: SpotlightCard;
  item: SpotlightItem;
  onEngage: () => void;
  onFollow: () => void;
}) {
  const name = item.author?.name ?? "A member";
  const authorId = item.author?.id;
  return (
    <li data-spotlight-row className={ROW}>
      <RowLink href={item.href} onClick={onEngage} />
      <div className={ROW_TOP}>
        {/* The avatar, with Follow under it (the person asking), like the people sections. */}
        <div className="flex flex-shrink-0 flex-col items-center gap-2">
          <Avatar name={name} src={item.author?.avatarUrl ?? null} size="lg" className={ROW_AVATAR} />
          {authorId && (
            <span data-spotlight-follow onClickCapture={onFollow} className={ROW_ABOVE}>
              <FollowMemberButton memberId={authorId} memberName={name} variant="nudge" />
            </span>
          )}
        </div>
        <div className={ROW_SPEECH}>
          <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5">
            <span className="min-w-0 truncate text-sm font-semibold">{name}</span>
            <TierBadge tier={item.author?.tier} />
          </div>
          {/* The author asking: the section's line, then their question. */}
          <SpeechBubble kind={card.kind}>
            <p aria-hidden="true" className="text-sm font-medium text-muted-foreground">
              {BUBBLE_LINE[card.kind]}
            </p>
            {/* Out of the tab order: the action button below goes to the same place. */}
            <Link
              href={item.href}
              onClick={onEngage}
              tabIndex={-1}
              className="line-clamp-2 text-base font-bold leading-snug"
            >
              {item.title}
            </Link>
          </SpeechBubble>
        </div>
      </div>
      <div className={ROW_FOOT}>
        {item.subtitle && <p className="line-clamp-2 min-w-0 flex-1 text-sm text-muted-foreground">{item.subtitle}</p>}
        <div className={ROW_ACTION}>
          {/* Solid like every Spotlight row button, so it never reads as one of the outlined interest/expertise pills. */}
          <ReplyChip primary href={item.href} onClick={onEngage}>
            {item.actionLabel ?? "Open"}
          </ReplyChip>
        </div>
      </div>
    </li>
  );
}

function PersonRow({
  person,
  kind,
  intro,
  onIntroduce,
  onEngage,
  onFollow,
}: {
  person: SpotlightPerson;
  kind: SpotlightCard["kind"];
  intro: IntroState | undefined;
  onIntroduce: (person: SpotlightPerson) => void;
  onEngage: () => void;
  onFollow: () => void;
}) {
  return (
    <li data-spotlight-row className={ROW}>
      <RowLink href={person.profileHref} onClick={onEngage} />
      <div className={ROW_TOP}>
        {/* The avatar, with Follow under it. */}
        <div className="flex flex-shrink-0 flex-col items-center gap-2">
          <Link href={person.profileHref} onClick={onEngage} tabIndex={-1} aria-hidden="true">
            <Avatar name={person.name} src={person.avatarUrl} size="lg" className={ROW_AVATAR} />
          </Link>
          {/* Private follow ("My people"): the What's New feed's text link, not a button; stays in the pane. */}
          <span data-spotlight-follow onClickCapture={onFollow} className={ROW_ABOVE}>
            <FollowMemberButton memberId={person.id} memberName={person.name} variant="nudge" />
          </span>
        </div>
        <div className={ROW_SPEECH}>
          {/* Name, tier and location wrap onto a second line on narrow screens rather than cutting the name short. */}
          <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5">
            <Link
              href={person.profileHref}
              onClick={onEngage}
              className="min-w-0 truncate text-sm font-semibold text-primary focus:outline-none focus-visible:underline [@media(hover:hover)]:hover:underline"
            >
              {person.name}
            </Link>
            <TierBadge tier={person.tier} />
            {person.location && <span className="min-w-0 truncate text-xs text-muted-foreground">{person.location}</span>}
          </div>
          {/* Their line, then their interests and expertise as outline pills, all inside the bubble. */}
          <SpeechBubble kind={kind}>
            <p aria-hidden="true" className="text-base font-semibold">
              {kind === "people" || kind === "mentors" || kind === "new-members" ? personBubbleLine(kind, person) : BUBBLE_LINE[kind]}
            </p>
            <div className="mt-2 empty:hidden">
              <MemberPills person={person} />
            </div>
          </SpeechBubble>
        </div>
      </div>
      <div className={ROW_FOOT}>
        <div className={ROW_ACTION}>
          {person.conversationHref ? (
            // Already in touch: open the latest thread instead of saying hello again.
            <ReplyChip primary href={person.conversationHref} onClick={onEngage}>
              See last message
            </ReplyChip>
          ) : intro === "sent" ? (
            <span data-intro-sent className="inline-flex items-center gap-1.5 text-sm font-medium text-primary">
              <Check className="h-4 w-4" aria-hidden="true" />
              Sent to their Inbox
            </span>
          ) : intro === "rate-limited" ? (
            <span role="status" className="text-sm text-muted-foreground">
              You&apos;ve sent a lot of introductions. Try again later.
            </span>
          ) : (
            <ReplyChip primary disabled={intro === "sending"} onClick={() => onIntroduce(person)}>
              {/* No icon on the button; only a spinner while the hello is sending. */}
              {intro === "sending" && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
              {helloLabel(kind)}
            </ReplyChip>
          )}
        </div>
      </div>
      {intro === "failed" && (
        <p role="alert" className="text-xs text-destructive">
          Couldn&apos;t send that. Please try again.
        </p>
      )}
    </li>
  );
}

/**
 * One kind's section of the list: a heading row, its items or members as
 * full-width feed rows, then a See all row. Everything stacks vertically, so a
 * sideways swipe anywhere here still switches What's New panes.
 */
function Rail({
  card: fullCard,
  firstName,
  expanded,
  onExpand,
  intros,
  onIntroduce,
  onEngage,
  onFollow,
}: {
  card: SpotlightCard;
  /** The reading member's first name, for the heading addressed to them. */
  firstName: string | null;
  /** The member chose "Show N more questions" (1.21). */
  expanded: boolean;
  onExpand: (card: SpotlightCard) => void;
  intros: Record<string, IntroState>;
  onIntroduce: (card: SpotlightCard, person: SpotlightPerson) => void;
  onEngage: (card: SpotlightCard) => void;
  onFollow: (card: SpotlightCard) => void;
}) {
  // The first RAIL_MAX_ITEMS, or everything once expanded (1.21).
  const card = railOnScreen(fullCard, expanded);
  const footer = railFooter(fullCard, expanded);
  const people = card.people ?? [];
  const anchor = RAIL_ANCHORS[card.kind];
  const headingId = `spotlight-rail-${anchor}`;

  return (
    <section id={anchor} data-spotlight-rail={card.kind} aria-labelledby={headingId} className="scroll-mt-[calc(var(--header-height)+var(--search-row-height)+var(--live-strip-height))]">
      {/* Pins under the site header while its section scrolls by; the next
          section's heading pushes it out because sticky stays inside its <section>.
          Opaque base under the tint so rows don't show through. */}
      <div data-spotlight-rail-heading className="sticky top-[calc(var(--header-height)+var(--search-row-height)+var(--live-strip-height))] z-10 border-b bg-background">
        <div className={cn("border-l-4 px-4 py-3", sectionTone(card.kind).heading)}>
          <h2 id={headingId} className="text-xl font-bold leading-tight">
            {personalHeading(card.kind, card.eyebrow, firstName)}
          </h2>
          <p className="mt-0.5 text-sm text-muted-foreground">{card.title}</p>
        </div>
      </div>
      <ul aria-label={card.eyebrow} className="flex flex-col divide-y-8 divide-muted">
        {people.length > 0
          ? people.map((person) => (
              <PersonRow
                key={person.id}
                person={person}
                kind={card.kind}
                intro={intros[person.id]}
                onIntroduce={(target) => onIntroduce(card, target)}
                onEngage={() => onEngage(card)}
                onFollow={() => onFollow(card)}
              />
            ))
          : card.items.map((item) => <ThreadRow key={item.id} card={card} item={item} onEngage={() => onEngage(card)} onFollow={() => onFollow(card)} />)}
      </ul>
      {footer?.kind === "link" && (
        <Link
          data-rail-see-all
          href={footer.href}
          onClick={() => onEngage(card)}
          className="flex items-center justify-center gap-1.5 border-t px-4 py-3 text-sm font-semibold text-primary [@media(hover:hover)]:hover:bg-primary/5"
        >
          {footer.label}
          <ArrowRight className="h-4 w-4" aria-hidden="true" />
        </Link>
      )}
      {footer?.kind === "more" && (
        <button
          type="button"
          data-rail-show-more
          onClick={() => onExpand(fullCard)}
          className="flex w-full items-center justify-center gap-1.5 border-t px-4 py-3 text-sm font-semibold text-primary [@media(hover:hover)]:hover:bg-primary/5"
        >
          {footer.label}
          <ChevronDown className="h-4 w-4" aria-hidden="true" />
        </button>
      )}
      {footer?.kind === "done" && (
        <p data-rail-done className="flex flex-wrap items-center justify-center gap-x-1.5 border-t px-4 py-3 text-sm text-muted-foreground">
          {footer.label} ·
          <Link href={footer.href} onClick={() => onEngage(card)} className="font-semibold text-primary [@media(hover:hover)]:hover:underline">
            {footer.actionLabel}
          </Link>
        </p>
      )}
    </section>
  );
}

/**
 * The filter pills above the list (1.19): All, then one per kind on screen,
 * the same look as the Following pane's member pills. The row wraps instead
 * of scrolling sideways, so a swipe across it still switches What's New panes.
 */
function RailFilters({
  pills,
  selected,
  onSelect,
}: {
  pills: RailFilterPill[];
  selected: SpotlightCardKind | null;
  onSelect: (kind: SpotlightCardKind | null) => void;
}) {
  return (
    <div data-spotlight-filters role="group" aria-label="Filter Spotlight" className="flex flex-wrap gap-2">
      {pills.map((pill) => {
        const isSelected = pill.kind === selected;
        return (
          <button
            key={pill.kind ?? "all"}
            type="button"
            data-spotlight-filter={pill.kind ?? "all"}
            aria-pressed={isSelected}
            onClick={() => onSelect(pill.kind)}
            className={cn(
              "inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-sm font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
              isSelected
                ? "border-primary bg-primary text-primary-foreground"
                : "border-input text-muted-foreground [@media(hover:hover)]:hover:bg-accent/50 [@media(hover:hover)]:hover:text-foreground",
            )}
          >
            {pill.label}
            {pill.hasNew && (
              <>
                <span data-spotlight-filter-dot aria-hidden="true" className="h-2 w-2 flex-shrink-0 rounded-full bg-orange-500" />
                <span className="sr-only">, new items</span>
              </>
            )}
          </button>
        );
      })}
    </div>
  );
}

/** Keeps ?rail= in the address bar in step with the chosen pill (All has none); drops an older #help-style hash. */
function syncRailParam(kind: SpotlightCardKind | null) {
  try {
    const url = new URL(window.location.href);
    if (kind) url.searchParams.set(RAIL_PARAM, RAIL_ANCHORS[kind]);
    else url.searchParams.delete(RAIL_PARAM);
    url.hash = "";
    // null, not window.history.state: Next only syncs useSearchParams when the state isn't its own (it copies its internals over itself).
    window.history.replaceState(null, "", url);
  } catch {
    // Only a convenience: the filter still applies.
  }
}

/**
 * The Spotlight pane. `active` is whether it's the pane showing; it loads on
 * first activation. The filter comes from the URL (?rail=, or an older
 * #help-style hash) each time the pane is shown, and again each time
 * `railRequest` changes, i.e. each time the All feed's summary row opens the
 * pane at a kind (1.16, 1.19), even if the pane was already loaded.
 * `newCounts` is the summary's per-kind new counts from before the pane was
 * opened, which put a dot on those kinds' pills.
 */
/**
 * Back to Spotlight lands where the member left it (2026-12-16). The pane loads its list after mount, so by the time
 * the browser restores scroll on Back the list isn't there yet and the page lands near the top. So the last load is
 * kept here (module state outlives the page in the client-side app) and shown at once on return, and the scroll
 * position is recorded on every click in the pane and put back when the page comes back through history.
 */
const RETURN_CACHE_MS = 10 * 60 * 1000;
let lastLoad: { data: SpotlightRailsData; intros: Record<string, IntroState>; expanded?: ReadonlySet<string>; at: number } | null = null;
let leftAtScrollY: number | null = null;
let lastPopStateAt = 0;
if (typeof window !== "undefined") {
  window.addEventListener("popstate", () => {
    lastPopStateAt = Date.now();
  });
}

function freshLastLoad() {
  return lastLoad && Date.now() - lastLoad.at < RETURN_CACHE_MS ? lastLoad : null;
}

export function SpotlightPane({
  active,
  railRequest = 0,
  newCounts,
}: {
  active: boolean;
  railRequest?: number;
  newCounts?: SpotlightNewCounts | null;
}) {
  // Back from a page opened here: show the list it left at once (see lastLoad).
  const [cached] = useState(freshLastLoad);
  const [status, setStatus] = useState<Status>(cached ? "ready" : "idle");
  const [data, setData] = useState<SpotlightRailsData | null>(cached?.data ?? null);
  const [intros, setIntros] = useState<Record<string, IntroState>>(cached?.intros ?? {});
  // Came back through history (Back, or the Back link's router.back()) with a scroll position to return to.
  const restoreTo = useRef<number | null>(Date.now() - lastPopStateAt < 3000 ? leftAtScrollY : null);
  // Rail kinds already counted as seen this page view.
  const recorded = useRef<Set<string>>(new Set());
  const [requestedRail, setRequestedRail] = useState<SpotlightCardKind | null>(null);
  // Rails the member expanded with "Show N more questions" (1.21).
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(() => cached?.expanded ?? new Set());
  // Kinds whose pill the member has chosen: their dot is gone.
  const [clearedDots, setClearedDots] = useState<ReadonlySet<string>>(() => new Set());

  const load = useCallback(() => {
    setStatus("loading");
    fetch("/api/me/spotlight", { cache: "no-store" })
      .then((response) => {
        if (!response.ok) throw new Error("Failed to load");
        return response.json() as Promise<SpotlightRailsData>;
      })
      .then((result) => {
        setData(result);
        setStatus("ready");
        lastLoad = { data: result, intros: {}, at: Date.now() };
      })
      .catch(() => setStatus("error"));
  }, []);

  useEffect(() => {
    if (active && status === "idle") load();
  }, [active, status, load]);

  // Keep "Sent to their Inbox" (and the like) for a return visit too.
  useEffect(() => {
    if (lastLoad && lastLoad.data === data) {
      lastLoad.intros = intros;
      // And a rail opened with "Show more", so Back lands in the same longer list (1.21).
      lastLoad.expanded = expanded;
    }
  }, [data, intros, expanded]);

  // Note the scroll position on any click while the pane is showing: whatever navigates away (a row, a button,
  // a header link) leaves from here. Capture phase, so it's read before the click navigates.
  useEffect(() => {
    if (!active) return;
    const note = () => {
      leftAtScrollY = window.scrollY;
    };
    document.addEventListener("click", note, true);
    return () => document.removeEventListener("click", note, true);
  }, [active]);

  // Once the list is on screen, put the member back where they were (after the browser's own restore attempt).
  useEffect(() => {
    const y = restoreTo.current;
    if (!active || status !== "ready" || y === null) return;
    restoreTo.current = null;
    const frame = requestAnimationFrame(() => requestAnimationFrame(() => window.scrollTo({ top: y })));
    return () => cancelAnimationFrame(frame);
  }, [active, status]);

  const rails = data?.rails ?? [];
  const careerStage = data?.careerStage ?? null;


  // /whats-new?view=spotlight&rail=people (or #people): read the filter whenever the pane is shown or the summary row asks again.
  useEffect(() => {
    if (!active) return;
    setRequestedRail(railFromLocation(window.location.search, window.location.hash));
  }, [active, railRequest]);

  // An unknown kind, or one with nothing on screen, falls back to All.
  const railFilter = activeRailFilter(requestedRail, rails);
  const pills = railFilterPills(rails, newCounts, clearedDots);

  // Once a rail is on screen (all of them under All, one under a filter): its card counts as seen, tracked by card type
  // only, once per page view; and every item on it stops being "new", so the pill's dot clears on every device (1.15).
  // A rail hidden by a filter stays new until its pill (or All) is chosen.
  useEffect(() => {
    if (!active || status !== "ready") return;
    const shown = visibleRails(data?.rails ?? [], railFilter).filter((card) => !recorded.current.has(card.kind));
    if (shown.length === 0) return;
    for (const card of shown) recorded.current.add(card.kind);
    // Only what's on screen: a rail's first RAIL_MAX_ITEMS until "Show more" (1.21).
    const onScreen = railItemRefs(shown.map((card) => railOnScreen(card, expanded.has(card.kind))));
    if (onScreen.length > 0) postSpotlightVisit(onScreen);
    for (const card of shown) {
      postCardAction(card.key, "seen");
      trackSpotlight("card-viewed", { cardType: cardKeyType(card.key), careerStage, source: "tab" });
    }
  }, [active, status, data, railFilter, careerStage, expanded]);

  /** "Show N more questions": the rest appear in place and, now on screen, stop counting as new (1.21). */
  function onExpand(card: SpotlightCard) {
    setExpanded((prev) => new Set(prev).add(card.kind));
    const revealed = railItemRefs([card]).slice(RAIL_MAX_ITEMS);
    if (revealed.length > 0) postSpotlightVisit(revealed);
    postCardAction(card.key, "acted");
    trackSpotlight("card-clicked", { cardType: cardKeyType(card.key), careerStage, source: "tab" });
  }

  function chooseRail(kind: SpotlightCardKind | null) {
    setRequestedRail(kind);
    syncRailParam(kind);
    if (kind) setClearedDots((prev) => new Set(prev).add(kind));
  }

  function onEngage(card: SpotlightCard) {
    postCardAction(card.key, "acted");
    trackSpotlight("card-clicked", { cardType: cardKeyType(card.key), careerStage, source: "tab" });
  }

  function onFollow(card: SpotlightCard) {
    postCardAction(card.key, "acted");
    trackSpotlight("followed", { cardType: cardKeyType(card.key), careerStage, source: "tab" });
  }

  /** One tap sends the template Inbox message; the card shows whether it went out. */
  async function onIntroduce(card: SpotlightCard, target: SpotlightPerson) {
    const state = intros[target.id];
    if (state === "sending" || state === "sent") return;
    setIntros((prev) => ({ ...prev, [target.id]: "sending" }));
    const result = await postIntroduction(target.id, card.kind === "mentors" ? "mentoring" : undefined);
    setIntros((prev) => ({ ...prev, [target.id]: result }));
    if (result === "sent") {
      postCardAction(card.key, "acted");
      trackSpotlight("introduced", { cardType: cardKeyType(card.key), careerStage, source: "tab" });
    }
  }

  if (status === "error") {
    return (
      <div data-spotlight-error role="alert" className="flex flex-col items-center gap-3 rounded-[10px] border px-6 py-10 text-center">
        <p className="text-sm text-muted-foreground">Couldn&apos;t load your Spotlight.</p>
        <button
          type="button"
          onClick={load}
          className={chipClassName("outline")}
        >
          <RotateCw className="h-4 w-4" aria-hidden="true" />
          Try again
        </button>
      </div>
    );
  }

  if (status !== "ready") {
    return (
      <div aria-busy="true" aria-label="Loading your Spotlight" className="rounded-[10px] border">
        <ul className="flex flex-col divide-y-8 divide-muted">
          {[0, 1, 2].map((row) => (
            <li key={row} className="flex flex-col gap-2 p-4">
              <div className="flex items-center gap-2">
                <div className="h-8 w-8 animate-pulse rounded-full bg-muted" />
                <div className="h-4 w-32 animate-pulse rounded bg-muted" />
              </div>
              <div className="h-6 w-3/4 animate-pulse rounded bg-muted" />
              <div className="h-4 w-1/2 animate-pulse rounded bg-muted" />
            </li>
          ))}
        </ul>
      </div>
    );
  }

  if (rails.length === 0) {
    return (
      <div data-spotlight-empty className="flex flex-col items-center gap-3 rounded-[10px] border px-6 py-10 text-center">
        <p className="text-sm font-medium">Nothing in your Spotlight right now.</p>
        <p className="max-w-sm text-sm text-muted-foreground">
          Add more interests and I&apos;ll find members, questions and requests in your field.
        </p>
        <ReplyChip primary href="/profile#interest-areas">
          Add more interests
        </ReplyChip>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-3">
      {pills.length > 0 && <RailFilters pills={pills} selected={railFilter} onSelect={chooseRail} />}
      {/* One bordered list like the What's New feed; each kind's section is split from the next by the feed's thick divider. */}
      <div data-spotlight-rails className="flex flex-col divide-y-8 divide-muted overflow-hidden rounded-[10px] border supports-[overflow:clip]:overflow-clip">
        {visibleRails(rails, railFilter).map((card) => (
          <Rail key={card.key} card={card} firstName={data?.firstName ?? null} expanded={expanded.has(card.kind)} onExpand={onExpand} intros={intros} onIntroduce={onIntroduce} onEngage={onEngage} onFollow={onFollow} />
        ))}
      </div>
    </div>
  );
}
