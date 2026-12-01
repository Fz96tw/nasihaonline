"use client";

import { Maximize2 } from "lucide-react";
import { useState } from "react";

import { Dialog, DialogContent, DialogTitle, DialogTrigger } from "@/components/ui/dialog";

/**
 * An image linked from another site (see lib/pasted-images.ts's
 * isExternalImageUrl), rendered in place of its URL in a post/message body —
 * same click-to-enlarge thumbnail as a pasted image. If the image fails to
 * load (removed, hotlink-blocked, not really an image), it falls back to the
 * plain link so the reader still gets the URL.
 */
export function ExternalImage({ url, alt }: { url: string; alt?: string }) {
  const [failed, setFailed] = useState(false);

  if (failed) {
    return (
      <a href={url} target="_blank" rel="noopener noreferrer nofollow" className="font-medium text-primary underline-offset-4 hover:underline">
        {alt || url}
      </a>
    );
  }

  return (
    <Dialog>
      <DialogTrigger asChild>
        <button type="button" className="group relative my-1 inline-block cursor-zoom-in">
          {/* eslint-disable-next-line @next/next/no-img-element -- arbitrary external host, not something next/image can allowlist. */}
          <img
            src={url}
            alt={alt ?? ""}
            loading="lazy"
            referrerPolicy="no-referrer"
            onError={() => setFailed(true)}
            className="block max-h-80 max-w-full rounded-md border object-contain"
          />
          <span className="absolute bottom-1.5 right-1.5 rounded-md bg-black/60 p-1 text-white opacity-80 transition-opacity group-hover:opacity-100">
            <Maximize2 className="h-3.5 w-3.5" />
          </span>
        </button>
      </DialogTrigger>
      <DialogContent className="max-w-[95vw] border-none bg-transparent p-0 shadow-none sm:rounded-lg">
        <DialogTitle className="sr-only">{alt || "Image preview"}</DialogTitle>
        {/* eslint-disable-next-line @next/next/no-img-element -- arbitrary external host, not something next/image can allowlist. */}
        <img src={url} alt={alt ?? ""} referrerPolicy="no-referrer" className="mx-auto max-h-[90vh] max-w-full rounded-md object-contain" />
      </DialogContent>
    </Dialog>
  );
}
