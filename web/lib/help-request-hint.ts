// "Asking for help?" nudge on the post form (§4.19): a cheap, deliberately
// loose guess at whether a post in an ordinary forum is really a request for
// help, so the form can offer to flag it (or move it to Need help). A wrong
// guess only shows a dismissable hint, so it errs toward showing.

const HELP_PHRASES = [
  /\bhelp\b/,
  /\bneed (some )?(advice|guidance|input|suggestions?)\b/,
  /\b(any|some) (advice|tips|suggestions|recommendations|pointers)\b/,
  /\banyone (know|knows|have|has|recommend|tried|used)\b/,
  /\b(does|do) anyone\b/,
  /\bcan (someone|anyone)\b/,
  /\b(looking|searching) for (a|an|someone|advice|help|guidance|recommendations?)\b/,
  /\bhow (do|can|should) (i|we)\b/,
  /\bwhat (should|would) (i|you)\b/,
  /\bcould (someone|anyone)\b/,
  /\brecommend(ation)?s?\b.*\?/,
  /\bstuck (on|with)\b/,
];

/** True when the title or opening text reads like the author is asking for help. */
export function looksLikeHelpRequest(title: string, body: string): boolean {
  const heading = title.trim().toLowerCase();
  if (heading.endsWith("?")) return true;
  // Only the start of the body: a long post that mentions "help" in passing
  // further down isn't a request.
  const text = `${heading}\n${body.trim().slice(0, 300).toLowerCase()}`;
  return HELP_PHRASES.some((pattern) => pattern.test(text));
}
