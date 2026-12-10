"use client";

import { useHasMounted } from "@/lib/use-has-mounted";
import type { EngagementCard } from "@/lib/engagement-cards";

/** "Thu 7:00 PM" in the viewer's own time zone (rendered after mount — see LocalDateTime). */
function shortTime(iso: string): string {
  const date = new Date(iso);
  const day = date.toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric" });
  const time = date.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });
  return `${day}, ${time}`;
}

/** A card's detail lines plus any proposed/start times. Shared by the tile and the list. */
export function CardDetail({ card, compact = false }: { card: EngagementCard; compact?: boolean }) {
  const hasMounted = useHasMounted();
  const lines = card.lines.slice(0, 3);
  return (
    <div className={compact ? "text-xs text-muted-foreground" : "text-sm text-muted-foreground"}>
      {lines.map((line, index) => (
        <p key={index} className={compact ? "line-clamp-2" : undefined}>
          {line}
        </p>
      ))}
      {hasMounted && card.times && card.times.length > 0 && (
        <p className="mt-0.5">
          {card.timesLabel ? `${card.timesLabel}: ` : ""}
          {card.times.map(shortTime).join(" · ")}
        </p>
      )}
    </div>
  );
}
