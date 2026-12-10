"use client";

import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import Link from "next/link";
import * as DialogPrimitive from "@radix-ui/react-dialog";
import { X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { trackYourNasiha } from "@/lib/analytics";
import {
  TILE_DAILY_CAP,
  TILE_DAILY_COOKIE,
  TILE_VISIT_STORAGE_KEY,
  cardKeyType,
  localDateStamp,
  parseDailyCount,
  type EngagementCard,
} from "@/lib/engagement-cards";
import { postCardAction } from "@/components/your-nasiha/card-actions";
import { CardDetail } from "@/components/your-nasiha/card-body";
import { HelpButtons } from "@/components/your-nasiha/help-choices";
import { useYourNasiha } from "@/components/your-nasiha/your-nasiha-provider";
import { cn } from "@/lib/utils";

/** The tile floats in this long after the page loads, so the feed paints first. */
const APPEAR_DELAY_MS = 1000;
/** A swipe past this share of the tile's width/height, or a fast flick, dismisses it. */
const SWIPE_DISTANCE_RATIO = 0.3;
const SWIPE_FLICK_SPEED = 0.6; // px per ms
/** Movement before a touch counts as a drag rather than a tap. */
const DRAG_SLOP_PX = 8;

type DismissMethod = "x" | "scrim" | "esc" | "swipe";

function readCookie(name: string): string | null {
  const match = document.cookie.match(new RegExp(`(?:^|; )${name}=([^;]*)`));
  return match ? decodeURIComponent(match[1]) : null;
}

/**
 * Checks the per-device limits (one tile per visit, at most 3 a day) and,
 * when one may show, claims the slot. Returns false when the tile must stay hidden.
 */
function claimTileSlot(): boolean {
  try {
    if (sessionStorage.getItem(TILE_VISIT_STORAGE_KEY)) return false;
    const today = localDateStamp(new Date());
    const shownToday = parseDailyCount(readCookie(TILE_DAILY_COOKIE), today);
    if (shownToday >= TILE_DAILY_CAP) return false;
    sessionStorage.setItem(TILE_VISIT_STORAGE_KEY, "1");
    document.cookie = `${TILE_DAILY_COOKIE}=${today}:${shownToday + 1}; path=/; max-age=${2 * 24 * 60 * 60}; samesite=lax`;
    return true;
  } catch {
    // Storage blocked (private mode etc.): fail closed rather than pop up on every visit.
    return false;
  }
}

/**
 * The centered "Your Nasiha" tile on What's New (§4.19, spec §3.1–3.2): one
 * card, floated in ~1s after load over a light scrim, as a modal dialog
 * (focus moves to the primary button and returns on close; Esc closes).
 * Dismissed by ×, a scrim click, Esc, or a swipe in any direction on touch.
 */
export function YourNasihaTile({ card, moreCount }: { card: EngagementCard; moreCount: number }) {
  const ctx = useYourNasiha();
  const careerStage = ctx?.careerStage ?? null;
  const [open, setOpen] = useState(false);
  const primaryRef = useRef<HTMLElement | null>(null);
  const methodRef = useRef<DismissMethod | null>(null);
  const actedRef = useRef(false);
  const cardType = cardKeyType(card.key);
  const isRepeating = card.kind === "onboarding" || card.kind === "launch";

  useEffect(() => {
    const timer = window.setTimeout(() => {
      if (!claimTileSlot()) return;
      setOpen(true);
      trackYourNasiha("tile-shown", { cardType, careerStage });
      // Onboarding/launch tiles count their showings for the spaced schedule.
      if (isRepeating) postCardAction(card.key, "shown");
    }, APPEAR_DELAY_MS);
    return () => window.clearTimeout(timer);
    // Once per mounted card.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [card.key]);

  function close(method: DismissMethod | null) {
    if (method && !actedRef.current) {
      methodRef.current = method;
      // Event tiles: never pop up again. Onboarding tiles: wait for the next
      // showing (already counted on show), so nothing more to write.
      if (!isRepeating) postCardAction(card.key, "dismissed");
      trackYourNasiha("tile-dismissed", { cardType, careerStage, method });
    }
    setOpen(false);
  }

  function onPrimaryClick() {
    actedRef.current = true;
    postCardAction(card.key, "acted");
    ctx?.removeActedCard(card.key);
    trackYourNasiha("tile-clicked", { cardType, careerStage });
    setOpen(false);
  }

  function onOptOut() {
    actedRef.current = true;
    postCardAction(card.key, "opted_out");
    ctx?.hideCard(card.key);
    trackYourNasiha("tile-dismissed", { cardType, careerStage, method: "opt-out" });
    setOpen(false);
  }

  function onMore() {
    actedRef.current = true;
    if (!isRepeating) postCardAction(card.key, "dismissed");
    trackYourNasiha("tile-more-clicked", { cardType, careerStage });
    setOpen(false);
    ctx?.setListOpen(true);
  }

  // --- swipe to dismiss (touch only) ---
  const dragRef = useRef<HTMLDivElement>(null);
  const drag = useRef<{ id: number; x: number; y: number; t: number; active: boolean } | null>(null);
  const [offset, setOffset] = useState<{ x: number; y: number; animate: boolean; flying: boolean }>({
    x: 0,
    y: 0,
    animate: false,
    flying: false,
  });

  function onPointerDown(event: ReactPointerEvent<HTMLDivElement>) {
    if (event.pointerType === "mouse" || offset.flying) return;
    drag.current = { id: event.pointerId, x: event.clientX, y: event.clientY, t: performance.now(), active: false };
  }

  function onPointerMove(event: ReactPointerEvent<HTMLDivElement>) {
    const state = drag.current;
    if (!state || state.id !== event.pointerId) return;
    const dx = event.clientX - state.x;
    const dy = event.clientY - state.y;
    if (!state.active) {
      if (Math.hypot(dx, dy) < DRAG_SLOP_PX) return;
      state.active = true;
      dragRef.current?.setPointerCapture(event.pointerId);
    }
    setOffset({ x: dx, y: dy, animate: false, flying: false });
  }

  function onPointerEnd(event: ReactPointerEvent<HTMLDivElement>) {
    const state = drag.current;
    drag.current = null;
    if (!state || state.id !== event.pointerId || !state.active) return;
    const dx = event.clientX - state.x;
    const dy = event.clientY - state.y;
    const rect = dragRef.current?.getBoundingClientRect();
    const width = rect?.width ?? 1;
    const height = rect?.height ?? 1;
    const elapsed = Math.max(1, performance.now() - state.t);
    const speed = Math.hypot(dx, dy) / elapsed;
    const farEnough = Math.abs(dx) > width * SWIPE_DISTANCE_RATIO || Math.abs(dy) > height * SWIPE_DISTANCE_RATIO;
    if (event.type === "pointerup" && (farEnough || speed > SWIPE_FLICK_SPEED)) {
      // Fly off the way it was going, then close.
      const scale = 1.5 * Math.max(window.innerWidth, window.innerHeight) / Math.max(1, Math.hypot(dx, dy));
      setOffset({ x: dx * scale, y: dy * scale, animate: true, flying: true });
      window.setTimeout(() => close("swipe"), 200);
      return;
    }
    setOffset({ x: 0, y: 0, animate: true, flying: false });
  }

  // Swallow the click that ends a drag, so a swipe that starts on the button doesn't follow it.
  function onClickCapture(event: React.MouseEvent) {
    if (offset.x !== 0 || offset.y !== 0) {
      event.preventDefault();
      event.stopPropagation();
    }
  }

  const titleId = `your-nasiha-tile-${cardType}`;

  return (
    <DialogPrimitive.Root
      open={open}
      onOpenChange={(next) => {
        if (!next) close(methodRef.current ?? "x");
      }}
    >
      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay className="fixed inset-0 z-50 bg-black/20 data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0" />
        {/* Centering wrapper: pointer-events-none so a click beside the tile reaches the scrim. */}
        <div className="pointer-events-none fixed inset-0 z-50 flex items-center justify-center p-4">
          <DialogPrimitive.Content
            data-no-swipe
            aria-labelledby={titleId}
            aria-describedby={undefined}
            onOpenAutoFocus={(event) => {
              event.preventDefault();
              primaryRef.current?.focus();
            }}
            onEscapeKeyDown={() => {
              methodRef.current = "esc";
            }}
            onPointerDownOutside={() => {
              methodRef.current = "scrim";
            }}
            className={cn(
              "pointer-events-auto w-full max-w-[400px] outline-none duration-[250ms]",
              "data-[state=open]:animate-in data-[state=open]:fade-in-0 data-[state=open]:zoom-in-95 data-[state=open]:slide-in-from-bottom-2",
              "data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=closed]:zoom-out-95",
              "motion-reduce:data-[state=open]:zoom-in-100 motion-reduce:data-[state=open]:slide-in-from-bottom-0 motion-reduce:data-[state=closed]:zoom-out-100",
            )}
          >
            <div
              ref={dragRef}
              onPointerDown={onPointerDown}
              onPointerMove={onPointerMove}
              onPointerUp={onPointerEnd}
              onPointerCancel={onPointerEnd}
              onClickCapture={onClickCapture}
              style={{
                transform: `translate3d(${offset.x}px, ${offset.y}px, 0) rotate(${offset.x / 40}deg)`,
                transition: offset.animate ? "transform 200ms ease-out, opacity 200ms ease-out" : "none",
                opacity: offset.flying ? 0 : 1,
                touchAction: "none",
              }}
              className="rounded-[10px] border bg-background p-5 shadow-xl"
            >
              <div className="mb-3 flex items-center justify-between">
                <span className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-primary">
                  <span className="h-2 w-2 rounded-full bg-primary" aria-hidden="true" />
                  Your Nasiha
                </span>
                <button
                  type="button"
                  onClick={() => {
                    methodRef.current = "x";
                    close("x");
                  }}
                  className="rounded-sm p-1 text-muted-foreground opacity-80 focus:outline-none focus-visible:ring-2 focus-visible:ring-ring [@media(hover:hover)]:hover:opacity-100"
                >
                  <X className="h-4 w-4" aria-hidden="true" />
                  <span className="sr-only">Dismiss</span>
                </button>
              </div>

              <DialogPrimitive.Title id={titleId} className="text-lg font-semibold leading-snug">
                {card.title}
              </DialogPrimitive.Title>
              <div className="mt-1">
                <CardDetail card={card} />
              </div>

              <div className="mt-4 flex flex-col gap-2">
                {card.action ? (
                  <Button asChild className="self-start">
                    <Link
                      href={card.action.href}
                      ref={(el) => {
                        primaryRef.current = el;
                      }}
                      onClick={onPrimaryClick}
                    >
                      {card.action.label} →
                    </Link>
                  </Button>
                ) : (
                  // The launch tile: Need help? / Can help? open the same choices as the list.
                  <div
                    ref={(el) => {
                      primaryRef.current = el?.querySelector("button") ?? null;
                    }}
                  >
                    <HelpButtons
                      careerStage={careerStage}
                      onPick={(mode) => {
                        actedRef.current = true;
                        trackYourNasiha("tile-clicked", { cardType, careerStage });
                        setOpen(false);
                        ctx?.openHelpDialog(mode, "tile");
                      }}
                    />
                  </div>
                )}
                {isRepeating && (
                  <button
                    type="button"
                    onClick={onOptOut}
                    className="self-start text-xs text-muted-foreground underline-offset-2 [@media(hover:hover)]:hover:underline"
                  >
                    Don&apos;t remind me
                  </button>
                )}
                {moreCount > 0 && (
                  <button
                    type="button"
                    onClick={onMore}
                    className="self-start text-sm font-medium text-primary underline-offset-2 [@media(hover:hover)]:hover:underline"
                  >
                    +{moreCount} more in Your Nasiha
                  </button>
                )}
              </div>
            </div>
          </DialogPrimitive.Content>
        </div>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}
