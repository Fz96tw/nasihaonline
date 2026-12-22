// Skills on a help request (§4.19): optional, from the Skill catalog, and
// only ever on a thread marked "I'm asking for help". Pure helpers shared by
// the new-post and edit forms so the show/clear rules live in one place.

/** The skills picker shows only on a help request, and only when there are skills to pick. */
export function showHelpSkillsPicker(isHelpRequest: boolean, optionCount: number): boolean {
  return isHelpRequest && optionCount > 0;
}

/** What the form sends: the picked skills (deduplicated) on a help request, none otherwise. */
export function helpSkillIdsToSave(isHelpRequest: boolean, skillIds: readonly string[] | undefined): string[] {
  return isHelpRequest ? Array.from(new Set(skillIds ?? [])) : [];
}
