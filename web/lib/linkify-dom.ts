import { isExternalImageUrl } from "@/lib/pasted-images";

const URL_PATTERN = /https?:\/\/[^\s<>"']+/gi;
const TRAILING_PUNCTUATION = /[.,;:!?)\]}]+$/;
const SKIP_PARENT_TAGS = new Set(["A", "CODE", "PRE", "SCRIPT", "STYLE"]);

function externalImage(url: string): HTMLImageElement {
  const img = document.createElement("img");
  img.src = url;
  img.alt = "";
  img.loading = "lazy";
  img.referrerPolicy = "no-referrer";
  // Fall back to the plain link if it won't load (removed, hotlink-blocked).
  img.addEventListener("error", () => {
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.textContent = url;
    anchor.target = "_blank";
    anchor.rel = "noopener noreferrer nofollow";
    img.replaceWith(anchor);
  }, { once: true });
  return img;
}

/**
 * Swaps an autolinked external image — an <a> whose text is just its own
 * href, as the editor's autolink stores a pasted URL — for the image itself
 * (see lib/pasted-images.ts's isExternalImageUrl). A link with its own label
 * text is left as a link: the author chose to show words, not the image.
 */
function imagifyAutolinks(root: HTMLElement): void {
  for (const anchor of Array.from(root.querySelectorAll("a[href]"))) {
    const href = anchor.getAttribute("href") ?? "";
    if (anchor.textContent?.trim() === href && isExternalImageUrl(href) && !anchor.closest("code, pre")) {
      anchor.replaceWith(externalImage(href));
    }
  }
}

/**
 * Wraps bare http(s) URLs in a rendered body's text nodes in <a> tags, in
 * place — or, for a link to an image on another site, shows the image in
 * place of the URL (also for already-autolinked ones, see imagifyAutolinks). For stored bodies saved as plain text (before the sanitizer started
 * keeping <a>, or typed without the editor's autolink firing). Skips text
 * already inside a link or code. Only ever creates anchors via DOM APIs with
 * the matched text as textContent, so it can't introduce markup.
 */
export function linkifyDomText(root: HTMLElement): void {
  imagifyAutolinks(root);
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const textNodes: Text[] = [];
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const parent = node.parentElement;
    if (parent && !SKIP_PARENT_TAGS.has(parent.tagName) && !parent.closest("a, code, pre")) {
      textNodes.push(node as Text);
    }
  }

  for (const textNode of textNodes) {
    const text = textNode.data;
    URL_PATTERN.lastIndex = 0;
    if (!URL_PATTERN.test(text)) continue;
    URL_PATTERN.lastIndex = 0;

    const fragment = document.createDocumentFragment();
    let last = 0;
    for (const match of Array.from(text.matchAll(URL_PATTERN))) {
      const url = match[0].replace(TRAILING_PUNCTUATION, "");
      if (!url) continue;
      const start = match.index!;
      fragment.append(text.slice(last, start));
      last = start + url.length;
      if (isExternalImageUrl(url)) {
        fragment.append(externalImage(url));
        continue;
      }
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.textContent = url;
      anchor.target = "_blank";
      anchor.rel = "noopener noreferrer nofollow";
      fragment.append(anchor);
    }
    fragment.append(text.slice(last));
    textNode.replaceWith(fragment);
  }
}
