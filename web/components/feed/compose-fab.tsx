"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { BookPlus, CalendarPlus, ClipboardCheck, HandHeart, HandHelping, MessageSquarePlus, PenLine, Plus, Send } from "lucide-react";
import type { LucideIcon } from "lucide-react";
import { cn } from "@/lib/utils";
import type { HelpMode } from "@/lib/help-choices";
import { LAUNCH_CARD_KEY } from "@/lib/spotlight";
import { trackSpotlight } from "@/lib/analytics";
import { HelpChoicesDialog } from "@/components/help/help-choices";
import { postCardAction } from "@/components/spotlight/card-actions";

// Get help / Offer help (§4.19) open the Need help? / Can help? choices in a
// dialog, so they carry a mode instead of an href.
const ACTIONS: ({ label: string; icon: LucideIcon } & ({ href: string } | { help: HelpMode }))[] = [
  { label: "Get help", help: "need", icon: HandHelping },
  { label: "Offer help", help: "can", icon: HandHeart },
  { label: "Create a post", href: "/post/new", icon: MessageSquarePlus },
  { label: "Write a blog", href: "/library/new?type=blog_post", icon: PenLine },
  { label: "Add to library", href: "/library/new", icon: BookPlus },
  { label: "Request peer review", href: "/review-feedback/new", icon: ClipboardCheck },
  { label: "Schedule an event", href: "/calendar/new", icon: CalendarPlus },
  { label: "Message a member", href: "/inbox/new", icon: Send },
];

const FROSTED =
  "border border-white/40 bg-primary/10 shadow-lg shadow-primary/10 backdrop-blur-md backdrop-saturate-150 dark:border-white/15 dark:bg-primary/20";

const actionClasses = cn(
  FROSTED,
  "flex items-center gap-2 rounded-full py-2 pl-3 pr-4 text-sm font-medium text-foreground transition-transform [@media(hover:hover)]:hover:scale-105 motion-reduce:transition-none",
);

/**
 * Floating frosted "compose" button on What's New. Fans out into the main
 * post/create actions so a member who wants to write a post can pick
 * an audience and category up front (/post/new).
 */
export function ComposeFab({ help }: { help?: { interestAreas: string[]; careerStage: string | null } } = {}) {
  const [open, setOpen] = useState(false);
  const [helpMode, setHelpMode] = useState<HelpMode | null>(null);
  // Get help / Offer help need the member's interests (passed by What's New).
  const actions = help ? ACTIONS : ACTIONS.filter((action) => "href" in action);

  function openHelp(mode: HelpMode) {
    setOpen(false);
    setHelpMode(mode);
    trackSpotlight(mode === "need" ? "need-help" : "can-help", { careerStage: help?.careerStage, source: "compose" });
    // Clicking either ends the Spotlight launch card (the server ignores this
    // outside the launch window).
    postCardAction(LAUNCH_CARD_KEY, "acted");
  }
  const rootRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    // "click", not "pointerdown": on touch devices a scroll gesture starts
    // with a pointerdown on the feed, which would close the menu mid-scroll.
    // A scroll never fires click. Capture phase so iOS Safari still delivers
    // it for non-interactive targets.
    function onOutsideClick(event: MouseEvent) {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false);
    }
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") setOpen(false);
    }
    document.addEventListener("click", onOutsideClick, true);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("click", onOutsideClick, true);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

  // pointer-events-none on the wrapper and list: their boxes span the whole
  // (invisible, when closed) menu column above the button, which would
  // otherwise swallow taps on whatever is under it, e.g. the right-hand
  // What's New filter pills on a short phone screen. Only the button and,
  // while open, the menu items take taps.
  return (
    <>
    <div
      ref={rootRef}
      className="pointer-events-none fixed bottom-5 right-4 z-40 flex flex-col items-end gap-3 sm:bottom-8 sm:right-8"
    >
      <ul className="pointer-events-none flex flex-col items-end gap-2" aria-hidden={!open}>
        {actions.map((action, index) => (
          <li
            key={action.label}
            className={cn(
              "transition-all duration-200 ease-out motion-reduce:transition-none",
              open ? "pointer-events-auto translate-y-0 opacity-100" : "pointer-events-none translate-y-3 opacity-0",
            )}
            style={{ transitionDelay: open ? `${(actions.length - 1 - index) * 40}ms` : "0ms" }}
          >
            {"href" in action ? (
              <Link href={action.href} tabIndex={open ? 0 : -1} className={actionClasses}>
                <action.icon className="h-4 w-4" aria-hidden="true" />
                {action.label}
              </Link>
            ) : (
              <button
                type="button"
                tabIndex={open ? 0 : -1}
                className={actionClasses}
                onClick={() => openHelp(action.help)}
              >
                <action.icon className="h-4 w-4" aria-hidden="true" />
                {action.label}
              </button>
            )}
          </li>
        ))}
      </ul>

      <button
        type="button"
        onClick={() => setOpen((prev) => !prev)}
        aria-expanded={open}
        aria-label={open ? "Close compose menu" : "Compose"}
        className={cn(
          FROSTED,
          "pointer-events-auto relative flex h-14 w-14 items-center justify-center rounded-full text-primary transition-transform hover:scale-105 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring motion-reduce:transition-none",
        )}
      >
        {!open && (
          <span
            aria-hidden="true"
            className="absolute inset-0 -z-10 animate-ping rounded-full bg-primary/20 [animation-duration:2.5s] motion-reduce:hidden"
          />
        )}
        <Plus
          className={cn("h-6 w-6 transition-transform duration-200 motion-reduce:transition-none", open && "rotate-45")}
          aria-hidden="true"
        />
      </button>
    </div>
    {help && (
      <HelpChoicesDialog
        mode={helpMode}
        interestAreas={help.interestAreas}
        onOpenChange={(next) => {
          if (!next) setHelpMode(null);
        }}
      />
    )}
    </>
  );
}
