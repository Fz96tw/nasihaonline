/**
 * Profile.linkedinUrl / MembershipApplication.linkedinUrl (§4.3/§3.1) accept
 * any http(s) URL, not just LinkedIn — labels a rendered link "LinkedIn"
 * only when the hostname actually is linkedin.com, falling back to the
 * generic "Website" otherwise. Tolerant of a non-parseable value (e.g. a
 * bare handle copied in from an application that predates URL validation
 * there) rather than throwing.
 */
export function getProfileLinkLabel(url: string): string {
  try {
    const hostname = new URL(url).hostname.replace(/^www\./, "").toLowerCase();
    if (hostname === "linkedin.com" || hostname.endsWith(".linkedin.com")) return "LinkedIn";
  } catch {
    // Not a parseable absolute URL — fall through to the generic label.
  }
  return "Website";
}

/**
 * Members often paste a link without its scheme ("www.linkedin.com/in/…"),
 * which a browser then treats as a path on nasihaforyou.org. Puts https://
 * in front when no scheme is given. An http(s) link comes back trimmed; any
 * other scheme (javascript:, mailto:, …) comes back as "", so it is never
 * saved or rendered as a link. Used on save and again when rendering, so
 * links stored before this existed still open the right site.
 */
export function normalizeProfileLink(value: string): string {
  const trimmed = value.trim();
  if (trimmed === "") return "";
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  if (/^[a-z][a-z0-9+.-]*:(?!\d)/i.test(trimmed)) return "";
  return `https://${trimmed.replace(/^\/+/, "")}`;
}
