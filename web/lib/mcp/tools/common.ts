import "server-only";
import { z } from "zod";
import { Role } from "@/lib/generated/prisma/enums";
import type { UserModel } from "@/lib/generated/prisma/models/User";
import { McpToolError } from "@/lib/mcp/runner";
import { MAX_PAGE_SIZE, paginate, type Page } from "@/lib/mcp/paginate";

// Shared bits for the NASIHA MCP read tools (objective 4).

export const pageInput = {
  limit: z.number().int().min(1).max(MAX_PAGE_SIZE).optional().describe(`Results per page (default 20, max ${MAX_PAGE_SIZE}).`),
  cursor: z.string().max(200).optional().describe("Opaque cursor from a previous call's nextCursor."),
};

export const pageOutput = {
  nextCursor: z.string().nullable(),
  total: z.number().int(),
};

/** Same "privileged" rule the web pages use: Library Stewards (moderators) and admins see everything. */
export function isPrivileged(user: Pick<UserModel, "role">): boolean {
  return user.role === Role.moderator || user.role === Role.admin;
}

export function page<T>(items: T[], args: { limit?: number; cursor?: string }): Page<T> {
  const result = paginate(items, args);
  if (!result) throw new McpToolError("That cursor isn't valid. Start again without a cursor.");
  return result;
}

export function plural(count: number, noun: string): string {
  return `${count} ${noun}${count === 1 ? "" : "s"}`;
}
