import { NextResponse } from "next/server";
import { wrapFieldsSchema } from "@/lib/validation/wrap";
import { updateWrap } from "@/lib/wrap-server";
import { withAdmin } from "@/lib/wrap-route";
import { parseBody } from "@/lib/weekly-reflection-route";

/** PATCH /api/admin/wraps/[id]: edit a Draft, Pilot or Withdrawn wrap (409 otherwise). */
export async function PATCH(request: Request, { params }: { params: { id: string } }) {
  return withAdmin(async (admin) => {
    const { id } = params;
    const body = await parseBody(request, wrapFieldsSchema);
    if ("response" in body) return body.response;
    await updateWrap(admin.id, id, body.data);
    return NextResponse.json({ ok: true });
  });
}
