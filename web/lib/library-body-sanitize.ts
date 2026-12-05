import sanitizeHtml from "sanitize-html";

// KnowledgeItem.body is rendered back via dangerouslySetInnerHTML on
// /library/[id] (ResourcePreview) for every viewer, not just the author —
// TiptapEditor's toolbar/schema is a UI affordance, not a trust boundary,
// since createKnowledgeItem/updateKnowledgeItem are ordinary API routes any
// client can call directly with an arbitrary `body` string. Strips every tag
// except the ones StarterKit's schema (plus the Image extension) can
// actually produce (bold/italic/strike/code marks, headings, lists,
// blockquote, hr, code block, img) and every attribute except img's src/alt
// (StarterKit itself never emits an attribute), which also eliminates
// on*= handlers and javascript: URLs without needing a general URL/
// attribute allowlist.
const KNOWLEDGE_ITEM_BODY_ALLOWED_TAGS = [
  "p",
  "br",
  "strong",
  "b",
  "em",
  "i",
  "s",
  "strike",
  "code",
  "pre",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "ul",
  "ol",
  "li",
  "blockquote",
  "hr",
  "img",
  "a",
];

// The only src an <img> in a KnowledgeItem body is ever allowed to keep —
// same-origin proxy path returned by uploadLibraryBodyImage's
// getLibraryBodyImageUrl (lib/storage.ts). This is the real trust boundary
// against a direct API call: the editor's Image extension only ever
// inserts a src from our own upload endpoint, but the API itself has to
// enforce that independently since it accepts arbitrary HTML.
const LIBRARY_BODY_IMAGE_SRC_PREFIX = "/api/library/body-image/";

export function sanitizeKnowledgeItemBody(html: string): string {
  return sanitizeHtml(html, {
    allowedTags: KNOWLEDGE_ITEM_BODY_ALLOWED_TAGS,
    allowedAttributes: { img: ["src", "alt"], a: ["href", "rel", "target"] },
    allowedSchemes: ["http", "https", "mailto"],
    allowedSchemesAppliedToAttributes: ["href"],
    transformTags: {
      a: sanitizeHtml.simpleTransform("a", { rel: "noopener noreferrer nofollow", target: "_blank" }),
    },
    exclusiveFilter: (frame) =>
      frame.tag === "img" && !frame.attribs.src?.startsWith(LIBRARY_BODY_IMAGE_SRC_PREFIX),
  });
}
