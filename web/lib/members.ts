// Client-safe Directory types/constants (PRD §4.5) — kept separate from
// members-server.ts so client components can import them without pulling
// in the "server-only" query logic.
import { ApplicationAvailability, InterestArea, OpenToTag, Tier } from "@/lib/generated/prisma/enums";
import type { City } from "@/lib/cities";
import { TIER_LABELS } from "@/lib/validation/application-review";

// Tiers whose members can be picked, invited, mentioned or introduced: the
// people pickers, invite lists, @mentions and Spotlight people cards (§4.5,
// §4.19). Friend tier is left out because every one of those leads to the
// Inbox, or to features Friends aren't offered (§2.2/§4.7).
export const DIRECTORY_TIERS: Tier[] = [Tier.active, Tier.associate, Tier.student];

// Tiers shown in the Member Directory itself: the listing, search, tier
// filter and /members/[id] profile pages (§4.5). Friends have been listed
// since 2026-12-28, with no Message or Request a 1:1 buttons, because they
// still have no Inbox (§2.2).
export const DIRECTORY_LISTED_TIERS: Tier[] = [Tier.active, Tier.associate, Tier.student, Tier.friend];

// The subset of tiers that can send/receive Inbox messages and meeting
// requests (§4.7) — Friend tier is excluded.
export const INBOX_TIERS: Tier[] = [Tier.active, Tier.associate, Tier.student];

export type DirectoryMember = {
  id: string;
  name: string | null;
  avatarUrl: string | null;
  tier: Tier | null;
  // Tagged skills (§4.3/§7.3) — used both for card display and tag
  // filtering. expertiseAreas is the free-text fallback for anything not
  // in the Skill catalog.
  skills: { id: string; name: string }[];
  expertiseAreas: string[];
  titleSpecialty: string | null;
  countryRegion: string | null;
  // Resolved from Profile.cityGeonameId (lib/cities-server.ts); null, like
  // countryRegion, when the member hid their location.
  city: City | null;
  careerStage: string | null;
  linkedinUrl: string | null;
  learningTopics: string | null;
  bio: string | null;
  interestAreas: InterestArea[];
  availability: ApplicationAvailability[];
  // What the member is open to being contacted about (Profile.openTo).
  openTo: OpenToTag[];
};

// Curated "who to talk to" lists shown above the Directory grid. Each list is
// already capped, excludes the viewer, and is gated by the same listInDirectory
// / tier / suspended rules as the full listing.
export type DirectoryRecommendations = {
  newMembers: DirectoryMember[];
  sharedCommunities: DirectoryMember[];
  sharedInterests: DirectoryMember[];
  // The viewer's own communities / interests+skills that the two shared lists
  // are matched on, by display name — shown in the section descriptions so a
  // member can see why these people were suggested.
  basis: { communities: string[]; interests: string[] };
};

// What two members have in common, by display name — used to prefill message
// starter templates. Each list is capped and may be empty.
export type SharedContext = {
  communities: string[];
  skills: string[];
  interests: string[];
};

export const NEW_MEMBER_WINDOW_DAYS = 30;

export const DIRECTORY_TIER_LABELS: Record<Tier, string> = TIER_LABELS;

export const TIER_BADGE_VARIANT: Record<Tier, "success" | "info" | "warning" | "neutral"> = {
  [Tier.active]: "success",
  [Tier.associate]: "info",
  [Tier.student]: "warning",
  [Tier.friend]: "neutral",
};
