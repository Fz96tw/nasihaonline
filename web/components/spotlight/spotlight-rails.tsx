"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { ArrowRight, Check, ChevronLeft, ChevronRight, Hand, Loader2, MapPin, MessageCircle, RotateCw } from "lucide-react";
import { FollowMemberButton } from "@/components/members/follow-member-button";
import { Avatar } from "@/components/ui/avatar";
import { postCardAction, postIntroduction, postSpotlightVisit } from "@/components/spotlight/card-actions";
import { MemberPills, ReplyChip, type IntroState } from "@/components/spotlight/spotlight-conversation";
import { trackSpotlight } from "@/lib/analytics";
import {
  RAIL_ANCHORS,
  cardKeyType,
  helloLabel,
  railFromHash,
  railItemRefs,
  type SpotlightCard,
  type SpotlightItem,
  type SpotlightPerson,
  type SpotlightRailsData,
} from "@/lib/spotlight";
import { cn } from "@/lib/utils";

// What's New's Spotlight tab (PRD §4.19, 1.13): the discovery cards as rails,
// one sideways-scrolling row per kind, stacked. Loaded from
// GET /api/me/spotlight the first time the pane is opened (most visits never
// open it), like the Following pane. A failed load stays inside this pane:
// the All and Following panes never depend on it.

type Status = "idle" | "loading" | "ready" | "error";

/** A rail card's width: about 85% of a phone screen so the next one peeks in, capped on wider screens. */
const RAIL_CARD = "w-[85%] max-w-[20rem] flex-shrink-0 snap-start";

function ThreadCard({ item, onEngage }: { item: SpotlightItem; onEngage: () => void }) {
  return (
    <article role="listitem" data-rail-card className={cn(RAIL_CARD, "flex flex-col gap-2 rounded-[10px] border bg-card p-4")}>
      {/* Out of the tab order: the action button below goes to the same place. */}
      <Link
        href={item.href}
        onClick={onEngage}
        tabIndex={-1}
        className="line-clamp-2 text-[15px] font-semibold leading-snug [@media(hover:hover)]:hover:text-primary"
      >
        {item.title}
      </Link>
      {item.subtitle && <p className="line-clamp-2 text-xs text-muted-foreground">{item.subtitle}</p>}
      {/* The item's own action; mt-auto keeps the buttons on one line across the row. */}
      <div className="mt-auto pt-1">
        <ReplyChip href={item.href} onClick={onEngage}>
          {item.actionLabel ?? "Open"}
        </ReplyChip>
      </div>
    </article>
  );
}

function PersonCard({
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
    <article role="listitem" data-rail-card className={cn(RAIL_CARD, "flex flex-col gap-3 rounded-[10px] border bg-card p-4")}>
      <div className="flex items-center gap-3">
        <Link href={person.profileHref} onClick={onEngage} tabIndex={-1} aria-hidden="true" className="flex-shrink-0">
          <Avatar name={person.name} src={person.avatarUrl} size="lg" className="h-14 w-14 flex-shrink-0 text-lg" />
        </Link>
        <div className="min-w-0 flex-1">
          <Link
            href={person.profileHref}
            onClick={onEngage}
            className="block truncate text-[15px] font-semibold text-primary focus:outline-none focus-visible:underline [@media(hover:hover)]:hover:underline"
          >
            {person.name}
          </Link>
          {person.location && (
            <p className="mt-0.5 flex items-center gap-1 text-xs text-muted-foreground">
              <MapPin className="h-3.5 w-3.5 flex-shrink-0" aria-hidden="true" />
              <span className="truncate">{person.location}</span>
            </p>
          )}
        </div>
      </div>
      <MemberPills person={person} />
      <div className="mt-auto flex flex-wrap items-center gap-2 pt-1">
        {person.conversationHref ? (
          // Already in touch: open the latest thread instead of saying hello again.
          <ReplyChip primary href={person.conversationHref} onClick={onEngage}>
            <MessageCircle className="h-4 w-4" aria-hidden="true" />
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
            {intro === "sending" ? (
              <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
            ) : (
              <Hand className="h-4 w-4" aria-hidden="true" />
            )}
            {helloLabel(kind)}
          </ReplyChip>
        )}
        {/* Private follow ("My people"), same button as the Directory and the deck; stays in the pane. */}
        <span onClickCapture={onFollow} className="contents">
          <FollowMemberButton memberId={person.id} memberName={person.name} className="h-[34px] rounded-full px-3.5 text-sm" />
        </span>
      </div>
      {intro === "failed" && (
        <p role="alert" className="text-xs text-destructive">
          Couldn&apos;t send that. Please try again.
        </p>
      )}
    </article>
  );
}

/**
 * One rail: a heading, then the card's items or members in a row that scrolls
 * sideways and snaps to each card, ending with a See all card. data-no-swipe
 * keeps a swipe that starts here scrolling the row instead of switching
 * What's New panes. Mouse and trackpad users (hover-capable screens) also get
 * previous/next arrows; touch screens just swipe.
 */
function Rail({
  card,
  intros,
  onIntroduce,
  onEngage,
  onFollow,
}: {
  card: SpotlightCard;
  intros: Record<string, IntroState>;
  onIntroduce: (card: SpotlightCard, person: SpotlightPerson) => void;
  onEngage: (card: SpotlightCard) => void;
  onFollow: (card: SpotlightCard) => void;
}) {
  const track = useRef<HTMLDivElement>(null);
  const [edges, setEdges] = useState({ start: true, end: false });
  const people = card.people ?? [];
  const anchor = RAIL_ANCHORS[card.kind];
  const headingId = `spotlight-rail-${anchor}`;

  const updateEdges = useCallback(() => {
    const el = track.current;
    if (!el) return;
    setEdges({ start: el.scrollLeft <= 1, end: el.scrollLeft + el.clientWidth >= el.scrollWidth - 1 });
  }, []);
  useEffect(updateEdges, [updateEdges]);

  /** Arrows: one card's width (plus the gap) at a time; the snap keeps it aligned. */
  function scrollByCard(direction: 1 | -1) {
    const el = track.current;
    const first = el?.querySelector<HTMLElement>("[data-rail-card]");
    if (!el || !first) return;
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    el.scrollBy({ left: direction * (first.offsetWidth + 12), behavior: reduce ? "auto" : "smooth" });
  }

  const arrowClasses =
    "hidden h-8 w-8 items-center justify-center rounded-full border text-muted-foreground transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-30 [@media(hover:hover)]:inline-flex [@media(hover:hover)]:hover:text-foreground";

  return (
    <section id={anchor} data-spotlight-rail={card.kind} aria-labelledby={headingId} className="flex scroll-mt-24 flex-col gap-2">
      <div className="flex items-end justify-between gap-3">
        <div className="min-w-0">
          <h2 id={headingId} className="text-base font-bold leading-tight">
            {card.eyebrow}
          </h2>
          <p className="mt-0.5 text-sm text-muted-foreground">{card.title}</p>
        </div>
        <div className="flex flex-shrink-0 items-center gap-1">
          <button type="button" onClick={() => scrollByCard(-1)} disabled={edges.start} aria-label={`Previous in ${card.eyebrow}`} className={arrowClasses}>
            <ChevronLeft className="h-4 w-4" aria-hidden="true" />
          </button>
          <button type="button" onClick={() => scrollByCard(1)} disabled={edges.end} aria-label={`Next in ${card.eyebrow}`} className={arrowClasses}>
            <ChevronRight className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>
      </div>

      <div
        ref={track}
        onScroll={updateEdges}
        data-no-swipe
        data-rail-track
        role="list"
        aria-label={card.eyebrow}
        className="flex snap-x snap-mandatory items-stretch gap-3 overflow-x-auto overscroll-x-contain pb-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
      >
        {people.length > 0
          ? people.map((person) => (
              <PersonCard
                key={person.id}
                person={person}
                kind={card.kind}
                intro={intros[person.id]}
                onIntroduce={(target) => onIntroduce(card, target)}
                onEngage={() => onEngage(card)}
                onFollow={() => onFollow(card)}
              />
            ))
          : card.items.map((item) => <ThreadCard key={item.id} item={item} onEngage={() => onEngage(card)} />)}
        {card.seeAll && (
          <Link
            role="listitem"
            data-rail-see-all
            href={card.seeAll.href}
            onClick={() => onEngage(card)}
            className="flex w-32 flex-shrink-0 snap-start flex-col items-center justify-center gap-2 rounded-[10px] border border-dashed p-4 text-center text-sm font-semibold text-primary [@media(hover:hover)]:hover:bg-primary/5"
          >
            {card.seeAll.label}
            <ArrowRight className="h-5 w-5" aria-hidden="true" />
          </Link>
        )}
      </div>
    </section>
  );
}

/**
 * The Spotlight pane. `active` is whether it's the pane showing; it loads on
 * first activation. `railRequest` changes each time the All feed's summary
 * row opens the pane (1.16), which then scrolls to the rail the URL hash
 * names, even if the pane was already loaded.
 */
export function SpotlightPane({ active, railRequest = 0 }: { active: boolean; railRequest?: number }) {
  const [status, setStatus] = useState<Status>("idle");
  const [data, setData] = useState<SpotlightRailsData | null>(null);
  const [intros, setIntros] = useState<Record<string, IntroState>>({});
  const recorded = useRef(false);
  const scrolledToHash = useRef(false);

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
      })
      .catch(() => setStatus("error"));
  }, []);

  useEffect(() => {
    if (active && status === "idle") load();
  }, [active, status, load]);

  const rails = data?.rails ?? [];
  const careerStage = data?.careerStage ?? null;

  // Once the rails are on screen: each card counts as seen (so the deck won't
  // repeat it), tracked by card type only, once per page view; and every item
  // on them stops being "new", so the pill's dot clears on every device (1.15).
  useEffect(() => {
    if (!active || status !== "ready" || recorded.current) return;
    recorded.current = true;
    const onScreen = railItemRefs(data?.rails ?? []);
    if (onScreen.length > 0) postSpotlightVisit(onScreen);
    for (const card of data?.rails ?? []) {
      postCardAction(card.key, "seen");
      trackSpotlight("card-viewed", { cardType: cardKeyType(card.key), careerStage, source: "tab" });
    }
  }, [active, status, data, careerStage]);

  // A new request from the summary row: honour the hash it set, once more.
  useEffect(() => {
    if (railRequest > 0) scrolledToHash.current = false;
  }, [railRequest]);

  // /whats-new?view=spotlight#people: scroll to that rail once it exists.
  useEffect(() => {
    if (!active || status !== "ready" || scrolledToHash.current) return;
    const kind = railFromHash(window.location.hash);
    if (!kind) return;
    // The pane slider sizes its container to the active pane with a ResizeObserver,
    // so the page isn't tall enough to reach a lower rail until after that runs.
    const timer = setTimeout(() => {
      scrolledToHash.current = true;
      document.getElementById(RAIL_ANCHORS[kind])?.scrollIntoView({ block: "start" });
    }, 350);
    return () => clearTimeout(timer);
  }, [active, status, railRequest]);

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
    const result = await postIntroduction(target.id);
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
          className="inline-flex items-center gap-1.5 rounded-full border border-primary/40 px-3.5 py-1.5 text-sm font-medium text-primary focus:outline-none focus-visible:ring-2 focus-visible:ring-ring [@media(hover:hover)]:hover:bg-primary/10"
        >
          <RotateCw className="h-4 w-4" aria-hidden="true" />
          Try again
        </button>
      </div>
    );
  }

  if (status !== "ready") {
    return (
      <div aria-busy="true" aria-label="Loading your Spotlight" className="flex flex-col gap-6">
        {[0, 1].map((row) => (
          <div key={row} className="flex flex-col gap-2">
            <div className="h-5 w-40 animate-pulse rounded bg-muted" />
            <div className="flex gap-3 overflow-hidden">
              <div className={cn(RAIL_CARD, "h-40 animate-pulse rounded-[10px] bg-muted")} />
              <div className={cn(RAIL_CARD, "h-40 animate-pulse rounded-[10px] bg-muted")} />
            </div>
          </div>
        ))}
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
    <div data-spotlight-rails className="flex flex-col gap-7">
      {rails.map((card) => (
        <Rail key={card.key} card={card} intros={intros} onIntroduce={onIntroduce} onEngage={onEngage} onFollow={onFollow} />
      ))}
    </div>
  );
}
