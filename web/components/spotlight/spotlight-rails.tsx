"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { ArrowRight, Check, Hand, Loader2, MapPin, MessageCircle, RotateCw } from "lucide-react";
import { FollowMemberButton } from "@/components/members/follow-member-button";
import { Avatar } from "@/components/ui/avatar";
import { Badge } from "@/components/ui/badge";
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

// What's New's Spotlight tab (PRD §4.19, 1.13): the discovery cards laid out
// like the What's New feed, one bordered list of full-width rows split by the
// feed's thick grey dividers, with a section heading per kind. Loaded from
// GET /api/me/spotlight the first time the pane is opened (most visits never
// open it), like the Following pane. A failed load stays inside this pane:
// the All and Following panes never depend on it.

type Status = "idle" | "loading" | "ready" | "error";

/** A row: the same padding and hover as a What's New feed row. */
const ROW = "flex flex-col gap-2 p-4 transition-colors [@media(hover:hover)]:hover:bg-accent/50";

function ThreadRow({ card, item, onEngage }: { card: SpotlightCard; item: SpotlightItem; onEngage: () => void }) {
  return (
    <li data-spotlight-row className={ROW}>
      <div className="flex items-start gap-2">
        {item.author && <Avatar name={item.author.name} src={item.author.avatarUrl} size="sm" />}
        <div className="flex min-w-0 flex-1 items-center gap-2">
          {item.author && <span className="truncate text-base font-medium">{item.author.name}</span>}
          <Badge variant={card.kind === "help" ? "warning" : "neutral"} className="flex-shrink-0">
            {card.eyebrow}
          </Badge>
        </div>
      </div>
      <div className="min-w-0">
        {/* Out of the tab order: the action button below goes to the same place. */}
        <Link
          href={item.href}
          onClick={onEngage}
          tabIndex={-1}
          className="line-clamp-2 text-xl font-bold leading-snug [@media(hover:hover)]:hover:text-primary"
        >
          {item.title}
        </Link>
        {item.subtitle && <p className="mt-0.5 line-clamp-2 text-sm text-muted-foreground">{item.subtitle}</p>}
      </div>
      <div className="pt-1">
        <ReplyChip href={item.href} onClick={onEngage}>
          {item.actionLabel ?? "Open"}
        </ReplyChip>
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
    <li data-spotlight-row className={cn(ROW, "gap-3")}>
      <div className="flex items-center gap-3">
        <Link href={person.profileHref} onClick={onEngage} tabIndex={-1} aria-hidden="true" className="flex-shrink-0">
          <Avatar name={person.name} src={person.avatarUrl} size="lg" className="h-12 w-12 flex-shrink-0 text-lg" />
        </Link>
        <div className="min-w-0 flex-1">
          <Link
            href={person.profileHref}
            onClick={onEngage}
            className="block truncate text-base font-semibold text-primary focus:outline-none focus-visible:underline [@media(hover:hover)]:hover:underline"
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
      <div className="flex flex-wrap items-center gap-2 pt-1">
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
        {/* Private follow ("My people"), same button as the Directory; stays in the pane. */}
        <span onClickCapture={onFollow} className="contents">
          <FollowMemberButton memberId={person.id} memberName={person.name} className="h-[34px] rounded-full px-3.5 text-sm" />
        </span>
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
  const people = card.people ?? [];
  const anchor = RAIL_ANCHORS[card.kind];
  const headingId = `spotlight-rail-${anchor}`;

  return (
    <section id={anchor} data-spotlight-rail={card.kind} aria-labelledby={headingId} className="scroll-mt-24">
      <div className="bg-primary/[0.03] px-4 py-3">
        <h2 id={headingId} className="text-base font-bold leading-tight">
          {card.eyebrow}
        </h2>
        <p className="mt-0.5 text-sm text-muted-foreground">{card.title}</p>
      </div>
      <ul aria-label={card.eyebrow} className="flex flex-col divide-y-8 divide-muted border-t">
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
          : card.items.map((item) => <ThreadRow key={item.id} card={card} item={item} onEngage={() => onEngage(card)} />)}
      </ul>
      {card.seeAll && (
        <Link
          data-rail-see-all
          href={card.seeAll.href}
          onClick={() => onEngage(card)}
          className="flex items-center justify-center gap-1.5 border-t px-4 py-3 text-sm font-semibold text-primary [@media(hover:hover)]:hover:bg-primary/5"
        >
          {card.seeAll.label}
          <ArrowRight className="h-4 w-4" aria-hidden="true" />
        </Link>
      )}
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

  // Once the rails are on screen: each card counts as seen, tracked by card type only, once per page view; and every item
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
    // One bordered list like the What's New feed; each kind's section is split from the next by the feed's thick divider.
    <div data-spotlight-rails className="flex flex-col divide-y-8 divide-muted overflow-hidden rounded-[10px] border">
      {rails.map((card) => (
        <Rail key={card.key} card={card} intros={intros} onIntroduce={onIntroduce} onEngage={onEngage} onFollow={onFollow} />
      ))}
    </div>
  );
}
