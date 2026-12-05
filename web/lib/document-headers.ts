/**
 * Response headers for a member-uploaded document served through our own
 * origin (app/api/library/document and app/api/review-feedback/document).
 *
 * The stored Content-Type is the uploader's browser-supplied file.type
 * (lib/storage.ts uploadKnowledgeDocument), so it's untrusted. Forcing a
 * download instead of an inline render, plus nosniff, keeps a malicious
 * upload (e.g. an HTML file) from executing same-origin when the URL is
 * opened directly rather than viewed through the in-app preview.
 *
 * Images and video are exempt from the download: the in-app preview loads
 * the same URL in a plain <img>/<video>, which browsers refuse to paint
 * under Content-Disposition: attachment. That's safe only because
 * uploadKnowledgeDocument's MIME allowlist limits image/* to raster formats
 * and video/* to mp4/webm/mov, none of which run script. nosniff always applies.
 */
export function documentHeaders(contentType: string, fileName: string): Record<string, string> {
  const headers: Record<string, string> = {
    "Content-Type": contentType,
    "X-Content-Type-Options": "nosniff",
    "Cache-Control": "private, max-age=3600",
    "Accept-Ranges": "bytes",
  };
  if (!contentType.startsWith("image/") && !contentType.startsWith("video/")) {
    const asciiFallbackName = fileName.replace(/[^\x20-\x7e]/g, "_").replace(/"/g, "'");
    headers["Content-Disposition"] = `attachment; filename="${asciiFallbackName}"; filename*=UTF-8''${encodeURIComponent(fileName)}`;
  }
  return headers;
}
