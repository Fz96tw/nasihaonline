import { NextResponse } from "next/server";
import { AuthError, authErrorResponse, requireRole } from "@/lib/auth";
import { Role } from "@/lib/generated/prisma/enums";
import { WrapError } from "@/lib/wrap";

/**
 * Shared shell for the /api/admin/wraps routes: admin-only (anyone else gets
 * the standard 401/403 from requireRole), with WrapError mapped to its status
 * and message so a refused action reaches the admin as a clear message.
 */
export async function withAdmin(
  handler: (admin: Awaited<ReturnType<typeof requireRole>>) => Promise<NextResponse>,
  authorize: () => Promise<Awaited<ReturnType<typeof requireRole>>> = () => requireRole([Role.admin]),
): Promise<NextResponse> {
  let admin;
  try {
    admin = await authorize();
  } catch (error) {
    if (error instanceof AuthError) return authErrorResponse(error);
    throw error;
  }
  try {
    return await handler(admin);
  } catch (error) {
    if (error instanceof WrapError) return NextResponse.json({ error: error.message }, { status: error.status });
    throw error;
  }
}
