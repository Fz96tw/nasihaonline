import "server-only";
import { db } from "@/lib/db";
import { INTEREST_AREA_LABELS } from "@/lib/interest-areas";
import { DIRECTORY_TIERS, NEW_MEMBER_WINDOW_DAYS } from "@/lib/members";
import { sendMessage } from "@/lib/inbox-server";
import { introductionMessage } from "@/lib/spotlight";
import { inboxThreadsByMember } from "@/lib/spotlight-server";
import { OpenToTag, type Tier } from "@/lib/generated/prisma/enums";

// The Spotlight's one-tap "Send a hello" (PRD §4.19, 1.12): sends a
// template Inbox message from the signed-in member to a member on their
// people card. Only to someone that card could have offered them: listed in
// the Directory, on a Directory tier, not suspended, not the sender, not
// someone they're already in touch with, and either sharing an interest area
// or skill (Start a conversation) or a new member (Greet new members lists
// everyone who first signed in during the last NEW_MEMBER_WINDOW_DAYS, shared
// or not). Mentors available's "Ask about mentoring" (purpose "mentoring")
// goes only to a member open to mentoring, shared or not, and uses the
// mentoring template.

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
  purpose?: "mentoring",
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
      select: { ...profileSelect, openTo: true, user: { select: { name: true, welcomeAnnouncementSentAt: true } } },
    }),
  ]);
  if (!mine || !theirs) throw notFound();

  const myAreas = new Set(mine.interestAreas);
  const mySkills = new Set(mine.skills.map(({ skillId }) => skillId));
  const shared = [
    ...theirs.interestAreas.filter((area) => myAreas.has(area)).map((area) => INTEREST_AREA_LABELS[area]),
    ...theirs.skills.filter(({ skillId }) => mySkills.has(skillId)).map(({ skill }) => skill.name),
  ];
  // First signed in within the window: the same stamp Greet new members counts from.
  const firstSignedIn = theirs.user.welcomeAnnouncementSentAt;
  const newMember = !!firstSignedIn && firstSignedIn.getTime() >= Date.now() - NEW_MEMBER_WINDOW_DAYS * 24 * 60 * 60 * 1000;
  const mentoring = purpose === "mentoring";
  if (mentoring ? !theirs.openTo.includes(OpenToTag.mentoring) : shared.length === 0 && !newMember) throw notFound();

  // Never twice to the same person, and never to someone already in touch.
  if ((await inboxThreadsByMember(sender.id)).has(recipientId)) {
    throw new IntroduceError(409, "You're already in touch with this member.");
  }

  const { subject, body } = introductionMessage({
    senderName: sender.name ?? "",
    recipientName: theirs.user.name ?? "",
    shared,
    newMember,
    mentoring,
  });
  const { threadId } = await sendMessage(sender.id, { recipientId, subject, body, parentId: null });
  return { threadId };
}
