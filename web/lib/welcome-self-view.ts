import type { Tier } from "@/lib/generated/prisma/enums";
import { INBOX_TIERS } from "@/lib/members";
import { FRIEND_UPGRADE_LINK_LABEL, FRIEND_UPGRADE_PROMPT, UPGRADE_PATH } from "@/lib/tier-upgrade";

const APP_URL = process.env.NEXT_PUBLIC_APP_URL ?? "";

/**
 * The welcome-new-member Announcement's stored title/body speak to the rest
 * of the community ("please join us in welcoming…"). When the welcomed member
 * themselves views it (welcomeSubjectId === viewer), the feed and detail page
 * swap in this copy addressed to them instead. Render-time only — the stored
 * row, search index and everyone else's view are unchanged.
 */
export function welcomeSelfView(tier: Tier | null): { title: string; body: string } {
  const canBeMessaged = !!tier && INBOX_TIERS.includes(tier);
  const profileLink = APP_URL ? `\n\n[Complete your profile](${APP_URL}/profile)` : "";
  // Friends only: the way to get an Inbox (lib/tier-upgrade-server.ts).
  const upgradeLink = APP_URL ? `\n\n${FRIEND_UPGRADE_PROMPT} [${FRIEND_UPGRADE_LINK_LABEL}](${APP_URL}${UPGRADE_PATH})` : "";
  return {
    title: "Welcome to the Nasiha community!",
    body: canBeMessaged
      ? `We've let the community know you've joined — members may stop by your Inbox to say hello. Take a moment to fill out your profile so they can get to know you.${profileLink}`
      : `We've let the community know you've joined as a Friend of Nasiha. As a Friend you can follow members, join forum discussions, explore the Library, and attend events. Friends don't have an Inbox, so following and the forums are the best ways to connect. Take a moment to fill out your profile so members can get to know you.${profileLink}${upgradeLink}`,
  };
}
