"use client";

import { useState, type ReactNode } from "react";
import { Button } from "@/components/ui/button";

/**
 * Optional hero/cover image picker shared by the library, peer-review, event
 * and survey forms: shows the saved image, a file input to replace it, and a
 * Remove button. Removing a saved image is a pending choice (`removed`) the
 * form sends as `removeHeroImage=true` on save; a newly picked file always
 * wins over it.
 */
export function HeroImageField({
  id,
  label = "Hero image (optional)",
  currentUrl,
  file,
  onFileChange,
  removed,
  onRemovedChange,
  removeLabel = "Remove image",
  removedNote = "The current image will be removed when you save.",
  children,
}: {
  id: string;
  label?: string;
  /** The saved image's display URL; null/undefined when there isn't one (or it's not removable, e.g. a survey's default cover). */
  currentUrl?: string | null;
  file: File | null;
  onFileChange: (file: File | null) => void;
  removed: boolean;
  onRemovedChange: (removed: boolean) => void;
  removeLabel?: string;
  removedNote?: string;
  /** Extra hint lines under the field. */
  children?: ReactNode;
}) {
  // Bumped to remount (and so clear) the file input when its chosen file is removed.
  const [inputKey, setInputKey] = useState(0);
  const showsCurrent = Boolean(currentUrl) && !removed && !file;

  function handleRemove() {
    onFileChange(null);
    setInputKey((key) => key + 1);
    if (currentUrl) onRemovedChange(true);
  }

  return (
    <div className="flex flex-col gap-2">
      <label htmlFor={id} className="text-sm font-medium">
        {label}
      </label>
      {showsCurrent && (
        // eslint-disable-next-line @next/next/no-img-element -- MinIO-proxied URL, see Avatar's same rationale
        <img src={currentUrl!} alt="Current image" className="h-32 w-full max-w-xs rounded-md object-cover" />
      )}
      <input
        key={inputKey}
        id={id}
        type="file"
        accept="image/jpeg,image/png,image/webp"
        onChange={(e) => onFileChange(e.target.files?.[0] ?? null)}
        className="text-sm text-muted-foreground file:mr-3 file:rounded-md file:border-0 file:bg-secondary file:px-3 file:py-1.5 file:text-sm file:font-medium file:text-secondary-foreground"
      />
      {(file || showsCurrent) && (
        <div>
          <Button type="button" variant="outline" size="sm" onClick={handleRemove}>
            {removeLabel}
          </Button>
        </div>
      )}
      {showsCurrent && <p className="text-xs text-muted-foreground">Choose a new file to replace the current image.</p>}
      {removed && !file && (
        <p className="text-xs text-muted-foreground">
          {removedNote}{" "}
          <button type="button" className="underline" onClick={() => onRemovedChange(false)}>
            Undo
          </button>
        </p>
      )}
      {children}
    </div>
  );
}

/** Review-step summary line for a HeroImageField. */
export function heroImageSummary(file: File | null, hasCurrent: boolean, removed: boolean): string {
  if (file) return file.name;
  if (hasCurrent) return removed ? "Current image will be removed" : "Current image kept";
  return "None";
}
