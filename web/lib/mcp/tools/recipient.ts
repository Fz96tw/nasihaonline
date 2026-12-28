import "server-only";
import { db } from "@/lib/db";
import { INBOX_TIERS } from "@/lib/members";
import { getDirectoryMembers } from "@/lib/members-server";
import { McpToolError } from "@/lib/mcp/runner";

// Who an MCP write may contact (objective 6): exactly one member per call,
// who is reachable in the Inbox (INBOX_TIERS, not suspended) AND either
// listed in the Directory or someone the caller already has a conversation
// with — the same people the web app lets a member start a message to. A
// name that matches several members is never guessed.

export type ResolvedRecipient = {
  id: string;
  name: string;
  titleSpecialty: string | null;
  /** True when the caller has no prior message or meeting request with them. */
  coldOutreach: boolean;
};

const ID_PATTERN = /^c[a-z0-9]{20,32}$/;
const MAX_CANDIDATES_SHOWN = 6;

async function priorContactIds(viewerId: string): Promise<Set<string>> {
  const [messages, meetings] = await Promise.all([
    db.inboxMessage.findMany({
      where: { OR: [{ senderId: viewerId }, { recipientId: viewerId }] },
      select: { senderId: true, recipientId: true },
      distinct: ["senderId", "recipientId"],
    }),
    db.meetingRequest.findMany({
      where: { OR: [{ senderId: viewerId }, { recipientId: viewerId }] },
      select: { senderId: true, recipientId: true },
      distinct: ["senderId", "recipientId"],
    }),
  ]);
  const ids = new Set<string>();
  for (const row of [...messages, ...meetings]) {
    ids.add(row.senderId === viewerId ? row.recipientId : row.senderId);
  }
  return ids;
}

export async function resolveRecipient(viewerId: string, recipient: string): Promise<ResolvedRecipient> {
  const query = recipient.trim();
  if (!query) throw new McpToolError("Say who the message is for (a member's name or id).");

  const [directory, prior] = await Promise.all([getDirectoryMembers(), priorContactIds(viewerId)]);
  // The Directory lists Friend-tier members too, but they have no Inbox (§2.2).
  const reachable = directory.filter((member) => member.tier && INBOX_TIERS.includes(member.tier));
  const directoryById = new Map(reachable.map((member) => [member.id, member]));

  // Everyone this member may contact: Directory-listed members + prior conversation partners.
  const priorUsers = await db.user.findMany({
    where: { id: { in: Array.from(prior).filter((id) => !directoryById.has(id)) } },
    select: { id: true, name: true },
  });
  const pool = [
    ...reachable.map((member) => ({ id: member.id, name: member.name ?? "", titleSpecialty: member.titleSpecialty })),
    ...priorUsers.map((user) => ({ id: user.id, name: user.name ?? "", titleSpecialty: null })),
  ].filter((candidate) => candidate.id !== viewerId);

  let matches: typeof pool;
  if (ID_PATTERN.test(query)) {
    matches = pool.filter((candidate) => candidate.id === query);
  } else {
    const needle = query.toLocaleLowerCase();
    const exact = pool.filter((candidate) => candidate.name.toLocaleLowerCase() === needle);
    matches = exact.length > 0 ? exact : pool.filter((candidate) => candidate.name.toLocaleLowerCase().includes(needle));
  }

  if (matches.length === 0) {
    throw new McpToolError(
      `No member you can message matches "${query}". Members who hide themselves from the Directory can only be messaged if you've talked before.`,
      "denied",
    );
  }
  if (matches.length > 1) {
    const listed = matches
      .slice(0, MAX_CANDIDATES_SHOWN)
      .map((candidate) => `${candidate.name}${candidate.titleSpecialty ? ` (${candidate.titleSpecialty})` : ""} — id ${candidate.id}`)
      .join("; ");
    const more = matches.length > MAX_CANDIDATES_SHOWN ? ` and ${matches.length - MAX_CANDIDATES_SHOWN} more` : "";
    throw new McpToolError(
      `${matches.length} members match "${query}": ${listed}${more}. Ask the member which one they mean, then call again with that id as the recipient.`,
    );
  }

  const match = matches[0];
  const user = await db.user.findUnique({ where: { id: match.id }, select: { tier: true, suspended: true, name: true } });
  if (!user || user.suspended || !user.tier || !INBOX_TIERS.includes(user.tier)) {
    throw new McpToolError(`${match.name || "That member"} can't receive messages right now.`, "denied");
  }
  return { id: match.id, name: user.name ?? match.name, titleSpecialty: match.titleSpecialty, coldOutreach: !prior.has(match.id) };
}

/** The web Inbox is gated to INBOX_TIERS (Friend tier has no Inbox). */
export function assertCanUseInbox(user: { tier: string | null }) {
  if (!user.tier || !INBOX_TIERS.includes(user.tier as (typeof INBOX_TIERS)[number])) {
    throw new McpToolError("Your membership tier doesn't include the Inbox.", "denied");
  }
}
