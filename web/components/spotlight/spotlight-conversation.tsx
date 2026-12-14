"use client";

import { useRef, useState, type ReactNode } from "react";
import Link from "next/link";
import * as DialogPrimitive from "@radix-ui/react-dialog";
import { Check, ChevronLeft, ChevronRight, HandHeart, HandHelping, Hand, Loader2, MapPin, MessageCircle } from "lucide-react";
import { FollowMemberButton } from "@/components/members/follow-member-button";
import { Avatar } from "@/components/ui/avatar";
import type { IntroduceResult } from "@/components/spotlight/card-actions";
import { primaryHelpMode, type HelpMode } from "@/lib/help-choices";
import { isRepeatingKind, type SpotlightCard, type SpotlightPerson } from "@/lib/spotlight";
import { cn } from "@/lib/utils";

// The inside of a Spotlight card (§4.19, 1.12): its message as plain text (no
// bubbles or panels, on request), then its members, threads or items, then
// reply chips. People cards show their members in a swipeable carousel, each
// with their own Send a hello / See last message.

export type IntroState = "sending" | IntroduceResult;

/** A reply chip. `primary` for the card's main reply. */
export function ReplyChip({
  children,
  primary,
  href,
  onClick,
  disabled,
}: {
  children: ReactNode;
  primary?: boolean;
  href?: string;
  onClick?: () => void;
  disabled?: boolean;
}) {
  const className = cn(
    "inline-flex items-center gap-1.5 rounded-full border px-3.5 py-1.5 text-sm font-medium transition-colors",
    "focus:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-60",
    primary
      ? "border-primary bg-primary text-primary-foreground [@media(hover:hover)]:hover:bg-primary/90"
      : "border-primary/40 bg-background/50 text-primary [@media(hover:hover)]:hover:bg-primary/10",
  );
  if (href) {
    return (
      <Link data-reply-chip href={href} onClick={onClick} className={className}>
        {children}
      </Link>
    );
  }
  return (
    <button data-reply-chip type="button" onClick={onClick} disabled={disabled} className={className}>
      {children}
    </button>
  );
}

/**
 * All of a member's pills in one wrapping row: what they're open to (the viewer's match filled
 * and first, the rest outlined grey), then shared interests (filled) and expertise (outlined blue).
 */
export function MemberPills({ person }: { person: SpotlightPerson }) {
  const { openTo, sharedInterests, sharedExpertise } = person;
  if (openTo.length + sharedInterests.length + sharedExpertise.length === 0) return null;
  const pill = "rounded-full px-2.5 py-0.5 text-xs font-medium";
  return (
    <ul className="flex flex-wrap gap-1.5" aria-label="About this member">
      {openTo.map((item) => (
        <li
          key={`o:${item.label}`}
          className={cn(pill, item.match ? "bg-primary text-primary-foreground" : "border border-foreground/15 text-muted-foreground")}
        >
          <span className="sr-only">Open to: </span>
          {item.label}
        </li>
      ))}
      {sharedInterests.map((tag) => (
        <li key={`i:${tag}`} className={cn(pill, "bg-primary/10 text-primary")}>
          <span className="sr-only">Interest in common: </span>
          {tag}
        </li>
      ))}
      {sharedExpertise.map((tag) => (
        <li key={`e:${tag}`} className={cn(pill, "border border-primary/30 text-primary")}>
          <span className="sr-only">Expertise in common: </span>
          {tag}
        </li>
      ))}
    </ul>
  );
}

/** One member in the people carousel: avatar, name, location, what you share, and their action. */
function PersonSlide({
  person,
  position,
  total,
  intro,
  onIntroduce,
  onEngage,
  onFollow,
}: {
  person: SpotlightPerson;
  position: number;
  total: number;
  intro: IntroState | undefined;
  onIntroduce: (person: SpotlightPerson) => void;
  onEngage: () => void;
  onFollow: () => void;
}) {
  return (
    <div
      role="listitem"
      aria-label={`${position + 1} of ${total}`}
      data-spotlight-person
      className="flex w-full flex-shrink-0 snap-center flex-col gap-2.5"
    >
      <div className="flex items-center gap-3">
        {/* Avatar and name open their profile; like any link here, the Spotlight closes. */}
        <Link href={person.profileHref} onClick={onEngage} tabIndex={-1} aria-hidden="true" className="flex-shrink-0">
          {/* Double the usual size (80px) so each member is easy to tell apart. */}
          <Avatar name={person.name} src={person.avatarUrl} size="lg" className="h-20 w-20 flex-shrink-0 text-2xl" />
        </Link>
        <div className="min-w-0 flex-1">
          <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5">
            {/* The name is in the link colour, so it reads as tappable without a separate profile link. */}
            <Link
              href={person.profileHref}
              onClick={onEngage}
              className="min-w-0 truncate text-base font-semibold text-primary focus:outline-none focus-visible:underline [@media(hover:hover)]:hover:underline"
            >
              {person.name}
            </Link>
          </div>
          {person.location && (
            <p className="mt-0.5 flex items-center gap-1 text-xs text-muted-foreground">
              <MapPin className="h-3.5 w-3.5 flex-shrink-0" aria-hidden="true" />
              {person.location}
            </p>
          )}
        </div>
      </div>
      {/* One row of pills: open to, then interests and expertise in common. */}
      <MemberPills person={person} />
      {/* This member's own action. Moving on to the next card is a single "Not now" under the carousel. */}
      <div className="flex flex-wrap items-center gap-2">
        {person.conversationHref ? (
          // Already in touch: open the latest thread instead of saying hello again.
          <ReplyChip primary href={person.conversationHref} onClick={onEngage}>
            <MessageCircle className="h-4 w-4" aria-hidden="true" />
            See last message
          </ReplyChip>
        ) : intro === "sent" ? (
          <span data-intro-sent className="inline-flex items-center gap-1.5 text-sm font-medium text-primary">
            <Check className="h-4 w-4" aria-hidden="true" />
            Sent! They&apos;ll find it in their Inbox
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
            Send a hello
          </ReplyChip>
        )}
        {/* Private follow ("My people", no notification), same button as the Directory and feed.
            It updates in place and counts as acting on the card; the Spotlight stays open. */}
        <span onClickCapture={onFollow} className="contents">
          <FollowMemberButton memberId={person.id} memberName={person.name} className="h-[34px] rounded-full px-3.5 text-sm" />
        </span>
      </div>
      {intro === "failed" && (
        <p role="alert" className="text-xs text-destructive">
          Couldn&apos;t send that. Please try again.
        </p>
      )}
    </div>
  );
}

/**
 * A people card's members as a horizontal, snapping carousel: swipe (or
 * scroll, or Tab through the buttons) to see the next one. The member in view
 * snaps to the centre, with its neighbours peeking in either side. Its own swipes never change the Spotlight card
 * (data-spotlight-carousel is skipped by the deck's swipe handling).
 */
function PeopleCarousel({
  people,
  intros,
  onIntroduce,
  onEngage,
  onFollow,
}: {
  people: SpotlightPerson[];
  intros: Record<string, IntroState>;
  onIntroduce: (person: SpotlightPerson) => void;
  onEngage: () => void;
  onFollow: () => void;
}) {
  const track = useRef<HTMLDivElement>(null);
  const [active, setActive] = useState(0);
  const stepWidth = () => {
    const first = track.current?.firstElementChild as HTMLElement | null;
    return first ? first.offsetWidth + 12 : 0; // gap-3
  };
  const onScroll = () => {
    const el = track.current;
    const step = stepWidth();
    if (!el || !step) return;
    setActive(Math.min(people.length - 1, Math.max(0, Math.round(el.scrollLeft / step))));
  };
  /** Arrows and dots: scroll the carousel to a member (the snap keeps it aligned). */
  const scrollToMember = (position: number) => {
    const el = track.current;
    if (!el) return;
    const target = Math.min(people.length - 1, Math.max(0, position));
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    el.scrollTo({ left: target * stepWidth(), behavior: reduce ? "auto" : "smooth" });
  };
  return (
    <div className="flex flex-col gap-2">
      <div
        ref={track}
        onScroll={onScroll}
        data-spotlight-carousel
        role="list"
        aria-label="Members"
        // Centre snapping (2026-12-12): equal padding either side lets the first and last
        // member centre too, and both neighbours peek in around the one in the middle.
        className={cn(
          "-mx-4 flex snap-x snap-mandatory gap-3 overflow-x-auto overscroll-x-contain [scrollbar-width:none] [&::-webkit-scrollbar]:hidden",
          people.length > 1 ? "px-[10%]" : "px-4",
        )}
      >
        {people.map((person, position) => (
          <PersonSlide
            key={person.id}
            person={person}
            position={position}
            total={people.length}
            intro={intros[person.id]}
            onIntroduce={onIntroduce}
            onEngage={onEngage}
            onFollow={onFollow}
          />
        ))}
      </div>
      {people.length > 1 && (
        <div className="flex items-center justify-center gap-1">
          {/* Arrows for mouse and trackpad (no swipe there); touch screens just swipe. */}
          <button
            type="button"
            onClick={() => scrollToMember(active - 1)}
            disabled={active === 0}
            aria-label="Previous member"
            className="hidden h-7 w-7 items-center justify-center rounded-full text-muted-foreground transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-30 [@media(hover:hover)]:inline-flex [@media(hover:hover)]:hover:bg-foreground/5"
          >
            <ChevronLeft className="h-4 w-4" aria-hidden="true" />
          </button>
          {/* Dots: where you are, and a click (or tap) jumps to that member. */}
          {people.map((person, position) => (
            <button
              key={person.id}
              type="button"
              onClick={() => scrollToMember(position)}
              aria-label={`Show member ${position + 1} of ${people.length}`}
              aria-current={position === active ? "true" : undefined}
              className="flex h-6 items-center px-0.5 focus:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <span
                className={cn("block h-1.5 rounded-full transition-all", position === active ? "w-4 bg-primary" : "w-1.5 bg-foreground/20")}
              />
            </button>
          ))}
          <button
            type="button"
            onClick={() => scrollToMember(active + 1)}
            disabled={active === people.length - 1}
            aria-label="Next member"
            className="hidden h-7 w-7 items-center justify-center rounded-full text-muted-foreground transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-30 [@media(hover:hover)]:inline-flex [@media(hover:hover)]:hover:bg-foreground/5"
          >
            <ChevronRight className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>
      )}
    </div>
  );
}

export function SpotlightConversation({
  card,
  titleId,
  careerStage,
  intros,
  hasNext,
  onEngage,
  onNext,
  onOptOut,
  onHelpPick,
  onIntroduce,
  onFollow,
}: {
  card: SpotlightCard;
  titleId: string;
  careerStage: string | null;
  /** Send-a-hello state per member id, for this page view. */
  intros: Record<string, IntroState>;
  /** Whether another card follows: "Not now" / "Later" only show then (× closes the last one). */
  hasNext: boolean;
  onEngage: () => void;
  onNext: () => void;
  onOptOut: () => void;
  onHelpPick: (mode: HelpMode) => void;
  onIntroduce: (person: SpotlightPerson) => void;
  onFollow: () => void;
}) {
  const people = card.people ?? [];
  const primaryHelp = primaryHelpMode(careerStage);

  return (
    <div className="flex flex-col gap-3">
      {/* Plain text: no bubbles or panels (removed on request, 2026-12-12). */}
      <div className="flex flex-col gap-1">
        <DialogPrimitive.Title id={titleId} className="text-base font-semibold leading-snug">
          {card.title}
        </DialogPrimitive.Title>
        {card.body && <p className="text-sm text-muted-foreground">{card.body}</p>}
      </div>

      {people.length > 0 ? (
        <PeopleCarousel people={people} intros={intros} onIntroduce={onIntroduce} onEngage={onEngage} onFollow={onFollow} />
      ) : (
        card.items.length > 0 && (
          <ul className="divide-y divide-foreground/10">
            {card.items.map((item) => (
              <li key={item.id}>
                <Link
                  href={item.href}
                  onClick={onEngage}
                  className="flex items-center gap-3 py-2.5 transition-colors [@media(hover:hover)]:hover:text-primary"
                >
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm font-medium">{item.title}</span>
                    {item.subtitle && <span className="block truncate text-xs text-muted-foreground">{item.subtitle}</span>}
                  </span>
                  <ChevronRight className="h-4 w-4 flex-shrink-0 text-muted-foreground" aria-hidden="true" />
                </Link>
              </li>
            ))}
          </ul>
        )
      )}

      {/* Reply chips: the card's actions. A people card's members carry their own, so it only
          gets "Not now". "Not now" / "Later" (moving on) only show when another card follows. */}
      {(people.length === 0 || hasNext) && (
        <div className="flex flex-wrap justify-end gap-2" role="group" aria-label="Replies">
          {people.length > 0 ? (
            <ReplyChip onClick={onNext}>Not now</ReplyChip>
          ) : card.kind === "launch" ? (
            <>
              <ReplyChip primary={primaryHelp === "need"} onClick={() => onHelpPick("need")}>
                <HandHelping className="h-4 w-4" aria-hidden="true" />
                Need help?
              </ReplyChip>
              <ReplyChip primary={primaryHelp === "can"} onClick={() => onHelpPick("can")}>
                <HandHeart className="h-4 w-4" aria-hidden="true" />
                Can help?
              </ReplyChip>
              {hasNext && <ReplyChip onClick={onNext}>Not now</ReplyChip>}
            </>
          ) : (
            <>
              {card.action && (
                <ReplyChip primary href={card.action.href} onClick={onEngage}>
                  {card.action.label}
                </ReplyChip>
              )}
              {card.seeAll && (
                <ReplyChip primary={!card.action} href={card.seeAll.href} onClick={onEngage}>
                  {card.seeAll.label}
                </ReplyChip>
              )}
              {hasNext && <ReplyChip onClick={onNext}>{isRepeatingKind(card.kind) ? "Later" : "Not now"}</ReplyChip>}
              {isRepeatingKind(card.kind) && <ReplyChip onClick={onOptOut}>Don&apos;t remind me</ReplyChip>}
            </>
          )}
        </div>
      )}
    </div>
  );
}
