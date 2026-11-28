import { NextResponse } from "next/server";
import { AuthError, authErrorResponse, requireUser } from "@/lib/auth";
import { ContributionError, logSelfReportedContribution } from "@/lib/contributions-server";
import { logContributionSchema } from "@/lib/validation/contribution";

/**
 * Self-report path of the §4.4 hybrid posting model: "everything without a
 * system-of-record trigger" (curating a resource, an ad-hoc knowledge
 * discussion, admin volunteer work, etc.) is submitted here and always
 * enters as `pending` — it never touches the balance until a counterpart or
 * admin confirms it (§4.4, confirm/reject endpoints are a separate
 * objective). Auto-posted earn transactions (event hosting) and spend
 * transactions (accepted meeting requests) have no path through this route.
 */
export async function POST(request: Request) {
  let user;
  try {
    user = await requireUser();
  } catch (error) {
    if (error instanceof AuthError) return authErrorResponse(error);
    throw error;
  }

  const parsed = logContributionSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: parsed.error.flatten() }, { status: 400 });
  }

  try {
    const ledgerEntry = await logSelfReportedContribution(user, parsed.data);
    return NextResponse.json({ id: ledgerEntry.id }, { status: 201 });
  } catch (error) {
    if (error instanceof ContributionError) {
      return NextResponse.json({ error: error.message }, { status: error.status });
    }
    throw error;
  }
}
