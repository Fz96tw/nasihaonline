"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import {
  AlertDialog,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { InviteePicker } from "@/components/members/invitee-picker";
import type { WrapAction, WrapPhase, WrapStatusValue } from "@/lib/wrap";
import { wrapAdminRequest } from "./admin-fetch";

type PilotMember = { id: string; name: string | null; avatarUrl: string | null };

/**
 * The lifecycle buttons for one wrap: Start/update pilot (member picker),
 * Launch to everyone or Relaunch, End now, and Withdraw (after a confirm).
 * Only the buttons the wrap's state allows are shown; the server enforces the
 * same rules and its message is shown when it refuses.
 */
export function WrapLifecycle({
  wrapId,
  status,
  phase,
  pilotMembers,
  cardResetAt,
}: {
  wrapId: string;
  status: WrapStatusValue;
  phase: WrapPhase;
  pilotMembers: PilotMember[];
  /** When an admin last pressed "Show the card again", as an ISO string (null: never). */
  cardResetAt: string | null;
}) {
  const router = useRouter();
  const [memberIds, setMemberIds] = useState(pilotMembers.map((m) => m.id));
  const [busy, setBusy] = useState<WrapAction | "reshow" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [confirmWithdraw, setConfirmWithdraw] = useState(false);
  const [confirmReshow, setConfirmReshow] = useState(false);

  async function run(action: WrapAction | "reshow") {
    setBusy(action);
    setError(null);
    try {
      await wrapAdminRequest(`/api/admin/wraps/${wrapId}/actions`, "POST", action === "pilot" ? { action, memberIds } : { action });
      router.refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Something went wrong.");
    } finally {
      setBusy(null);
    }
  }

  const canPilot = status === "draft" || status === "pilot";
  const canLaunch = status === "draft" || status === "pilot" || status === "withdrawn";
  const canEnd = status === "live" && phase !== "ended";
  const canWithdraw = status === "pilot" || status === "live" || status === "ended";
  const canReshow = phase === "pilot" || phase === "scheduled" || phase === "showing";

  return (
    <div className="flex flex-col gap-5">
      {canPilot && (
        <div className="flex flex-col gap-2">
          <p className="text-sm font-medium">Pilot members</p>
          <p className="text-sm text-muted-foreground">
            During a pilot only these members (and admins) can see the wrap. Launching to everyone clears the stats cached during the pilot.
          </p>
          <InviteePicker
            value={memberIds}
            onChange={setMemberIds}
            knownMembers={pilotMembers.map((m) => ({ id: m.id, name: m.name ?? "Member", avatarUrl: m.avatarUrl }))}
          />
          <div>
            <Button variant="outline" onClick={() => run("pilot")} disabled={busy !== null}>
              {busy === "pilot" ? "Saving…" : status === "pilot" ? "Update pilot members" : "Start pilot"}
            </Button>
          </div>
        </div>
      )}

      <div className="flex flex-wrap gap-2">
        {canLaunch && (
          <Button onClick={() => run("launch")} disabled={busy !== null}>
            {busy === "launch" ? "Launching…" : status === "withdrawn" ? "Relaunch" : "Launch to everyone"}
          </Button>
        )}
        {canEnd && (
          <Button variant="outline" onClick={() => run("end")} disabled={busy !== null}>
            {busy === "end" ? "Ending…" : "End now"}
          </Button>
        )}
        {canReshow && (
          <Button variant="outline" onClick={() => setConfirmReshow(true)} disabled={busy !== null}>
            {busy === "reshow" ? "Showing…" : "Show the card again"}
          </Button>
        )}
        {canWithdraw && (
          <Button variant="destructive" onClick={() => setConfirmWithdraw(true)} disabled={busy !== null}>
            Withdraw
          </Button>
        )}
      </div>
      {canReshow && cardResetAt && (
        <p className="text-sm text-muted-foreground">
          Card last shown again {new Date(cardResetAt).toLocaleString()}.
        </p>
      )}

      <AlertDialog open={confirmReshow} onOpenChange={setConfirmReshow}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Show the card again?</AlertDialogTitle>
            <AlertDialogDescription>
              Everyone who dismissed this wrap&apos;s card will see it again on their dashboard and What&apos;s New. Anyone who
              dismisses it after this stays dismissed.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter className="gap-2 sm:gap-2">
            <Button variant="outline" onClick={() => setConfirmReshow(false)}>
              Cancel
            </Button>
            <Button
              onClick={() => {
                setConfirmReshow(false);
                void run("reshow");
              }}
            >
              Show it again
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {error && (
        <p className="text-sm text-destructive" role="alert">
          {error}
        </p>
      )}

      <AlertDialog open={confirmWithdraw} onOpenChange={setConfirmWithdraw}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Withdraw this wrap?</AlertDialogTitle>
            <AlertDialogDescription>
              Members will no longer see it anywhere, including pilot members. Admins still can. You can edit it and relaunch it later, which
              recomputes every member&apos;s numbers.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter className="gap-2 sm:gap-2">
            <Button variant="outline" onClick={() => setConfirmWithdraw(false)}>
              Cancel
            </Button>
            <Button
              variant="destructive"
              onClick={() => {
                setConfirmWithdraw(false);
                void run("withdraw");
              }}
            >
              Withdraw
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
