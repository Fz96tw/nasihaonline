"use client";

import { useState } from "react";
import type { FieldValues, Path, PathValue, UseFormReturn } from "react-hook-form";
import { HandHelping } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { looksLikeHelpRequest } from "@/lib/help-request-hint";

type HelpFields = { title: string; isHelpRequest?: boolean; body?: string };

/**
 * "I'm asking for help" checkbox under the post text (§4.19), shared by the
 * new-post and edit-thread forms. Ticking it makes the thread a help request
 * wherever it's posted: Help wanted badge and filter, and the Spotlight help
 * card. In the Need help forum it's always on (`locked`).
 *
 * While unticked, if the title or text reads like a request for help, a hint
 * offers to tick it, or (new posts only) to move the post to Need help.
 */
export function HelpRequestField<T extends FieldValues & HelpFields>({
  form,
  locked = false,
  onMoveToNeedHelp,
}: {
  form: UseFormReturn<T>;
  /** Need help forum: shown ticked and disabled. */
  locked?: boolean;
  /** Offered in the hint when the form can switch its destination forum. */
  onMoveToNeedHelp?: () => void;
}) {
  const [hintDismissed, setHintDismissed] = useState(false);
  const field = "isHelpRequest" as Path<T>;
  const checked = locked || form.watch(field) === true;
  const title = (form.watch("title" as Path<T>) as string | undefined) ?? "";
  const body = (form.watch("body" as Path<T>) as string | undefined) ?? "";
  const showHint = !checked && !hintDismissed && looksLikeHelpRequest(title, body);

  function setChecked(value: boolean) {
    form.setValue(field, value as PathValue<T, Path<T>>, { shouldDirty: true });
  }

  return (
    <div className="flex flex-col gap-2">
      <label className="flex items-start gap-2 text-sm">
        <Checkbox
          checked={checked}
          disabled={locked}
          onCheckedChange={(value) => setChecked(value === true)}
          className="mt-0.5"
          aria-describedby="help-request-description"
        />
        <span>
          <span className="font-medium">I&apos;m asking for help</span>
          <span id="help-request-description" className="block text-muted-foreground">
            {locked
              ? "Every Need help post is a request for help."
              : "Shows your post as Help wanted and suggests it to members who know the field you tag."}
          </span>
        </span>
      </label>

      {showHint && (
        <div className="flex flex-col gap-2 rounded-md border border-primary/20 bg-primary/5 px-3 py-2 text-sm">
          <p className="flex items-start gap-2 text-muted-foreground">
            <HandHelping className="mt-0.5 h-4 w-4 shrink-0 text-primary" />
            <span>
              <span className="font-medium text-foreground">Asking for help?</span> Mark your post as a request for help
              so members who can help see it.
            </span>
          </p>
          <div className="flex flex-wrap gap-2">
            <Button type="button" size="sm" onClick={() => setChecked(true)}>
              Mark as asking for help
            </Button>
            {onMoveToNeedHelp && (
              <Button type="button" size="sm" variant="outline" onClick={onMoveToNeedHelp}>
                Move to Need help
              </Button>
            )}
            <Button type="button" size="sm" variant="ghost" onClick={() => setHintDismissed(true)}>
              No thanks
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}
