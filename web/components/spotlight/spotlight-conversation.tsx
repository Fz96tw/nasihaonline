"use client";

import { useEffect, useState, type ReactNode } from "react";
import Link from "next/link";
import * as DialogPrimitive from "@radix-ui/react-dialog";
import { AnimatePresence, motion, useReducedMotion, type Variants } from "framer-motion";
import { Check, ChevronRight, HandHeart, HandHelping, Hand, Loader2, MapPin, MessageCircle, Sparkles } from "lucide-react";
import { Avatar } from "@/components/ui/avatar";
import type { IntroduceResult } from "@/components/spotlight/card-actions";
import { primaryHelpMode, type HelpMode } from "@/lib/help-choices";
import { STAGGER_MS, TYPING_MS, isRepeatingKind, type SpotlightCard, type SpotlightPerson } from "@/lib/spotlight";
import { cn } from "@/lib/utils";

// The conversational inside of a Spotlight card (§4.19, 1.12): the card
// "speaks" in message bubbles. A typing indicator shows first, then the
// message and every following line appear one after another. Actions are
// reply chips. People cards show one member at a time, with no avatar.

export type IntroState = "sending" | IntroduceResult;

/** Three bouncing dots in a bubble, like someone typing. */
function TypingDots() {
  return (
    <div data-spotlight-typing className="flex w-fit items-center gap-1 rounded-2xl rounded-tl-sm bg-primary/10 px-3.5 py-3" aria-hidden="true">
      {[0, 150, 300].map((delay) => (
        <span
          key={delay}
          className="h-1.5 w-1.5 rounded-full bg-primary/60 motion-safe:animate-bounce"
          style={{ animationDelay: `${delay}ms` }}
        />
      ))}
    </div>
  );
}

/** Whether the typing dots are still showing for this card. Reduced motion: never. */
function useTyping(cardKey: string): boolean {
  const reduceMotion = useReducedMotion();
  const [typing, setTyping] = useState(!reduceMotion);
  useEffect(() => {
    if (reduceMotion) {
      setTyping(false);
      return;
    }
    setTyping(true);
    const timer = window.setTimeout(() => setTyping(false), TYPING_MS);
    return () => window.clearTimeout(timer);
  }, [cardKey, reduceMotion]);
  return typing;
}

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

function SharedTags({ label, tags }: { label: string; tags: string[] }) {
  if (tags.length === 0) return null;
  return (
    <div>
      <p className="text-xs font-medium text-muted-foreground">{label}</p>
      <ul className="mt-1 flex flex-wrap gap-1.5">
        {tags.map((tag) => (
          <li key={tag} className="rounded-full bg-primary/10 px-2.5 py-0.5 text-xs font-medium text-primary">
            {tag}
          </li>
        ))}
      </ul>
    </div>
  );
}

/** One member on a people card: avatar, name, location, what you share. */
function PersonPanel({ person, position, total }: { person: SpotlightPerson; position: number; total: number }) {
  return (
    <div data-spotlight-person className="rounded-2xl border border-foreground/10 bg-background/50 p-3">
      <div className="flex items-start gap-3">
        <Avatar name={person.name} src={person.avatarUrl} size="md" className="flex-shrink-0" />
        <div className="min-w-0 flex-1">
          <p className="truncate text-base font-semibold">{person.name}</p>
          {person.location && (
            <p className="mt-0.5 flex items-center gap-1 text-xs text-muted-foreground">
              <MapPin className="h-3.5 w-3.5 flex-shrink-0" aria-hidden="true" />
              {person.location}
            </p>
          )}
        </div>
        <span className="flex-shrink-0 text-xs tabular-nums text-muted-foreground">
          {position + 1} of {total}
        </span>
      </div>
      {person.note && <p className="mt-2 text-xs font-medium text-primary">{person.note}</p>}
      <div className="mt-2 flex flex-col gap-1.5">
        <SharedTags label="Interests in common" tags={person.sharedInterests} />
        <SharedTags label="Expertise in common" tags={person.sharedExpertise} />
      </div>
    </div>
  );
}

const lineVariants: Variants = {
  hidden: { opacity: 0, y: 8 },
  shown: { opacity: 1, y: 0 },
};

export function SpotlightConversation({
  card,
  person,
  titleId,
  careerStage,
  intro,
  onEngage,
  onNext,
  onOptOut,
  onHelpPick,
  onIntroduce,
}: {
  card: SpotlightCard;
  /** The member showing on a people card. */
  person: number;
  titleId: string;
  careerStage: string | null;
  /** Introduce-yourself state for the member showing, if any. */
  intro: IntroState | undefined;
  onEngage: () => void;
  onNext: () => void;
  onOptOut: () => void;
  onHelpPick: (mode: HelpMode) => void;
  onIntroduce: (person: SpotlightPerson) => void;
}) {
  const typing = useTyping(card.key);
  const reduceMotion = useReducedMotion();
  const people = card.people ?? [];
  const current = people[person];
  const primaryHelp = primaryHelpMode(careerStage);

  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
        <Sparkles className="h-3.5 w-3.5 text-primary" aria-hidden="true" />
        Spotlight · {card.eyebrow}
      </div>

      {/* The message and replies are laid out (invisible) while the dots show, so
          the sheet opens at its full height instead of growing once they appear. */}
      <div className="relative">
        {typing && (
          <div className="absolute left-0 top-0 z-10">
            <TypingDots />
          </div>
        )}
        <motion.div
          className={cn("flex flex-col gap-2", typing && "pointer-events-none")}
          initial={reduceMotion ? false : "hidden"}
          animate={typing ? "hidden" : "shown"}
          transition={{ staggerChildren: STAGGER_MS / 1000 }}
        >
          <motion.div variants={lineVariants} className="w-fit max-w-[95%] rounded-2xl rounded-tl-sm bg-primary/10 px-3.5 py-2.5">
            <DialogPrimitive.Title id={titleId} className="text-[15px] font-medium leading-snug">
              {card.title}
            </DialogPrimitive.Title>
          </motion.div>
          {card.body && (
            <motion.p variants={lineVariants} className="w-fit max-w-[95%] rounded-2xl rounded-tl-sm bg-primary/10 px-3.5 py-2 text-sm text-muted-foreground">
              {card.body}
            </motion.p>
          )}

          {current ? (
            <motion.div variants={lineVariants} className="mt-1">
              <AnimatePresence mode="wait" initial={false}>
                <motion.div
                  key={current.id}
                  initial={reduceMotion ? false : { opacity: 0, x: 24 }}
                  animate={{ opacity: 1, x: 0 }}
                  exit={reduceMotion ? undefined : { opacity: 0, x: -24 }}
                  transition={{ duration: 0.18 }}
                >
                  <PersonPanel person={current} position={person} total={people.length} />
                </motion.div>
              </AnimatePresence>
            </motion.div>
          ) : (
            card.items.length > 0 && (
              <ul className="mt-1 flex flex-col gap-1.5">
                {card.items.map((item) => (
                  <motion.li key={item.id} variants={lineVariants}>
                    <Link
                      href={item.href}
                      onClick={onEngage}
                      className="flex items-center gap-3 rounded-xl border border-foreground/10 bg-background/50 px-3 py-2.5 transition-colors [@media(hover:hover)]:hover:bg-accent"
                    >
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-sm font-medium">{item.title}</span>
                        {item.subtitle && <span className="block truncate text-xs text-muted-foreground">{item.subtitle}</span>}
                      </span>
                      <ChevronRight className="h-4 w-4 flex-shrink-0 text-muted-foreground" aria-hidden="true" />
                    </Link>
                  </motion.li>
                ))}
              </ul>
            )
          )}

          {/* Reply chips: the card's actions. */}
          <motion.div variants={lineVariants} className="mt-2 flex flex-wrap justify-end gap-2" role="group" aria-label="Replies">
            {current ? (
              <>
                {current.conversationHref ? (
                  // Already in touch: open the existing thread instead of introducing again.
                  <ReplyChip primary href={current.conversationHref} onClick={onEngage}>
                    <MessageCircle className="h-4 w-4" aria-hidden="true" />
                    Open conversation
                  </ReplyChip>
                ) : intro === "sent" ? (
                  <span data-intro-sent className="inline-flex items-center gap-1.5 rounded-full bg-primary/10 px-3.5 py-1.5 text-sm font-medium text-primary">
                    <Check className="h-4 w-4" aria-hidden="true" />
                    Sent! They&apos;ll find it in their Inbox
                  </span>
                ) : intro === "rate-limited" ? (
                  <span role="status" className="text-sm text-muted-foreground">
                    You&apos;ve sent a lot of introductions. Try again later.
                  </span>
                ) : (
                  <ReplyChip primary disabled={intro === "sending"} onClick={() => onIntroduce(current)}>
                    {intro === "sending" ? (
                      <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                    ) : (
                      <Hand className="h-4 w-4" aria-hidden="true" />
                    )}
                    Introduce yourself
                  </ReplyChip>
                )}
                <ReplyChip onClick={onNext}>{person < people.length - 1 ? "Next person" : "Maybe later"}</ReplyChip>
              </>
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
                <ReplyChip onClick={onNext}>Not now</ReplyChip>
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
                <ReplyChip onClick={onNext}>{isRepeatingKind(card.kind) ? "Later" : "Not now"}</ReplyChip>
                {isRepeatingKind(card.kind) && <ReplyChip onClick={onOptOut}>Don&apos;t remind me</ReplyChip>}
              </>
            )}
          </motion.div>
          {intro === "failed" && (
            <p role="alert" className="text-right text-xs text-destructive">
              Couldn&apos;t send that. Please try again.
            </p>
          )}
        </motion.div>
      </div>
    </div>
  );
}
