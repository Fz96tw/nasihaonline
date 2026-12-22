import { NextResponse } from "next/server";
import { wrapFieldsSchema } from "@/lib/validation/wrap";
import { createWrap } from "@/lib/wrap-server";
import { withAdmin } from "@/lib/wrap-route";
import { parseBody } from "@/lib/weekly-reflection-route";

/** POST /api/admin/wraps: create a Nasiha Wrap, saved as Draft (PRD §4.21). */
export async function POST(request: Request) {
  return withAdmin(async (admin) => {
    const body = await parseBody(request, wrapFieldsSchema);
    if ("response" in body) return body.response;
    const wrap = await createWrap(admin.id, body.data);
    return NextResponse.json({ id: wrap.id }, { status: 201 });
  });
}
