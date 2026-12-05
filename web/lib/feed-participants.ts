// Wording for a forum reply row's "also in this thread" participant stack
// (FeedRow's ThreadParticipants). Kept dependency-free so it's unit-testable
// with plain `node --test`.

function firstNameOf(name: string | null) {
  return name?.trim().split(/\s+/)[0] || "A member";
}

/**
 * `who` names up to two participants by first name plus "and N other(s)" for
 * the rest of `total` (shown on every screen size); `caption` is the full
 * sentence (desktop text and hover title).
 */
export function participantsCaption(members: { name: string | null }[], total: number) {
  const names = members.slice(0, 2).map((member) => firstNameOf(member.name));
  const rest = total - names.length;
  const who = rest > 0 ? `${names.join(", ")} and ${rest} other${rest === 1 ? "" : "s"}` : names.join(" and ");
  return { who, caption: `${who} also in this thread` };
}
