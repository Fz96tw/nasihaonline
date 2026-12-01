/**
 * Shared constants + pure helpers for the `![alt](url)` pasted-image tokens
 * that Forum post and Inbox message bodies carry (see
 * lib/use-paste-image-upload.ts for how they're inserted, lib/linkify.tsx
 * for how they're rendered inline). Deliberately free of `server-only` and
 * of any React import so both server code (lib/feed-server.ts) and client
 * code (lib/linkify.tsx via countPastedImageTokens) can share the prefix
 * list without dragging one bundle into the other.
 *
 * Must stay in sync with lib/pasted-images-server.ts's OWNER_URL_PREFIX and
 * lib/storage.ts's get*ImageUrl helpers.
 */

export const FORUM_POST_IMAGE_URL_PREFIX = "/api/forums/post-image/";

// The only `![](url)` targets ever treated as a real embedded image rather
// than an ordinary link — same-origin proxy paths returned by our own
// upload endpoints, never an arbitrary externally-hosted image URL.
export const PASTED_IMAGE_PROXY_PREFIXES = [
  FORUM_POST_IMAGE_URL_PREFIX,
  "/api/inbox/message-image/",
  "/api/library/body-image/",
];


// A member can also link an image hosted on another site — an https URL
// whose path ends in an image extension — and it renders inline as the
// image itself, loaded straight from that host (user's call, 2026-11-29:
// hotlink rather than import a copy). Accepted trade-off: each viewer's
// browser contacts that host, and the image can change or vanish there.
// Renderers set referrerPolicy="no-referrer" so the host at least isn't
// told which NASIHA page it was viewed on. https only (no mixed content).
const EXTERNAL_IMAGE_PATH = /\.(?:png|jpe?g|gif|webp|avif|svg)$/i;

/** File extensions an external image URL can end in — feed-server uses these to pre-filter post bodies in SQL. */
export const EXTERNAL_IMAGE_EXTENSIONS = [".png", ".jpg", ".jpeg", ".gif", ".webp", ".avif", ".svg"];

export function isExternalImageUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    return parsed.protocol === "https:" && EXTERNAL_IMAGE_PATH.test(parsed.pathname);
  } catch {
    return false;
  }
}

// A `![alt](url)` token or a bare https URL, in one left-to-right pass.
const IMAGE_TOKEN_OR_BARE_URL = /!\[[^\]]*\]\(([^\s()]+)\)|https:\/\/[^\s<>"]+/g;
const TRAILING_PUNCTUATION = /[.,;:!?)\]}]+$/;

/**
 * The first `![](url)` token in `body` whose url points at our Forum
 * post-image proxy, or null. Used by the What's New feed to surface a
 * forum thread's pasted screenshot inline in its feed row — the
 * /api/forums/post-image route re-checks thread visibility per request, so
 * this is never more visible than the thread itself.
 */
export function firstForumPostImageUrl(body: string | null | undefined): string | undefined {
  return allForumPostImageUrls(body)[0];
}

/** Most images a What's New feed carousel will show — keeps the dots readable and the row's load bounded. */
export const MAX_FEED_CAROUSEL_IMAGES = 10;

/**
 * Up to `max` `![](url)` tokens in `body` pointing at our Forum post-image proxy,
 * plus linked external images (isExternalImageUrl, bare or as a token),
 * in document order, de-duplicated. The What's New feed row shows these as
 * a swipeable carousel.
 */
export function allForumPostImageUrls(body: string | null | undefined, max = MAX_FEED_CAROUSEL_IMAGES): string[] {
  if (!body) return [];
  const urls: string[] = [];
  IMAGE_TOKEN_OR_BARE_URL.lastIndex = 0;
  let match: RegExpExecArray | null;
  while (urls.length < max && (match = IMAGE_TOKEN_OR_BARE_URL.exec(body)) !== null) {
    const url = match[1] ?? match[0].replace(TRAILING_PUNCTUATION, "");
    const isImage = url.startsWith(FORUM_POST_IMAGE_URL_PREFIX) || isExternalImageUrl(url);
    if (isImage && !urls.includes(url)) urls.push(url);
  }
  return urls;
}

const LIBRARY_BODY_IMG_TAG = /<img\b[^>]*?\ssrc="(\/api\/library\/body-image\/[^"]+)"|https:\/\/[^\s"'<>]+/g;

/**
 * Up to `max` image URLs embedded in a Library article's sanitized HTML body
 * (<img> tags whose src is our Library body-image proxy — the only src
 * sanitizeKnowledgeItemBody lets through — plus linked external image URLs,
 * which BlogPostBody renders as images), in document order, de-duplicated.
 */
export function libraryBodyImageUrls(html: string | null | undefined, max = MAX_FEED_CAROUSEL_IMAGES): string[] {
  if (!html) return [];
  const urls: string[] = [];
  LIBRARY_BODY_IMG_TAG.lastIndex = 0;
  let match: RegExpExecArray | null;
  while (urls.length < max && (match = LIBRARY_BODY_IMG_TAG.exec(html)) !== null) {
    const url = (match[1] ?? match[0].replace(TRAILING_PUNCTUATION, "")).replace(/&amp;/g, "&");
    if ((match[1] || isExternalImageUrl(url)) && !urls.includes(url)) urls.push(url);
  }
  return urls;
}

/**
 * Strips every `![alt](url)` token pointing at one of our image proxies
 * from `body`, collapsing the whitespace left behind — so a feed excerpt
 * shows the surrounding prose instead of a raw markdown token (or, for an
 * image-only post, comes back empty and the feed row shows just the image).
 * Linked external images (isExternalImageUrl) are stripped too, since they
 * also render as images; any other hand-typed token is left untouched.
 */
export function stripPastedImageTokens(body: string): string {
  return body
    .replace(IMAGE_TOKEN_OR_BARE_URL, (full, tokenUrl: string | undefined) => {
      if (tokenUrl !== undefined) {
        return PASTED_IMAGE_PROXY_PREFIXES.some((prefix) => tokenUrl.startsWith(prefix)) || isExternalImageUrl(tokenUrl) ? "" : full;
      }
      const url = full.replace(TRAILING_PUNCTUATION, "");
      return isExternalImageUrl(url) ? full.slice(url.length) : full;
    })
    .replace(/[ \t]{2,}/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}
