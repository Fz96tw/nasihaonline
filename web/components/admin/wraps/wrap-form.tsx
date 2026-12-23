"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import {
  WRAP_CARD_BODY_MAX,
  WRAP_CARD_BODY_SOFT,
  WRAP_CARD_GREETING_MAX,
  WRAP_CARD_SIGNOFF_MAX,
  WRAP_CLOSING_MAX,
  WRAP_TITLE_MAX,
} from "@/lib/validation/wrap";
import { personalizeCard, wrapCardText } from "@/lib/wrap";
import { DEFAULT_CLOSING_MESSAGE } from "@/lib/wrap-slides";
import { WrapCardView } from "@/components/wrap/wrap-card-view";
import { wrapAdminRequest } from "./admin-fetch";

export type WrapFormValues = {
  title: string;
  activityStart: string;
  activityEnd: string;
  showStart: string;
  showEnd: string;
  closingMessage: string;
  cardGreeting: string;
  cardBody: string;
  cardSignoff: string;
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

  const set = (key: keyof WrapFormValues) => (event: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) =>
    setValues((prev) => ({ ...prev, [key]: event.target.value }));

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    setSaving(true);
    setError(null);
    setSaved(false);
    try {
      const body = {
        ...values,
        closingMessage: values.closingMessage || null,
        cardGreeting: values.cardGreeting || null,
        cardBody: values.cardBody || null,
        cardSignoff: values.cardSignoff || null,
      };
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
          onChange={set("title")}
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
      <fieldset className="flex flex-col gap-3 rounded-md border p-4">
        <legend className="px-1 text-sm font-medium">Card (dashboard and What&apos;s New)</legend>
        <p className="text-xs text-muted-foreground">
          <code>{"{name}"}</code> becomes each member&apos;s first name and <code>{"{title}"}</code> the wrap&apos;s title, in any of
          these. A blank greeting or body uses the default shown in the preview.
        </p>
        <CardField id="wrap-card-greeting" label="Greeting" value={values.cardGreeting} max={WRAP_CARD_GREETING_MAX} onChange={set("cardGreeting")} />
        <CardField
          id="wrap-card-body"
          label="Body"
          value={values.cardBody}
          max={WRAP_CARD_BODY_MAX}
          soft={WRAP_CARD_BODY_SOFT}
          softNote="long on phones"
          multiline
          onChange={set("cardBody")}
        />
        <CardField
          id="wrap-card-signoff"
          label="Sign-off (optional)"
          value={values.cardSignoff}
          max={WRAP_CARD_SIGNOFF_MAX}
          placeholder="— The NASIHA team"
          onChange={set("cardSignoff")}
        />
        {/* Live preview: exactly the card members get, with the admin's own first name in {name}. */}
        <div className="flex flex-col gap-1.5">
          <p className="text-xs font-medium text-muted-foreground">Preview</p>
          <div className="max-w-xl">
            <WrapCardView
              preview
              card={personalizeCard(
                wrapCardText({ cardGreeting: values.cardGreeting, cardBody: values.cardBody, cardSignoff: values.cardSignoff }),
                previewName,
                values.title || "Your wrap",
              )}
            />
          </div>
        </div>
      </fieldset>
      <div className="flex flex-col gap-2">
        <Label htmlFor="wrap-closing">Closing message (optional: left empty, the thank-you slide shows the message below)</Label>
        <Textarea
          id="wrap-closing"
          value={values.closingMessage}
          onChange={set("closingMessage")}
          maxLength={WRAP_CLOSING_MAX}
          rows={5}
          placeholder={DEFAULT_CLOSING_MESSAGE}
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

/** One of the card's text fields, with a character counter (amber past `soft`). */
function CardField({
  id,
  label,
  value,
  max,
  soft,
  softNote,
  multiline = false,
  placeholder,
  onChange,
}: {
  id: string;
  label: string;
  value: string;
  max: number;
  soft?: number;
  softNote?: string;
  multiline?: boolean;
  placeholder?: string;
  onChange: (event: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => void;
}) {
  const over = soft !== undefined && value.length > soft;
  return (
    <div className="flex flex-col gap-1.5">
      <Label htmlFor={id}>{label}</Label>
      {multiline ? (
        <Textarea id={id} value={value} onChange={onChange} maxLength={max} rows={3} placeholder={placeholder} aria-describedby={`${id}-count`} />
      ) : (
        <Input id={id} value={value} onChange={onChange} maxLength={max} placeholder={placeholder} aria-describedby={`${id}-count`} />
      )}
      <p id={`${id}-count`} className={`self-end text-xs ${over ? "font-medium text-amber-600" : "text-muted-foreground"}`}>
        {value.length} / {max}
        {over && softNote ? ` · ${softNote}` : ""}
      </p>
    </div>
  );
}
