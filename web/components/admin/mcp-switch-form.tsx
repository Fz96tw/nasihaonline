"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Switch } from "@/components/ui/switch";
import { getCsrfToken } from "@/lib/csrf-client";

/** Site-wide on/off for members' AI assistant (MCP) access — SiteSettings.mcpEnabled. */
export function McpSwitchForm({ initialEnabled }: { initialEnabled: boolean }) {
  const router = useRouter();
  const [enabled, setEnabled] = useState(initialEnabled);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function change(next: boolean) {
    const message = next
      ? "Turn on AI assistant access for all members?"
      : "Turn off AI assistant access? Every connected assistant will be refused immediately.";
    if (!window.confirm(message)) return;
    setSaving(true);
    setError(null);
    try {
      const csrfToken = await getCsrfToken();
      const res = await fetch("/api/admin/ai-assistants", {
        method: "PATCH",
        headers: { "Content-Type": "application/json", "x-csrf-token": csrfToken },
        body: JSON.stringify({ mcpEnabled: next }),
      });
      if (!res.ok) throw new Error();
      setEnabled(next);
      router.refresh();
    } catch {
      setError("Couldn't save. Please try again.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="flex flex-col gap-2">
      <label className="flex items-center justify-between gap-4">
        <span>
          <span className="block font-medium">Allow members to connect AI assistants</span>
          <span className="block text-sm text-muted-foreground">
            {enabled ? "On — members can use NASIHA from Claude, ChatGPT and other MCP clients." : "Off — every AI assistant request is refused."}
          </span>
        </span>
        <Switch checked={enabled} disabled={saving} onCheckedChange={change} aria-label="Allow members to connect AI assistants" />
      </label>
      {error && <p className="text-sm text-destructive">{error}</p>}
    </div>
  );
}
