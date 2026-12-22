"use client";

import { useState } from "react";
import { CheckCircle2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { chipClassName } from "@/components/ui/chip";
import { getCsrfToken } from "@/lib/csrf-client";

/**
 * Toggles the current member's RSVP for an event (§4.6). Shared between
 * /calendar's event list and /events' members-only card CTA — both just
 * differ in what they do with `onToggled`'s meetingUrl (the calendar list
 * reveals it inline; /events never receives one, since getEventsForViewer
 * doesn't select it).
 */
export function RsvpButton({
  eventId,
  rsvped,
  onToggled,
  size = "sm",
  chip = false,
}: {
  eventId: string;
  rsvped: boolean;
  /** "xs" for compact contexts like the What's New feed row; every other caller keeps the default. */
  size?: "xs" | "sm";
  /** The pill look of Spotlight / What's New row actions (components/ui/chip.ts); other pages keep the Button. */
  chip?: boolean;
  onToggled: (result: { rsvped: boolean; meetingUrl: string | null; livekitRoomName: string | null; attendeeCount?: number }) => void;
}) {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function toggle() {
    setPending(true);
    setError(null);
    try {
      const csrfToken = await getCsrfToken();
      const res = await fetch(`/api/events/${eventId}/rsvp`, {
        method: "POST",
        headers: { "x-csrf-token": csrfToken },
      });
      if (!res.ok) {
        const payload = await res.json().catch(() => null);
        throw new Error(typeof payload?.error === "string" ? payload.error : "Something went wrong.");
      }
      const result = await res.json();
      onToggled(result);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Something went wrong.");
    } finally {
      setPending(false);
    }
  }

  if (chip) {
    return (
      <div className="flex flex-col items-start gap-1 sm:items-end">
        <button type="button" disabled={pending} onClick={toggle} className={chipClassName(rsvped ? "outline" : "primary")}>
          {rsvped ? (
            <>
              <CheckCircle2 className="h-4 w-4 text-emerald-600" aria-hidden="true" />
              You&apos;re going
            </>
          ) : (
            "RSVP"
          )}
        </button>
        {error ? <p className="text-xs text-destructive">{error}</p> : null}
      </div>
    );
  }

  return (
    <div className="flex flex-col items-start gap-1 sm:items-end">
      <Button
        size={size}
        variant={rsvped ? "outline" : "default"}
        disabled={pending}
        onClick={toggle}
      >
        {rsvped ? (
          <>
            <CheckCircle2 className={size === "xs" ? "mr-1 h-3.5 w-3.5 text-emerald-600" : "mr-1.5 h-4 w-4 text-emerald-600"} />
            You&apos;re going
          </>
        ) : (
          "RSVP"
        )}
      </Button>
      {error ? <p className="text-xs text-destructive">{error}</p> : null}
    </div>
  );
}

/** Shown above an event's description for a member who hasn't RSVP'd yet, so they know what RSVP gets them. */
export function RsvpBlurb({ className }: { className?: string }) {
  return (
    <p className={className ?? "text-sm text-muted-foreground"}>
      RSVP to receive an email with the link to join the event.
    </p>
  );
}
