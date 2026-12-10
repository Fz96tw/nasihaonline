"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { LocalDateTime } from "@/components/local-date-time";
import { getCsrfToken } from "@/lib/csrf-client";

/** Start/stop the Your Nasiha launch tile — SiteSettings.helpButtonsLaunchedAt (§4.19). */
export function LaunchTileForm({ launchedAt, endsAt }: { launchedAt: string | null; endsAt: string | null }) {
  const router = useRouter();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const running = !!launchedAt && !!endsAt && new Date(endsAt).getTime() > Date.now();

  async function save(next: boolean) {
    const message = next
      ? "Start the launch tile now? Every member will see it up to twice over the next 60 days."
      : "Stop the launch tile? Members won't see it again unless you start it anew.";
    if (!window.confirm(message)) return;
    setSaving(true);
    setError(null);
    try {
      const csrfToken = await getCsrfToken();
      const res = await fetch("/api/admin/community-engagement", {
        method: "PATCH",
        headers: { "Content-Type": "application/json", "x-csrf-token": csrfToken },
        body: JSON.stringify({ helpButtonsLaunched: next }),
      });
      if (!res.ok) throw new Error();
      router.refresh();
    } catch {
      setError("Couldn't save. Please try again.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="flex flex-col gap-3">
      <p className="text-sm">
        {running ? (
          <>
            Running since <LocalDateTime iso={launchedAt!} dateOnly />, until <LocalDateTime iso={endsAt!} dateOnly />.
          </>
        ) : launchedAt ? (
          <>
            Ended. Last started <LocalDateTime iso={launchedAt} dateOnly />.
          </>
        ) : (
          "Not started."
        )}
      </p>
      <div className="flex gap-2">
        <Button type="button" disabled={saving} onClick={() => save(true)}>
          {launchedAt ? "Restart now" : "Start now"}
        </Button>
        {running && (
          <Button type="button" variant="outline" disabled={saving} onClick={() => save(false)}>
            Stop
          </Button>
        )}
      </div>
      {error && <p className="text-sm text-destructive">{error}</p>}
    </div>
  );
}
