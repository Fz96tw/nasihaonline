"use client";

import { useEffect, useRef, useState } from "react";
import { HandHeart, HandHelping, Megaphone, UserRoundPen, X } from "lucide-react";
import { HelpChoicesDialog } from "@/components/help/help-choices";
import { postCardAction } from "@/components/spotlight/card-actions";
import { ReplyChip } from "@/components/spotlight/spotlight-conversation";
import { trackSpotlight } from "@/lib/analytics";
import { primaryHelpMode, type HelpMode } from "@/lib/help-choices";
import { cardKeyType, type SpotlightCard } from "@/lib/spotlight";

// The onboarding or launch card at the top of What's New's All feed (PRD
// §4.19, 1.14). It replaced the automatic Spotlight pop-up: the one card due
// (lib/spotlight.ts selectNudge) sits inline, and nothing floats over the
// feed. Its schedule is counted per member, so it holds on every device:
// - × is "later": it counts a showing, so the card comes back on its next
//   scheduled showing (onboarding [0, 3, 7] days etc.), and not before;
// - its button counts a showing too (tapping without finishing isn't done);
// - "Don't remind me" stops an onboarding card for good;
// - the launch card's Need help? / Can help? end it, and open the same
//   choices as the + menu.

export function SpotlightNudge({
  card,
  careerStage,
  interestAreas,
}: {
  card: SpotlightCard;
  careerStage: string | null;
  interestAreas: string[];
}) {
  const [hidden, setHidden] = useState(false);
  const [helpMode, setHelpMode] = useState<HelpMode | null>(null);
  const tracked = useRef(false);
  const cardType = cardKeyType(card.key);
  const isLaunch = card.kind === "launch";
  const primaryHelp = primaryHelpMode(careerStage);
  const titleId = `spotlight-nudge-${cardType}`;

  useEffect(() => {
    if (tracked.current) return;
    tracked.current = true;
    trackSpotlight("card-viewed", { cardType, careerStage, source: "feed" });
  }, [cardType, careerStage]);

  function later() {
    setHidden(true);
    postCardAction(card.key, "shown");
    trackSpotlight("card-later", { cardType, careerStage, source: "feed" });
  }

  function optOut() {
    setHidden(true);
    postCardAction(card.key, "opted_out");
    trackSpotlight("card-opted-out", { cardType, careerStage, source: "feed" });
  }

  /** The card's own button: a showing, and acted (which alone doesn't end an onboarding card). */
  function engage() {
    postCardAction(card.key, "shown");
    postCardAction(card.key, "acted");
    trackSpotlight("card-clicked", { cardType, careerStage, source: "feed" });
  }

  function pickHelp(mode: HelpMode) {
    setHidden(true);
    postCardAction(card.key, "acted");
    trackSpotlight(mode === "need" ? "need-help" : "can-help", { careerStage, source: "feed" });
    setHelpMode(mode);
  }

  const Icon = isLaunch ? Megaphone : UserRoundPen;

  return (
    <>
      {!hidden && (
        <section
          data-spotlight-nudge={cardType}
          aria-labelledby={titleId}
          className="flex flex-col gap-3 rounded-[10px] border border-primary/30 bg-primary/[0.04] p-4"
        >
          <div className="flex items-start gap-3">
            <Icon className="mt-0.5 h-5 w-5 flex-shrink-0 text-primary" aria-hidden="true" />
            <div className="flex min-w-0 flex-1 flex-col gap-1">
              {card.eyebrow && (
                <p className="text-xs font-semibold uppercase tracking-wide text-primary">{card.eyebrow}</p>
              )}
              <h2 id={titleId} className="text-base font-semibold leading-snug">
                {card.title}
              </h2>
              {card.body && <p className="text-sm text-muted-foreground">{card.body}</p>}
            </div>
            <button
              type="button"
              aria-label="Later"
              title="Later"
              onClick={later}
              className="-m-1 flex-shrink-0 rounded-full p-1 text-muted-foreground focus:outline-none focus-visible:ring-2 focus-visible:ring-ring [@media(hover:hover)]:hover:bg-accent [@media(hover:hover)]:hover:text-foreground"
            >
              <X className="h-4 w-4" aria-hidden="true" />
            </button>
          </div>

          <div className="flex flex-wrap justify-end gap-2" role="group" aria-label="Replies">
            {isLaunch ? (
              <>
                <ReplyChip primary={primaryHelp === "need"} onClick={() => pickHelp("need")}>
                  <HandHelping className="h-4 w-4" aria-hidden="true" />
                  Need help?
                </ReplyChip>
                <ReplyChip primary={primaryHelp === "can"} onClick={() => pickHelp("can")}>
                  <HandHeart className="h-4 w-4" aria-hidden="true" />
                  Can help?
                </ReplyChip>
              </>
            ) : (
              <>
                <ReplyChip onClick={optOut}>Don&apos;t remind me</ReplyChip>
                {card.action && (
                  <ReplyChip primary href={card.action.href} onClick={engage}>
                    {card.action.label}
                  </ReplyChip>
                )}
              </>
            )}
          </div>
        </section>
      )}

      <HelpChoicesDialog
        mode={helpMode}
        interestAreas={interestAreas}
        onOpenChange={(next) => {
          if (!next) setHelpMode(null);
        }}
      />
    </>
  );
}
