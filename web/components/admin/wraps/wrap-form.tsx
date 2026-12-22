"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { WRAP_CARD_MESSAGE_MAX, WRAP_CARD_MESSAGE_SOFT, WRAP_CLOSING_MAX, WRAP_TITLE_MAX } from "@/lib/validation/wrap";
import { personalizeCardHeadline, wrapCardHeadline } from "@/lib/wrap";
import { WrapCardView } from "@/components/wrap/wrap-card-view";
import { wrapAdminRequest } from "./admin-fetch";

export type WrapFormValues = {
  title: string;
  activityStart: string;
  activityEnd: string;
  showStart: string;
  showEnd: string;
  closingMessage: string;
  cardMessage: string;
};

/** Create (no `wrapId`) or edit a wrap. Dates are whole days, UTC, and both ends are included. */
export function WrapForm({
  wrapId,
  initial,
  previewName,
}: {
  wrapId?: string;
  initial: WrapFormValues;
  /** The admin's own name, filled into {name} in the card preview. */
  previewName?: string | null;
}) {
  const router = useRouter();
  const [values, setValues] = useState(initial);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);

  // The card message starts as the default headline; while the admin hasn't changed it, it follows the title.
  const setTitle = (event: React.ChangeEvent<HTMLInputElement>) => {
    const title = event.target.value;
    setValues((prev) => ({
      ...prev,
      title,
      cardMessage: prev.cardMessage === wrapCardHeadline({ title: prev.title }) ? wrapCardHeadline({ title }) : prev.cardMessage,
    }));
  };

  const set = (key: keyof WrapFormValues) => (event: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) =>
    setValues((prev) => ({ ...prev, [key]: event.target.value }));

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    setSaving(true);
    setError(null);
    setSaved(false);
    try {
      const body = { ...values, closingMessage: values.closingMessage || null, cardMessage: values.cardMessage || null };
      if (wrapId) {
        await wrapAdminRequest(`/api/admin/wraps/${wrapId}`, "PATCH", body);
        setSaved(true);
        router.refresh();
      } else {
        const created = (await wrapAdminRequest("/api/admin/wraps", "POST", body)) as { id: string };
        router.push(`/admin/wraps/${created.id}`);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't save the wrap.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <form onSubmit={submit} className="flex flex-col gap-4">
      <div className="flex flex-col gap-2">
        <Label htmlFor="wrap-title">Title</Label>
        <Input
          id="wrap-title"
          value={values.title}
          onChange={setTitle}
          maxLength={WRAP_TITLE_MAX}
          placeholder="Your 2026 on NASIHA"
          required
        />
      </div>
      <fieldset className="grid gap-4 sm:grid-cols-2">
        <legend className="mb-2 text-sm font-medium">Activity period (what the wrap counts)</legend>
        <div className="flex flex-col gap-2">
          <Label htmlFor="wrap-activity-start">First day</Label>
          <Input id="wrap-activity-start" type="date" value={values.activityStart} onChange={set("activityStart")} required />
        </div>
        <div className="flex flex-col gap-2">
          <Label htmlFor="wrap-activity-end">Last day</Label>
          <Input id="wrap-activity-end" type="date" value={values.activityEnd} onChange={set("activityEnd")} required />
        </div>
      </fieldset>
      <fieldset className="grid gap-4 sm:grid-cols-2">
        <legend className="mb-2 text-sm font-medium">Show window (when members see it, once launched)</legend>
        <div className="flex flex-col gap-2">
          <Label htmlFor="wrap-show-start">First day</Label>
          <Input id="wrap-show-start" type="date" value={values.showStart} onChange={set("showStart")} required />
        </div>
        <div className="flex flex-col gap-2">
          <Label htmlFor="wrap-show-end">Last day</Label>
          <Input id="wrap-show-end" type="date" value={values.showEnd} onChange={set("showEnd")} required />
        </div>
      </fieldset>
      <div className="flex flex-col gap-2">
        <Label htmlFor="wrap-card-message">Card message</Label>
        <Input
          id="wrap-card-message"
          value={values.cardMessage}
          onChange={set("cardMessage")}
          maxLength={WRAP_CARD_MESSAGE_MAX}
          aria-describedby="wrap-card-message-count"
        />
        <div className="flex flex-wrap items-start justify-between gap-2 text-xs text-muted-foreground">
          <p className="max-w-prose">
            The only text on the card members see on their dashboard and What&apos;s New. <code>{"{name}"}</code> becomes each
            member&apos;s first name. If you clear it, the card says &ldquo;
            {wrapCardHeadline({ title: values.title || "Your wrap" })}&rdquo;.
          </p>
          <p id="wrap-card-message-count" className={values.cardMessage.length > WRAP_CARD_MESSAGE_SOFT ? "font-medium text-amber-600" : ""}>
            {values.cardMessage.length} / {WRAP_CARD_MESSAGE_MAX}
            {values.cardMessage.length > WRAP_CARD_MESSAGE_SOFT && " · may wrap to 3 lines on phones"}
          </p>
        </div>
        {/* Live preview: exactly the card members get, with the admin's own first name in {name}. */}
        <div className="flex flex-col gap-1.5">
          <p className="text-xs font-medium text-muted-foreground">Preview</p>
          <div className="max-w-xl">
            <WrapCardView
              preview
              headline={personalizeCardHeadline(
                values.cardMessage.trim() || wrapCardHeadline({ title: values.title || "Your wrap" }),
                previewName,
              )}
            />
          </div>
        </div>
      </div>
      <div className="flex flex-col gap-2">
        <Label htmlFor="wrap-closing">Closing message (optional)</Label>
        <Textarea
          id="wrap-closing"
          value={values.closingMessage}
          onChange={set("closingMessage")}
          maxLength={WRAP_CLOSING_MAX}
          rows={3}
          placeholder="Thank you for being part of NASIHA this year."
        />
      </div>
      <p className="text-xs text-muted-foreground">Dates are in UTC and include both the first and the last day.</p>
      {error && (
        <p className="text-sm text-destructive" role="alert">
          {error}
        </p>
      )}
      {saved && <p className="text-sm text-muted-foreground">Saved.</p>}
      <div>
        <Button type="submit" disabled={saving}>
          {saving ? "Saving…" : wrapId ? "Save changes" : "Create draft"}
        </Button>
      </div>
    </form>
  );
}
