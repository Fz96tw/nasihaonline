"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { EyeOff, Loader2 } from "lucide-react";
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
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { getCsrfToken } from "@/lib/csrf-client";

/**
 * Takes a live Library item back down (see unpublishKnowledgeItem) — shown
 * on /library/[id] to its contributor and Stewards/admins. Lands back on the
 * same URL, which now renders the item's contributor-only preview with an
 * "Unpublished" banner.
 */
export function UnpublishLibraryItemButton({
  itemId,
  title,
  isOwnItem,
}: {
  itemId: string;
  title: string;
  /** False when a Steward/admin is unpublishing someone else's item — adjusts the copy. */
  isOwnItem: boolean;
}) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleUnpublish() {
    setPending(true);
    setError(null);
    try {
      const csrfToken = await getCsrfToken();
      const res = await fetch(`/api/library/${itemId}/unpublish`, {
        method: "POST",
        headers: { "x-csrf-token": csrfToken },
      });
      if (!res.ok) {
        const payload = await res.json().catch(() => null);
        throw new Error(typeof payload?.error === "string" ? payload.error : "Something went wrong.");
      }
      setOpen(false);
      // Same URL — the server render now returns the preview, whose
      // "Unpublished" banner is the confirmation.
      router.refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Something went wrong.");
    } finally {
      setPending(false);
    }
  }

  return (
    <AlertDialog open={open} onOpenChange={(next) => (!pending ? setOpen(next) : null)}>
      <AlertDialogTrigger asChild>
        <Button type="button" size="sm" variant="outline">
          <EyeOff className="mr-1.5 h-3.5 w-3.5" />
          Unpublish
        </Button>
      </AlertDialogTrigger>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Unpublish &quot;{title}&quot;?</AlertDialogTitle>
          <AlertDialogDescription>
            It will be hidden from the Library, search and the feed, and its discussion will be hidden too.{" "}
            {isOwnItem ? "You" : "The contributor"} can still see and edit it. Nothing is deleted, and Knowledge Hours
            already earned stay. To republish, edit it and submit it for review — a Steward will review it again.
          </AlertDialogDescription>
        </AlertDialogHeader>
        {error && <p className="text-sm text-destructive">{error}</p>}
        <AlertDialogFooter>
          <AlertDialogCancel disabled={pending}>Cancel</AlertDialogCancel>
          <AlertDialogAction
            disabled={pending}
            onClick={(e) => {
              e.preventDefault();
              handleUnpublish();
            }}
          >
            {pending && <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />}
            Unpublish
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
