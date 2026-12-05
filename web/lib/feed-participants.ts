// Wording for the "· with Abuzar, Uzma and 5 others" suffix FeedRow adds to a
// forum reply row's context line. Kept dependency-free so it's unit-testable
// with plain `node --test`.

function firstNameOf(name: string | null) {
  return name?.trim().split(/\s+/)[0] || "A member";
}

/** Up to two participants by first name, plus "and N other(s)" for the rest of `total`. */
export function participantsLabel(members: { name: string | null }[], total: number) {
  const names = members.slice(0, 2).map((member) => firstNameOf(member.name));
  const rest = total - names.length;
  return rest > 0 ? `${names.join(", ")} and ${rest} other${rest === 1 ? "" : "s"}` : names.join(" and ");
}
