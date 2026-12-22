// The Directory's tier / skill / interest-area / open-to filters (§4.4), as a
// pure function so they can be unit-tested (directory-match.test.ts). The
// member list itself comes from getDirectoryMembers, which already excludes
// members who aren't listed in the Directory; these filters only narrow it.

export type DirectoryFilterValues = {
  tier: string;
  skillIds: string[];
  interestAreas: string[];
  openTo: string[];
};

export function matchesDirectoryFilters(
  member: { tier: string | null; skills: { id: string }[]; interestAreas: string[]; openTo: string[] },
  filters: DirectoryFilterValues,
): boolean {
  if (filters.tier !== "all" && member.tier !== filters.tier) return false;
  if (filters.skillIds.length > 0 && !member.skills.some((skill) => filters.skillIds.includes(skill.id))) return false;
  if (filters.interestAreas.length > 0 && !member.interestAreas.some((area) => filters.interestAreas.includes(area))) return false;
  if (filters.openTo.length > 0 && !member.openTo.some((tag) => filters.openTo.includes(tag))) return false;
  return true;
}
