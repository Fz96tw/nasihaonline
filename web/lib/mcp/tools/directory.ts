import "server-only";
import { z } from "zod";
import { db } from "@/lib/db";
import { ApplicationAvailability, InterestArea, OpenToTag, Tier } from "@/lib/generated/prisma/enums";
import { INTEREST_AREA_LABELS } from "@/lib/interest-areas";
import { normalizeProfileLink } from "@/lib/profile-link";
import type { DirectoryMember } from "@/lib/members";
import {
  getDirectoryMemberById,
  getDirectoryMembers,
  getSharedContext,
  searchDirectoryMembers,
} from "@/lib/members-server";
import { notFound } from "@/lib/mcp/runner";
import { defineTool } from "@/lib/mcp/tool";
import { page, pageInput, pageOutput, plural } from "@/lib/mcp/tools/common";

// Member Directory tools (docs/mcp-design.md §4.1, §5.3): exactly the fields
// the web directory card shows, through the same visibility gate
// (listInDirectory, directory tiers, not suspended, showSpecialtyLocation) —
// members-server.ts enforces it inside every query used here. No avatar,
// email or contact details.

const memberCard = z.object({
  id: z.string(),
  name: z.string().nullable(),
  tier: z.string().nullable(),
  titleSpecialty: z.string().nullable(),
  countryRegion: z.string().nullable(),
  city: z.string().nullable(),
  careerStage: z.string().nullable(),
  skills: z.array(z.string()),
  expertiseAreas: z.array(z.string()),
  interestAreas: z.array(z.string()),
  learningTopics: z.string().nullable(),
  availability: z.array(z.string()),
  openTo: z.array(z.string()),
  bio: z.string().nullable(),
  linkedinUrl: z.string().nullable(),
  url: z.string(),
});

type MemberCard = z.infer<typeof memberCard>;

function toCard(member: DirectoryMember, siteUrl: string): MemberCard {
  return {
    id: member.id,
    name: member.name,
    tier: member.tier,
    titleSpecialty: member.titleSpecialty,
    countryRegion: member.countryRegion,
    city: member.city?.name ?? null,
    careerStage: member.careerStage,
    skills: member.skills.map((skill) => skill.name),
    expertiseAreas: member.expertiseAreas,
    interestAreas: member.interestAreas.map((area) => INTEREST_AREA_LABELS[area] ?? area),
    learningTopics: member.learningTopics,
    availability: member.availability,
    openTo: member.openTo,
    bio: member.bio,
    linkedinUrl: member.linkedinUrl ? normalizeProfileLink(member.linkedinUrl) || null : null,
    url: `${siteUrl}/members/${member.id}`,
  };
}

const includesFold = (haystack: string | null | undefined, needle: string) =>
  !!haystack && haystack.toLocaleLowerCase().includes(needle.toLocaleLowerCase());

export const searchMembersTool = defineTool({
  name: "directory_search_members",
  kind: "read",
  permission: "member",
  title: "Search the NASIHA Member Directory",
  description:
    "Find NASIHA members by free text (name, specialty, skills, bio) and/or filters. Returns directory cards with the same fields the website shows; members who hid themselves from the Directory are never returned. Use directory_get_member for one member's details.",
  inputSchema: z.object({
    query: z.string().trim().max(200).optional().describe("Free-text search, e.g. 'pediatric cardiology' or a name."),
    skills: z.array(z.string().max(100)).max(10).optional().describe("Every listed skill must match (case-insensitive substring)."),
    interestAreas: z.array(z.enum(Object.values(InterestArea) as [string, ...string[]])).max(10).optional(),
    country: z.string().max(100).optional().describe("Country or region, case-insensitive substring."),
    tier: z.enum(Object.values(Tier) as [string, ...string[]]).optional(),
    openTo: z.array(z.enum(Object.values(OpenToTag) as [string, ...string[]])).max(5).optional().describe("Members open to any of these."),
    availability: z
      .array(z.enum(Object.values(ApplicationAvailability) as [string, ...string[]]))
      .max(3)
      .optional()
      .describe("Members available in any of these formats."),
    communityId: z.string().max(64).optional().describe("Only members of this community (or following all communities)."),
    ...pageInput,
  }),
  outputSchema: z.object({ members: z.array(memberCard), ...pageOutput }),
  annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
  async handler(args, ctx) {
    const pool = args.query ? await searchDirectoryMembers(args.query) : await getDirectoryMembers();
    const viewerId = ctx.member.user.id;
    // Community membership isn't on the directory card; look it up for the
    // pool only (the visibility gate above already ran).
    const inCommunity = args.communityId
      ? new Set(
          (
            await db.profile.findMany({
              where: {
                userId: { in: pool.map((member) => member.id) },
                OR: [{ followsAllCommunities: true }, { communities: { some: { communityId: args.communityId } } }],
              },
              select: { userId: true },
            })
          ).map((row) => row.userId),
        )
      : null;
    const filtered = pool.filter((member) => {
      if (member.id === viewerId) return false;
      if (args.tier && member.tier !== args.tier) return false;
      if (args.country && !includesFold(member.countryRegion, args.country)) return false;
      if (args.interestAreas?.length && !args.interestAreas.some((area) => (member.interestAreas as string[]).includes(area))) return false;
      if (args.openTo?.length && !args.openTo.some((tag) => (member.openTo as string[]).includes(tag))) return false;
      if (args.availability?.length && !args.availability.some((format) => (member.availability as string[]).includes(format))) return false;
      if (inCommunity && !inCommunity.has(member.id)) return false;
      if (args.skills?.length) {
        const names = [...member.skills.map((skill) => skill.name), ...member.expertiseAreas];
        if (!args.skills.every((wanted) => names.some((name) => includesFold(name, wanted)))) return false;
      }
      return true;
    });
    const result = page(filtered, args);
    const members = result.items.map((member) => toCard(member, ctx.siteUrl));
    return {
      data: { members, nextCursor: result.nextCursor, total: result.total },
      text:
        members.length === 0
          ? "No matching members in the Directory."
          : `Found ${plural(result.total, "member")}${result.nextCursor ? ` (showing ${members.length}; pass nextCursor for more)` : ""}: ${members
              .map((member) => `${member.name ?? "Unnamed member"}${member.titleSpecialty ? ` — ${member.titleSpecialty}` : ""}`)
              .join("; ")}.`,
    };
  },
});

export const getMemberTool = defineTool({
  name: "directory_get_member",
  kind: "read",
  permission: "member",
  title: "Get a NASIHA member's directory profile",
  description:
    "One member's directory card plus what they share with you (communities, skills, interests). Members hidden from the Directory are reported as not found.",
  inputSchema: z.object({ memberId: z.string().min(1).max(64).describe("Member id from directory_search_members.") }),
  outputSchema: z.object({
    member: memberCard,
    sharedWithYou: z.object({ communities: z.array(z.string()), skills: z.array(z.string()), interests: z.array(z.string()) }),
  }),
  annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
  async handler(args, ctx) {
    const member = await getDirectoryMemberById(args.memberId);
    if (!member) throw notFound();
    const shared =
      member.id === ctx.member.user.id
        ? { communities: [], skills: [], interests: [] }
        : await getSharedContext(ctx.member.user.id, member.id);
    const card = toCard(member, ctx.siteUrl);
    const sharedBits = [...shared.communities, ...shared.skills, ...shared.interests];
    return {
      data: { member: card, sharedWithYou: shared },
      text: `${card.name ?? "Unnamed member"}${card.titleSpecialty ? `, ${card.titleSpecialty}` : ""}${
        card.countryRegion ? ` (${card.countryRegion})` : ""
      }.${sharedBits.length ? ` You share: ${sharedBits.join(", ")}.` : ""} Profile: ${card.url}`,
      target: { type: "User", id: member.id },
    };
  },
});
