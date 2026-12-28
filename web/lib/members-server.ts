import "server-only";
import { db } from "@/lib/db";
import { getCityById } from "@/lib/cities-server";
import { getProfileAvatarUrl } from "@/lib/storage";
import { searchProfileDocuments } from "@/lib/meilisearch";
import { INTEREST_AREA_LABELS } from "@/lib/interest-areas";
import {
  DIRECTORY_LISTED_TIERS,
  DIRECTORY_TIERS,
  NEW_MEMBER_WINDOW_DAYS,
  type DirectoryMember,
  type DirectoryRecommendations,
  type SharedContext,
} from "@/lib/members";
import type { ProfileModel } from "@/lib/generated/prisma/models/Profile";
import type { UserModel } from "@/lib/generated/prisma/models/User";

export type { DirectoryMember, DirectoryRecommendations };

type ProfileWithUser = ProfileModel & {
  user: Pick<UserModel, "name" | "tier">;
  skills: { skill: { id: string; name: string } }[];
};

const PROFILE_INCLUDE = {
  user: { select: { name: true, tier: true } },
  skills: { select: { skill: { select: { id: true, name: true } } } },
} as const;

/**
 * Shared shape/visibility mapping (§4.3/§4.5/§9) used both by the plain
 * Postgres listing below and by the Meilisearch-backed search path — one
 * place enforces showSpecialtyLocation regardless of which path a caller
 * takes.
 */
function toDirectoryMember(profile: ProfileWithUser): DirectoryMember {
  return {
    id: profile.userId,
    name: profile.user.name,
    avatarUrl: getProfileAvatarUrl(profile.avatarUrl),
    tier: profile.user.tier,
    skills: profile.skills.map(({ skill }) => skill),
    expertiseAreas: profile.expertiseAreas,
    titleSpecialty: profile.showSpecialtyLocation ? profile.titleSpecialty : null,
    countryRegion: profile.showSpecialtyLocation ? profile.countryRegion : null,
    city: profile.showSpecialtyLocation ? getCityById(profile.cityGeonameId) : null,
    careerStage: profile.careerStage,
    linkedinUrl: profile.linkedinUrl,
    learningTopics: profile.learningTopics,
    bio: profile.bio,
    interestAreas: profile.interestAreas,
    availability: profile.availability,
    openTo: profile.openTo,
  };
}

/**
 * The server-side enforcement point for directory visibility prefs (§4.3/§9):
 * a member with listInDirectory = false must not appear in this result set
 * at all, and one with showSpecialtyLocation = false must have those two
 * fields omitted even though the rest of their card is listed. Both rules
 * live here — in the query itself — so no caller can bypass them by reading
 * Profile directly.
 */
export async function getDirectoryMembers(): Promise<DirectoryMember[]> {
  const profiles = await db.profile.findMany({
    where: {
      listInDirectory: true,
      user: { tier: { in: DIRECTORY_LISTED_TIERS }, suspended: false },
    },
    include: PROFILE_INCLUDE,
  });

  // Sorted here, not with a Prisma orderBy: production's Postgres (Alpine
  // image, musl) collates byte-wise despite its en_US.utf8 setting, so every
  // lowercase-initial name sorted after "Z". Case- and accent-insensitive.
  return profiles.map(toDirectoryMember).sort((a, b) => compareMemberNames(a.name, b.name));
}

const memberNameCollator = new Intl.Collator("en", { sensitivity: "base", numeric: true });

/** Alphabetical by display name, ignoring case and accents; unnamed members last. */
function compareMemberNames(a: string | null, b: string | null): number {
  const left = a?.trim() ?? "";
  const right = b?.trim() ?? "";
  if (!left || !right) return left ? -1 : right ? 1 : 0;
  return memberNameCollator.compare(left, right);
}

/**
 * Batch version of getDirectoryMemberById — one query for every distinct
 * author in a forum thread rather than N+1. Same visibility gate; ids that
 * aren't directory-listed/tier-eligible are simply absent from the map.
 */
export async function getDirectoryMembersByIds(userIds: string[]): Promise<Map<string, DirectoryMember>> {
  if (userIds.length === 0) return new Map();

  const profiles = await db.profile.findMany({
    where: {
      userId: { in: userIds },
      listInDirectory: true,
      user: { tier: { in: DIRECTORY_LISTED_TIERS }, suspended: false },
    },
    include: PROFILE_INCLUDE,
  });

  return new Map(profiles.map((profile) => [profile.userId, toDirectoryMember(profile)]));
}

/**
 * Single-member lookup with the same visibility gate as getDirectoryMembers
 * (§4.3/§9) — used to decide whether a non-Directory surface (e.g. an
 * event's host) may show that member's full profile. Returns null rather
 * than an unlisted/ineligible member's data, same enforcement point as the
 * listing query.
 */
export async function getDirectoryMemberById(userId: string): Promise<DirectoryMember | null> {
  const profile = await db.profile.findFirst({
    where: {
      userId,
      listInDirectory: true,
      user: { tier: { in: DIRECTORY_LISTED_TIERS }, suspended: false },
    },
    include: PROFILE_INCLUDE,
  });

  return profile ? toDirectoryMember(profile) : null;
}

/**
 * Lightweight {id, name} list of every Directory-eligible member (§4.5's
 * listInDirectory + tier gate) — used to match `@Full Name` mention tags
 * (§4.8/§4.13) against real members without pulling each candidate's full
 * DirectoryMember shape.
 */
export async function getMentionableMembers(): Promise<{ id: string; name: string }[]> {
  const profiles = await db.profile.findMany({
    where: {
      listInDirectory: true,
      user: { tier: { in: DIRECTORY_TIERS }, name: { not: null }, suspended: false },
    },
    select: { userId: true, user: { select: { name: true } } },
  });

  return profiles
    .filter((profile): profile is typeof profile & { user: { name: string } } => profile.user.name !== null)
    .map((profile) => ({ id: profile.userId, name: profile.user.name }));
}

/**
 * Free-text directory search (§7.2/§9 — "near-instant"): Meilisearch only
 * holds the searchable fields, so hits are re-hydrated from Postgres for a
 * fresh signed avatar URL and to re-apply visibility in case the index is
 * ever briefly stale relative to a very recent preference toggle.
 */
export async function searchDirectoryMembers(query: string): Promise<DirectoryMember[]> {
  const hits = await searchProfileDocuments(query);
  if (hits.length === 0) return [];

  const profiles = await db.profile.findMany({
    where: {
      userId: { in: hits.map((hit) => hit.id) },
      listInDirectory: true,
      user: { tier: { in: DIRECTORY_LISTED_TIERS }, suspended: false },
    },
    include: PROFILE_INCLUDE,
  });

  const byId = new Map(profiles.map((profile) => [profile.userId, profile]));
  // Preserve Meilisearch's relevance ordering rather than the DB fetch order.
  return hits
    .map((hit) => byId.get(hit.id))
    .filter((profile): profile is ProfileWithUser => Boolean(profile))
    .map(toDirectoryMember);
}

/**
 * Curated lists for the top of the Directory: recently joined members, members
 * sharing a community with the viewer, and members sharing an interest area or
 * skill. Same visibility gate as getDirectoryMembers (listInDirectory, tier,
 * suspended) applied in each query, plus the viewer is always excluded. A list
 * the viewer has no basis for (e.g. no interests set, or "follows all
 * communities", where every member would match) is returned empty.
 */
export async function getDirectoryRecommendations(viewerId: string): Promise<DirectoryRecommendations> {
  const viewer = await db.profile.findUnique({
    where: { userId: viewerId },
    select: {
      interestAreas: true,
      followsAllCommunities: true,
      communities: { select: { community: { select: { id: true, name: true } } } },
      skills: { select: { skill: { select: { id: true, name: true } } } },
    },
  });

  const visible = {
    listInDirectory: true,
    userId: { not: viewerId },
  } as const;
  const visibleUser = { tier: { in: DIRECTORY_LISTED_TIERS }, suspended: false } as const;

  const viewerCommunities = viewer && !viewer.followsAllCommunities ? viewer.communities.map((c) => c.community) : [];
  const communityIds = viewerCommunities.map((community) => community.id);
  const viewerSkills = viewer?.skills.map((s) => s.skill) ?? [];
  const skillIds = viewerSkills.map((skill) => skill.id);
  const interestAreas = viewer?.interestAreas ?? [];
  const since = new Date(Date.now() - NEW_MEMBER_WINDOW_DAYS * 24 * 60 * 60 * 1000);

  const [newMembers, communityMatches, interestMatches] = await Promise.all([
    db.profile.findMany({
      // Counted from first sign-in (the welcome shout-out's stamp, lib/auth.ts), not account creation, like
      // Spotlight's New members: an account made long ago that only just signed in is new; one never used isn't.
      where: { ...visible, user: { ...visibleUser, welcomeAnnouncementSentAt: { gte: since } } },
      include: PROFILE_INCLUDE,
      orderBy: { user: { welcomeAnnouncementSentAt: "desc" } },
    }),
    communityIds.length === 0
      ? Promise.resolve([])
      : db.profile.findMany({
          where: { ...visible, user: visibleUser, communities: { some: { communityId: { in: communityIds } } } },
          include: { ...PROFILE_INCLUDE, communities: { select: { communityId: true } } },
        }),
    interestAreas.length === 0 && skillIds.length === 0
      ? Promise.resolve([])
      : db.profile.findMany({
          where: {
            ...visible,
            user: visibleUser,
            OR: [
              ...(interestAreas.length > 0 ? [{ interestAreas: { hasSome: interestAreas } }] : []),
              ...(skillIds.length > 0 ? [{ skills: { some: { skillId: { in: skillIds } } } }] : []),
            ],
          },
          include: PROFILE_INCLUDE,
        }),
  ]);

  // Every match, ranked by how much they overlap with the viewer; ties fall back to name order. No cap since
  // 2026-12-16 (was 8, from when these were short previews above the grid): each is its own Directory tab now, and
  // Spotlight's See all opens them. (The All tab stays purely alphabetical.)
  const communityIdSet = new Set(communityIds);
  const skillIdSet = new Set(skillIds);
  const interestSet = new Set(interestAreas);
  const byOverlap = <T extends ProfileWithUser>(matches: T[], score: (profile: T) => number): T[] =>
    matches
      .map((profile) => ({ profile, score: score(profile) }))
      .sort(
        (a, b) =>
          b.score - a.score || (a.profile.user.name ?? "").localeCompare(b.profile.user.name ?? ""),
      )
      .map(({ profile }) => profile);

  return {
    newMembers: newMembers.map(toDirectoryMember),
    sharedCommunities: byOverlap(communityMatches, (profile) =>
      profile.communities.filter((c) => communityIdSet.has(c.communityId)).length,
    ).map(toDirectoryMember),
    sharedInterests: byOverlap(
      interestMatches,
      (profile) =>
        profile.interestAreas.filter((area) => interestSet.has(area)).length +
        profile.skills.filter(({ skill }) => skillIdSet.has(skill.id)).length,
    ).map(toDirectoryMember),
    basis: {
      communities: viewerCommunities.map((community) => community.name),
      interests: [
        ...interestAreas.map((area) => INTEREST_AREA_LABELS[area]),
        ...viewerSkills.map((skill) => skill.name),
      ],
    },
  };
}

const SHARED_CONTEXT_LIMIT = 3;

/**
 * What the viewer and a recipient have in common (communities, skills,
 * interest areas) for prefilling message starters. Only computed for a
 * recipient who passes the Directory visibility gate — an unlisted member's
 * profile details never leak through here — and shared communities are
 * skipped when either side follows "all communities", where every community
 * would trivially match.
 */
export async function getSharedContext(viewerId: string, recipientId: string): Promise<SharedContext> {
  const empty: SharedContext = { communities: [], skills: [], interests: [] };

  const select = {
    interestAreas: true,
    followsAllCommunities: true,
    communities: { select: { community: { select: { id: true, name: true } } } },
    skills: { select: { skill: { select: { id: true, name: true } } } },
  } as const;

  const [viewer, recipient] = await Promise.all([
    db.profile.findUnique({ where: { userId: viewerId }, select }),
    db.profile.findFirst({
      where: { userId: recipientId, listInDirectory: true, user: { tier: { in: DIRECTORY_LISTED_TIERS }, suspended: false } },
      select,
    }),
  ]);
  if (!viewer || !recipient) return empty;

  const viewerCommunityIds = new Set(viewer.communities.map(({ community }) => community.id));
  const communities =
    viewer.followsAllCommunities || recipient.followsAllCommunities
      ? []
      : recipient.communities
          .filter(({ community }) => viewerCommunityIds.has(community.id))
          .map(({ community }) => community.name);

  const viewerSkillIds = new Set(viewer.skills.map(({ skill }) => skill.id));
  const skills = recipient.skills.filter(({ skill }) => viewerSkillIds.has(skill.id)).map(({ skill }) => skill.name);

  const viewerInterests = new Set(viewer.interestAreas);
  const interests = recipient.interestAreas
    .filter((area) => viewerInterests.has(area))
    .map((area) => INTEREST_AREA_LABELS[area]);

  return {
    communities: communities.slice(0, SHARED_CONTEXT_LIMIT),
    skills: skills.slice(0, SHARED_CONTEXT_LIMIT),
    interests: interests.slice(0, SHARED_CONTEXT_LIMIT),
  };
}
