import "server-only";
import { db } from "@/lib/db";
import { INTEREST_AREA_LABELS } from "@/lib/interest-areas";
import { DIRECTORY_TIERS } from "@/lib/members";
import { sendMessage } from "@/lib/inbox-server";
import { introductionMessage } from "@/lib/spotlight";
import { inboxThreadsByMember } from "@/lib/spotlight-server";
import type { Tier } from "@/lib/generated/prisma/enums";

// The Spotlight's one-tap "Introduce yourself" (PRD §4.19, 1.12): sends a
// template Inbox message from the signed-in member to a member on their
// people card. Only to someone that card could have offered them: listed in
// the Directory, on a Directory tier, not suspended, sharing an interest area
// or skill, not the sender, and not someone they're already in touch with.

export class IntroduceError extends Error {
  constructor(
    public readonly status: 404 | 409,
    message: string,
  ) {
    super(message);
  }
}

const profileSelect = {
  interestAreas: true,
  skills: { select: { skillId: true, skill: { select: { name: true } } } },
} as const;

export async function introduceMember(
  sender: { id: string; name: string | null; tier: Tier | null },
  recipientId: string,
): Promise<{ threadId: string }> {
  // 404 for every "not someone you could be offered", so the route never
  // reveals whether an unlisted or suspended member exists.
  const notFound = () => new IntroduceError(404, "Member not found.");
  if (recipientId === sender.id) throw notFound();
  if (!sender.tier || !DIRECTORY_TIERS.includes(sender.tier)) throw notFound();

  const [mine, theirs] = await Promise.all([
    db.profile.findUnique({ where: { userId: sender.id }, select: profileSelect }),
    db.profile.findFirst({
      where: { userId: recipientId, listInDirectory: true, user: { tier: { in: DIRECTORY_TIERS }, suspended: false } },
      select: { ...profileSelect, user: { select: { name: true } } },
    }),
  ]);
  if (!mine || !theirs) throw notFound();

  const myAreas = new Set(mine.interestAreas);
  const mySkills = new Set(mine.skills.map(({ skillId }) => skillId));
  const shared = [
    ...theirs.interestAreas.filter((area) => myAreas.has(area)).map((area) => INTEREST_AREA_LABELS[area]),
    ...theirs.skills.filter(({ skillId }) => mySkills.has(skillId)).map(({ skill }) => skill.name),
  ];
  if (shared.length === 0) throw notFound();

  // Never twice to the same person, and never to someone already in touch.
  if ((await inboxThreadsByMember(sender.id)).has(recipientId)) {
    throw new IntroduceError(409, "You're already in touch with this member.");
  }

  const { subject, body } = introductionMessage({
    senderName: sender.name ?? "",
    recipientName: theirs.user.name ?? "",
    shared,
  });
  const { threadId } = await sendMessage(sender.id, { recipientId, subject, body, parentId: null });
  return { threadId };
}
