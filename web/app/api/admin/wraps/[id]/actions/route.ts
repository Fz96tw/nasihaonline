import { NextResponse } from "next/server";
import { wrapActionSchema } from "@/lib/validation/wrap";
import { runWrapAction } from "@/lib/wrap-server";
import { withAdmin } from "@/lib/wrap-route";
import { parseBody } from "@/lib/weekly-reflection-route";

/**
 * POST /api/admin/wraps/[id]/actions: Start pilot ({action: "pilot",
 * memberIds}), Launch to everyone / Relaunch ("launch"), End now ("end") or
 * Withdraw ("withdraw"). A refused action (no pilot members, an overlapping
 * live wrap, a wrong state) answers 400/409 with a message and changes nothing.
 */
export async function POST(request: Request, { params }: { params: { id: string } }) {
  return withAdmin(async (admin) => {
    const { id } = params;
    const body = await parseBody(request, wrapActionSchema);
    if ("response" in body) return body.response;
    const wrap = await runWrapAction(admin.id, id, body.data.action, {
      memberIds: body.data.action === "pilot" ? body.data.memberIds : undefined,
    });
    return NextResponse.json({ status: wrap.status });
  });
}
