// Small, pure helpers for reading page query params. No imports, so they can
// be unit-tested with node --test (query-params.test.ts).

/**
 * Comma-separated values from a query param, keeping only allowed ones (deduped,
 * in order). Unknown values are dropped silently, so a bad link just applies
 * fewer filters instead of erroring.
 */
export function parseEnumList<T extends string>(value: string | undefined, allowed: readonly T[]): T[] {
  if (!value) return [];
  const valid = new Set<string>(allowed);
  return Array.from(new Set(value.split(",").map((part) => part.trim()))).filter((part): part is T => valid.has(part));
}

/**
 * The forum /post/new pre-selects (§4.13): `?forum=<slug>` when the member can
 * reach that forum, else General, else the first community-less forum, else
 * whatever the member can reach. `forums` is already filtered to what the
 * member may post in.
 */
export function pickDefaultForum<F extends { slug: string; communityId: string | null }>(
  forums: F[],
  requestedSlug: string | undefined,
): F | undefined {
  return (
    (requestedSlug ? forums.find((forum) => forum.slug === requestedSlug) : undefined) ??
    forums.find((forum) => forum.slug === "general") ??
    forums.find((forum) => forum.communityId === null) ??
    forums[0]
  );
}
