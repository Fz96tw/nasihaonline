"use client";

import type { ReactNode } from "react";
import Link from "next/link";
import type { IntroduceResult } from "@/components/spotlight/card-actions";
import type { SpotlightPerson } from "@/lib/spotlight";
import { chipClassName } from "@/components/ui/chip";
import { cn } from "@/lib/utils";

// Shared pieces of Spotlight cards (§4.19): reply chips (the cards' actions,
// on the Spotlight tab's rails and the All feed's onboarding card) and the
// pills for what a member shares with the viewer.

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
  // The shared pill look, also on What's New feed rows' actions.
  const className = chipClassName(primary ? "primary" : "outline");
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
 * All of a member's pills in one wrapping row, outline only: what they're open to (the viewer's match first),
 * then shared interests and expertise (blue), then, on New members, their other ones (grey).
 */
export function MemberPills({ person }: { person: SpotlightPerson }) {
  const { openTo, sharedInterests, sharedExpertise } = person;
  const otherInterests = person.otherInterests ?? [];
  const otherExpertise = person.otherExpertise ?? [];
  if (openTo.length + sharedInterests.length + sharedExpertise.length + otherInterests.length + otherExpertise.length === 0) return null;
  // Outline only, never filled (they sit inside the speech bubble): blue for what matches the viewer, grey for the rest.
  const pill = "rounded-full border px-2.5 py-0.5 text-xs font-medium";
  const matched = "border-primary/50 text-primary";
  const other = "border-foreground/15 text-muted-foreground";
  return (
    <ul className="flex flex-wrap gap-1.5" aria-label="About this member">
      {openTo.map((item) => (
        <li key={`o:${item.label}`} className={cn(pill, item.match ? matched : other)}>
          <span className="sr-only">Open to: </span>
          {item.label}
        </li>
      ))}
      {sharedInterests.map((tag) => (
        <li key={`i:${tag}`} className={cn(pill, matched)}>
          <span className="sr-only">Interest in common: </span>
          {tag}
        </li>
      ))}
      {sharedExpertise.map((tag) => (
        <li key={`e:${tag}`} className={cn(pill, matched)}>
          <span className="sr-only">Expertise in common: </span>
          {tag}
        </li>
      ))}
      {otherInterests.map((tag) => (
        <li key={`oi:${tag}`} className={cn(pill, other)}>
          <span className="sr-only">Interest: </span>
          {tag}
        </li>
      ))}
      {otherExpertise.map((tag) => (
        <li key={`oe:${tag}`} className={cn(pill, other)}>
          <span className="sr-only">Expertise: </span>
          {tag}
        </li>
      ))}
    </ul>
  );
}
