"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Loader2, Users } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { getCsrfToken } from "@/lib/csrf-client";
import { openToMembersWarnings } from "@/lib/open-to-members-warnings";

/**
 * Host/admin "Open to all members" action on a restricted event's page — the
 * one-way switch to members-only (PRD §4.6). The confirm dialog says what
 * changes and what carries over, plus a warning for anything already on the
 * event (recording, chat transcript, discussion) that members will be able
 * to see. All rules are enforced by POST /api/events/:id/open-to-members.
 */
export function OpenToMembersButton({
  eventId,
  title,
  hasRecordings,
  hasChatTranscript,
  hasDiscussion,
}: {
  eventId: string;
  title: string;
  hasRecordings: boolean;
  hasChatTranscript: boolean;
  hasDiscussion: boolean;
}) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const warnings = openToMembersWarnings({ hasRecordings, hasChatTranscript, hasDiscussion });

  async function handleOpen() {
    setPending(true);
    setError(null);
    try {
      const csrfToken = await getCsrfToken();
      const res = await fetch(`/api/events/${eventId}/open-to-members`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-csrf-token": csrfToken },
        body: JSON.stringify({}),
      });
      if (!res.ok) {
        const payload = await res.json().catch(() => null);
        throw new Error(typeof payload?.error === "string" ? payload.error : "Something went wrong.");
      }
      setOpen(false);
      router.refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Something went wrong.");
    } finally {
      setPending(false);
    }
  }

  return (
    <div className="flex flex-col items-start gap-1">
      <Button size="sm" variant="outline" onClick={() => setOpen(true)}>
        <Users className="mr-1.5 h-4 w-4" />
        Open to all members
      </Button>
      {error && <p className="text-xs text-destructive">{error}</p>}

      <AlertDialog open={open} onOpenChange={(next) => (!pending ? setOpen(next) : null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Open &quot;{title}&quot; to all members?</AlertDialogTitle>
            <AlertDialogDescription asChild>
              <div className="flex flex-col gap-2 text-sm text-muted-foreground">
                <p>
                  It becomes a members-only event: listed on the events page and calendar, and any member can RSVP
                  and join. Members get the usual new-event announcement. It won&apos;t be open to the public.
                </p>
                <p>
                  Your invited members, their RSVPs, co-hosts and external guests all stay as they are, and none of
                  them are emailed again. You can&apos;t make it restricted again afterwards.
                </p>
                {warnings.length > 0 && (
                  <ul className="list-disc pl-5 font-medium text-foreground">
                    {warnings.map((warning) => (
                      <li key={warning}>{warning}</li>
                    ))}
                  </ul>
                )}
              </div>
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={pending}>Never mind</AlertDialogCancel>
            <AlertDialogAction
              disabled={pending}
              onClick={(e) => {
                e.preventDefault();
                void handleOpen();
              }}
            >
              {pending && <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />}
              Open to all members
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
