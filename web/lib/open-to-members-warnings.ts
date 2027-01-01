/**
 * The confirm dialog's heads-up for "Open to all members" (PRD §4.6): what
 * every member will be able to see once a restricted event opens up. The
 * switch isn't blocked by any of these — the host is just told first.
 */
export function openToMembersWarnings(event: {
  hasRecordings: boolean;
  hasChatTranscript: boolean;
  hasDiscussion: boolean;
}): string[] {
  const warnings: string[] = [];
  if (event.hasRecordings) warnings.push("Every member will be able to watch this event's recording.");
  if (event.hasChatTranscript) warnings.push("Every member will be able to read the meeting's chat transcript.");
  if (event.hasDiscussion) warnings.push("Every member will be able to read and join the event's discussion thread.");
  return warnings;
}
