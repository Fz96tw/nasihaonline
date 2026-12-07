import { notFound } from "next/navigation";
import { getSessionUser } from "@/lib/auth";
import type { Role } from "@/lib/generated/prisma/enums";
import type { UserModel } from "@/lib/generated/prisma/models/User";

/**
 * Page-level gate for every /admin/* page. Anyone not allowed in (signed
 * out, suspended, or without one of `roles`) gets a plain 404, the same as
 * a URL that doesn't exist, so the admin area doesn't confirm it exists.
 * middleware.ts does the same for signed-out visitors before any page code
 * runs; this is the authoritative check (see the note there).
 *
 * /api/admin/* keeps its real 401/403 (requireRole in lib/auth.ts): API
 * callers need the distinction and aren't browsing.
 */
export async function requireAdminPage(roles: Role[] = ["admin"]): Promise<UserModel> {
  const user = await getSessionUser();
  if (!user || user.suspended || !roles.includes(user.role)) notFound();
  return user;
}
