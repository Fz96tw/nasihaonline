import { Maximize2 } from "lucide-react";
import Link from "next/link";
import { Fragment, type ReactNode } from "react";

import { Dialog, DialogContent, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { HighlightText } from "@/components/highlight-text";
import { ExternalImage } from "@/components/shared/external-image";
import { VideoEmbed } from "@/components/shared/video-embed";
import { YoutubeEmbed } from "@/components/shared/youtube-embed";
import { extractYoutubeVideoId, youtubeEmbedUrl, youtubeThumbnailUrl } from "@/lib/youtube";
import { isExternalImageUrl, PASTED_IMAGE_PROXY_PREFIXES as IMAGE_PROXY_PREFIXES } from "@/lib/pasted-images";

// Matches, in priority order: a `![alt](url)` pasted-image token (see
// PastedImage/lib/use-paste-image-upload.ts — checked first since it would
// otherwise partially match the next alternative with a stray leading
// `!`), a markdown-style [label](url) link, or a bare absolute http(s)
// URL — all in the same left-to-right pass so any mix can appear in the
// same text. The image alternative's url isn't restricted to https? since
// our own upload endpoints return relative same-origin paths.
const LINK_PATTERN =
  /!\[([^\]]*)\]\(([^\s()]+)\)|\[([^\]]+)\]\((https?:\/\/[^\s()]+)\)|https?:\/\/[^\s<>"]+/g;

// Trailing punctuation that's almost always sentence punctuation, not part
// of the URL itself (e.g. "check https://example.com." at a sentence end).
// Only applies to bare URLs — markdown links have an explicit close paren.
const TRAILING_PUNCTUATION = /[.,;:!?)\]}]+$/;

// IMAGE_PROXY_PREFIXES (imported above as PASTED_IMAGE_PROXY_PREFIXES) is
// the only set of URL shapes a `![alt](url)` token is ever allowed to
// render as an actual <img> for — same-origin by construction (relative
// paths returned by uploadForumPostImage/uploadInboxMessageImage/
// uploadLibraryBodyImage's get*Url helpers in lib/storage.ts), never an
// arbitrary externally-hosted image. A hand-typed
// `![alt](https://evil.example/pixel.png)` falls through to ordinary link
// rendering instead — unless it's a linked external image (see
// isExternalImageUrl), which renders via ExternalImage, same as a bare one.

// A `![alt](url)` token whose url points at the meeting-request recording
// proxy (same route the quick-recording "done" page and inbox recording
// list already use to play back a MeetingRequestRecording) — checked
// against the image prefixes first (see linkifyText's imageUrl branch), so
// this only ever matches a token that isn't one of our own pasted images.
// Must stay in sync with lib/quick-recordings-server.ts's
// RECORDING_PROXY_URL_PATTERN, which authorizes linking this same url shape
// (shared video-sharing infrastructure).
const VIDEO_PROXY_PREFIXES = ["/api/inbox/meeting-requests/"];

function isVideoProxyUrl(url: string): boolean {
  return VIDEO_PROXY_PREFIXES.some((prefix) => url.startsWith(prefix)) && url.includes("/recording/");
}

/**
 * Whether `text` already carries a shared-video token — used client-side to
 * disable "Insert a video…" once one is present, so the composer can't even
 * form a body the server would reject (lib/quick-recordings-server.ts's "at
 * most one shared video" rule). A UX nicety mirroring countPastedImageTokens;
 * the real enforcement point stays server-side.
 */
export function hasVideoToken(text: string): boolean {
  const pattern = /!\[[^\]]*\]\(([^\s()]+)\)/g;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(text)) !== null) {
    if (isVideoProxyUrl(match[1])) return true;
  }
  return false;
}

/**
 * Count of `![alt](url)` tokens in `text` pointing at one of our own
 * image-upload proxies — used client-side (lib/use-paste-image-upload.ts)
 * to locally cap how many images a composer will let you paste. The real
 * enforcement point is server-side (lib/pasted-images-server.ts's
 * MAX_PASTED_IMAGES_PER_BODY); this is a UX nicety, not a security gate.
 */
export function countPastedImageTokens(text: string): number {
  const pattern = /!\[[^\]]*\]\(([^\s()]+)\)/g;
  let count = 0;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(text)) !== null) {
    if (IMAGE_PROXY_PREFIXES.some((prefix) => match![1].startsWith(prefix))) count++;
  }
  return count;
}

function renderImage(key: number, alt: string, url: string): ReactNode | null {
  if (!IMAGE_PROXY_PREFIXES.some((prefix) => url.startsWith(prefix))) return null;
  return (
    <Dialog key={key}>
      <DialogTrigger asChild>
        <button type="button" className="group relative my-1 inline-block cursor-zoom-in">
          {/* eslint-disable-next-line @next/next/no-img-element -- same-origin proxy path, not a remote host next/image can allowlist (see components/ui/avatar.tsx). */}
          <img src={url} alt={alt} loading="lazy" className="block max-h-80 max-w-full rounded-md border object-contain" />
          <span className="absolute bottom-1.5 right-1.5 rounded-md bg-black/60 p-1 text-white opacity-80 transition-opacity group-hover:opacity-100">
            <Maximize2 className="h-3.5 w-3.5" />
          </span>
        </button>
      </DialogTrigger>
      <DialogContent className="max-w-[95vw] border-none bg-transparent p-0 shadow-none sm:rounded-lg">
        <DialogTitle className="sr-only">{alt || "Image preview"}</DialogTitle>
        {/* eslint-disable-next-line @next/next/no-img-element -- same-origin proxy path, not a remote host next/image can allowlist (see components/ui/avatar.tsx). */}
        <img src={url} alt={alt} className="mx-auto max-h-[90vh] max-w-full rounded-md object-contain" />
      </DialogContent>
    </Dialog>
  );
}

function isYoutubeUrl(url: string): boolean {
  try {
    const { hostname } = new URL(url);
    const isYoutubeHost = hostname === "youtu.be" || hostname === "youtube.com" || hostname.endsWith(".youtube.com");
    return isYoutubeHost && !!extractYoutubeVideoId(url);
  } catch {
    return false;
  }
}

function getAppOrigin(): string | null {
  const appUrl = process.env.NEXT_PUBLIC_APP_URL;
  if (!appUrl) return null;
  try {
    return new URL(appUrl).origin;
  } catch {
    return null;
  }
}

function renderLink(key: number, label: string, url: string, appOrigin: string | null): ReactNode {
  let parsed: URL | null = null;
  try {
    parsed = new URL(url);
  } catch {
    parsed = null;
  }

  const linkClassName = "font-medium text-primary underline-offset-4 hover:underline";

  if (parsed && appOrigin && parsed.origin === appOrigin) {
    return (
      <Link key={key} href={`${parsed.pathname}${parsed.search}${parsed.hash}`} className={linkClassName}>
        {label}
      </Link>
    );
  }

  return (
    <a key={key} href={url} target="_blank" rel="noopener noreferrer" className={linkClassName}>
      {label}
    </a>
  );
}

/**
 * Turns links in plain text (Announcement bodies, ForumPost bodies, ...)
 * into clickable links — same-origin (internal, e.g. a forum thread or
 * event page) links navigate client-side in the same tab via next/link;
 * everything else opens in a new tab. Supports two forms: markdown-style
 * `[label](url)` for a friendly display label, and bare absolute http(s)
 * URLs which are autolinked using the URL itself as the label. Bare
 * relative paths are left as plain text: matching only absolute URLs
 * avoids false positives on ordinary text like "see page 3/4".
 *
 * `highlightQuery` (a search-detail-page arrival, see lib/feed.ts's
 * withFeedRef) wraps matching words in every plain-text run with <mark> —
 * never inside a link/image/mention, only the ordinary text around them.
 */
export function linkifyText(
  text: string,
  highlightQuery?: string,
  // Opt-in (forum posts only): a bare YouTube URL also renders a click-to-play
  // embed under its link, until `remaining` runs out. A mutable counter
  // rather than a number so it can be shared across the several linkifyText
  // calls renderTextWithMentions splits one post into.
  youtubeBudget?: { remaining: number },
): ReactNode {
  const appOrigin = getAppOrigin();
  const parts: ReactNode[] = [];
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  let key = 0;

  const renderPlain = (chunk: string, chunkKey: number) =>
    highlightQuery ? (
      <HighlightText key={chunkKey} text={chunk} query={highlightQuery} />
    ) : (
      <Fragment key={chunkKey}>{chunk}</Fragment>
    );

  LINK_PATTERN.lastIndex = 0;
  while ((match = LINK_PATTERN.exec(text)) !== null) {
    const start = match.index;
    const [rawMatch, imageAlt, imageUrl, label, markdownUrl] = match;

    if (imageUrl !== undefined) {
      if (start > lastIndex) {
        parts.push(renderPlain(text.slice(lastIndex, start), key++));
      }
      const image =
        renderImage(key, imageAlt, imageUrl) ??
        (isExternalImageUrl(imageUrl) ? <ExternalImage key={key} url={imageUrl} alt={imageAlt} /> : null);
      const video = image ? null : isVideoProxyUrl(imageUrl) ? <VideoEmbed key={key} url={imageUrl} /> : null;
      // A hand-typed image/video token whose url isn't one of our own
      // proxy paths falls back to an ordinary link, same as any other
      // markdown link — rather than rendering as plain (unclickable) text.
      parts.push(image ?? video ?? renderLink(key, imageAlt || imageUrl, imageUrl, appOrigin));
      key++;
      lastIndex = start + rawMatch.length;
      continue;
    }

    if (label && markdownUrl) {
      if (start > lastIndex) {
        parts.push(renderPlain(text.slice(lastIndex, start), key++));
      }
      parts.push(renderLink(key++, label, markdownUrl, appOrigin));
      lastIndex = start + rawMatch.length;
      continue;
    }

    const rawUrl = rawMatch;
    const trailingMatch = rawUrl.match(TRAILING_PUNCTUATION);
    const trailing = trailingMatch ? trailingMatch[0] : "";
    const url = trailing ? rawUrl.slice(0, -trailing.length) : rawUrl;

    if (!url) {
      lastIndex = start + rawUrl.length;
      continue;
    }

    if (start > lastIndex) {
      parts.push(renderPlain(text.slice(lastIndex, start), key++));
    }

    // A bare link to an image on another site shows the image itself in
    // place of the URL (the author still sees the URL when editing, since
    // composers edit the raw text).
    if (isExternalImageUrl(url)) {
      parts.push(<ExternalImage key={key++} url={url} />);
      if (trailing) parts.push(renderPlain(trailing, key++));
      lastIndex = start + rawUrl.length;
      continue;
    }
    parts.push(renderLink(key++, url, url, appOrigin));
    if (youtubeBudget && youtubeBudget.remaining > 0 && isYoutubeUrl(url)) {
      const embedUrl = youtubeEmbedUrl(url);
      const thumbnailUrl = youtubeThumbnailUrl(url);
      if (embedUrl && thumbnailUrl) {
        youtubeBudget.remaining--;
        parts.push(<YoutubeEmbed key={key++} embedUrl={embedUrl} thumbnailUrl={thumbnailUrl} />);
      }
    }
    if (trailing) parts.push(renderPlain(trailing, key++));
    lastIndex = start + rawUrl.length;
  }

  if (lastIndex < text.length) {
    parts.push(renderPlain(text.slice(lastIndex), key++));
  }

  return parts;
}
