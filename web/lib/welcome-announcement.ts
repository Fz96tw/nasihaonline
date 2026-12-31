import "server-only";
import { db } from "@/lib/db";
import { Role } from "@/lib/generated/prisma/enums";
import type { UserModel } from "@/lib/generated/prisma/models/User";
import { createAndSendAnnouncement } from "@/lib/announcements-server";
import { getWelcomeAnnouncementSettings } from "@/lib/settings";
import { DIRECTORY_LISTED_TIERS, INBOX_TIERS } from "@/lib/members";

const APP_URL = process.env.NEXT_PUBLIC_APP_URL ?? "";

/**
 * Posts the community welcome shout-out for a member's first sign-in.
 * All-channels-off means the admin has disabled the whole feature — skip
 * creating an Announcement at all rather than leaving an invisible row.
 */
export async function sendWelcomeAnnouncement(newUser: UserModel): Promise<void> {
  const settings = await getWelcomeAnnouncementSettings();
  if (
    !settings.welcomeAnnouncementInFeed &&
    !settings.welcomeAnnouncementNotify &&
    !settings.welcomeAnnouncementEmail
  ) {
    return;
  }

  const author = await db.user.findFirst({
    where: { role: Role.admin },
    orderBy: { createdAt: "asc" },
    select: { id: true },
  });
  if (!author) return;

  const rawName = newUser.name?.trim();
  const displayName = rawName || "a new member";

  // Only link to the Directory if the new member is actually visible there
  // (a tier with no Directory listing, or the member-controlled listInDirectory
  // opt-out) — otherwise the profile page would 404.
  const profile = await db.profile.findUnique({
    where: { userId: newUser.id },
    select: { listInDirectory: true },
  });
  const isDirectoryVisible =
    !!newUser.tier && DIRECTORY_LISTED_TIERS.includes(newUser.tier) && profile?.listInDirectory !== false;

  // Friend tier can't send/receive Inbox messages (INBOX_TIERS, §4.7), so
  // don't invite the community to "say hello" to someone they can't reach.
  const canBeMessaged = !!newUser.tier && INBOX_TIERS.includes(newUser.tier);

  const directoryLink =
    isDirectoryVisible && APP_URL
      ? canBeMessaged
        ? `\n\n[Say hello to ${displayName}](${APP_URL}/members/${newUser.id})`
        : `\n\n[View ${displayName}'s profile](${APP_URL}/members/${newUser.id})`
      : "";

  const title = rawName ? `Welcome, ${rawName}!` : "Welcome our newest member!";

  await createAndSendAnnouncement(author.id, {
    title,
    // Addressed to the rest of the community. The welcomed member gets no
    // bell/email for it, and their own feed + detail page swap in copy
    // addressed to them instead (lib/welcome-self-view.ts).
    body: canBeMessaged
      ? `Please join us in welcoming our newest member to the Nasiha community — take a moment to say hello!${directoryLink}`
      : `Please join us in welcoming our newest Friend of Nasiha to the community!${directoryLink}`,
    heroImage: null,
    templateHeroImageUrl: null,
    showInFeed: settings.welcomeAnnouncementInFeed,
    notifyInApp: settings.welcomeAnnouncementNotify,
    sendEmail: settings.welcomeAnnouncementEmail,
    welcomeTier: newUser.tier,
    welcomeSubjectId: newUser.id,
  });
}
