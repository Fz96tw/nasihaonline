import "server-only";
import { z } from "zod";
import { db } from "@/lib/db";
import { defineTool } from "@/lib/mcp/tool";

const outputSchema = z.object({
  id: z.string(),
  name: z.string().nullable(),
  role: z.string(),
  tier: z.string().nullable(),
  communities: z.union([z.literal("all"), z.array(z.string())]),
  permissions: z.array(z.string()),
  permittedTools: z.array(z.string()),
  url: z.string(),
});

export const whoamiTool = defineTool({
  name: "nasiha_whoami",
  kind: "read",
  permission: "member",
  title: "Who am I on NASIHA",
  description:
    "Returns the NASIHA member this assistant is acting as: name, role, membership tier, communities, and which NASIHA tools they can use.",
  inputSchema: z.object({}),
  outputSchema,
  annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
  async handler(_args, ctx) {
    const { user } = ctx.member;
    const profile = await db.profile.findUnique({
      where: { userId: user.id },
      select: {
        followsAllCommunities: true,
        communities: { select: { community: { select: { name: true } } }, orderBy: { createdAt: "asc" } },
      },
    });
    const communities = profile?.followsAllCommunities
      ? ("all" as const)
      : (profile?.communities.map((row) => row.community.name) ?? []);

    const data = {
      id: user.id,
      name: user.name,
      role: user.role,
      tier: user.tier,
      communities,
      permissions: ctx.member.permissions,
      permittedTools: ctx.permittedTools,
      url: `${ctx.siteUrl}/members/${user.id}`,
    };
    const communityText = communities === "all" ? "all communities" : communities.join(", ") || "no communities yet";
    return {
      data,
      text: `You are ${user.name ?? "a NASIHA member"} (${user.role}${user.tier ? `, ${user.tier} tier` : ""}), in ${communityText}. Available tools: ${ctx.permittedTools.join(", ")}.`,
      target: { type: "User", id: user.id },
    };
  },
});
