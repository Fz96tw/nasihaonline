import { NextResponse } from "next/server";
import { wrapStatsQuerySchema } from "@/lib/validation/wrap";
import { getWrapForViewer } from "@/lib/wrap-server";
import { withAdmin } from "@/lib/wrap-route";

/**
 * GET /api/admin/wraps/[id]/stats?userId=: any member's stats for a wrap, in
 * any state, for the admin preview (computed and cached on first request).
 */
export async function GET(request: Request, { params }: { params: { id: string } }) {
  return withAdmin(async (admin) => {
    const { id } = params;
    const parsed = wrapStatsQuerySchema.safeParse({ userId: new URL(request.url).searchParams.get("userId") });
    if (!parsed.success) return NextResponse.json({ error: "userId is required" }, { status: 400 });
    const result = await getWrapForViewer(admin, id, parsed.data.userId);
    if (!result || result.status === "not_found") return NextResponse.json({ error: "Not found" }, { status: 404 });
    return NextResponse.json(result);
  });
}
