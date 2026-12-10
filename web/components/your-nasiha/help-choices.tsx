"use client";

import Link from "next/link";
import { ArrowLeft, ChevronRight, HandHeart, HandHelping } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { helpChoices, primaryHelpMode, type HelpMode } from "@/lib/engagement-cards";
import { cn } from "@/lib/utils";

const MODE_TITLE: Record<HelpMode, string> = { need: "Need help?", can: "Can help?" };
const MODE_DESCRIPTION: Record<HelpMode, string> = {
  need: "Find a mentor or a reviewer, or ask the community.",
  can: "Answer review calls, guide members, or let members know you're available.",
};

/** The Need help? / Can help? pair (§3.4). Whichever fits the career stage is styled as primary. */
export function HelpButtons({
  careerStage,
  onPick,
  className,
}: {
  careerStage: string | null;
  onPick: (mode: HelpMode) => void;
  className?: string;
}) {
  const primary = primaryHelpMode(careerStage);
  return (
    <div className={cn("grid grid-cols-2 gap-2", className)}>
      <Button type="button" variant={primary === "need" ? "default" : "outline"} onClick={() => onPick("need")}>
        <HandHelping className="mr-1.5 h-4 w-4" aria-hidden="true" />
        Need help?
      </Button>
      <Button type="button" variant={primary === "can" ? "default" : "outline"} onClick={() => onPick("can")}>
        <HandHeart className="mr-1.5 h-4 w-4" aria-hidden="true" />
        Can help?
      </Button>
    </div>
  );
}

/** The destinations behind Need help? or Can help? (Phase 1: existing routes). */
export function HelpChoicesList({
  mode,
  interestAreas,
  onNavigate,
}: {
  mode: HelpMode;
  interestAreas: string[];
  onNavigate?: () => void;
}) {
  return (
    <ul className="flex flex-col gap-1.5">
      {helpChoices(mode, interestAreas).map((choice) => (
        <li key={choice.href}>
          <Link
            href={choice.href}
            onClick={onNavigate}
            className="flex items-center gap-3 rounded-[10px] border bg-card px-3 py-2.5 text-left transition-colors [@media(hover:hover)]:hover:bg-accent"
          >
            <span className="min-w-0 flex-1">
              <span className="block text-sm font-medium">{choice.label}</span>
              <span className="block text-xs text-muted-foreground">{choice.description}</span>
            </span>
            <ChevronRight className="h-4 w-4 flex-shrink-0 text-muted-foreground" aria-hidden="true" />
          </Link>
        </li>
      ))}
    </ul>
  );
}

/** Inline panel for the Your Nasiha list: a back button, the heading and the choices. */
export function HelpChoicesPanel({
  mode,
  interestAreas,
  onBack,
  onNavigate,
}: {
  mode: HelpMode;
  interestAreas: string[];
  onBack: () => void;
  onNavigate?: () => void;
}) {
  return (
    <div className="flex flex-col gap-3">
      <button
        type="button"
        onClick={onBack}
        className="flex items-center gap-1 self-start text-sm text-muted-foreground [@media(hover:hover)]:hover:text-foreground"
      >
        <ArrowLeft className="h-4 w-4" aria-hidden="true" />
        Back
      </button>
      <div>
        <h3 className="text-base font-semibold">{MODE_TITLE[mode]}</h3>
        <p className="text-sm text-muted-foreground">{MODE_DESCRIPTION[mode]}</p>
      </div>
      <HelpChoicesList mode={mode} interestAreas={interestAreas} onNavigate={onNavigate} />
    </div>
  );
}

/** The same choices as a dialog, opened from the + menu and the launch tile. */
export function HelpChoicesDialog({
  mode,
  interestAreas,
  onOpenChange,
}: {
  /** null = closed. */
  mode: HelpMode | null;
  interestAreas: string[];
  onOpenChange: (open: boolean) => void;
}) {
  return (
    <Dialog open={mode !== null} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-[420px] rounded-[10px]">
        {mode && (
          <>
            <DialogHeader>
              <DialogTitle>{MODE_TITLE[mode]}</DialogTitle>
              <DialogDescription>{MODE_DESCRIPTION[mode]}</DialogDescription>
            </DialogHeader>
            <HelpChoicesList mode={mode} interestAreas={interestAreas} onNavigate={() => onOpenChange(false)} />
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}
