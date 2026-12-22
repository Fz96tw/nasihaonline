import { NextResponse, type NextRequest } from "next/server";
import { AuthError, authErrorResponse, requireUser } from "@/lib/auth";
import { getSuggestedReviewers } from "@/lib/review-server";
import { MAX_REVIEW_SKILLS } from "@/lib/validation/review";

const MAX_EXCLUDED = 100;

/**
 * GET /api/review-feedback/suggested-reviewers?skillIds=a&skillIds=b&exclude=u1
 * — Directory-visible members whose profile skills match the expertise the
 * submitter asked for, best match first. Same auth gate as /api/members
 * (any signed-in member); only Directory-listed members are ever returned.
 */
export async function GET(request: NextRequest) {
  let user;
  try {
    user = await requireUser();
  } catch (error) {
    if (error instanceof AuthError) return authErrorResponse(error);
    throw error;
  }

  const params = request.nextUrl.searchParams;
  const skillIds = params.getAll("skillIds").filter(Boolean).slice(0, MAX_REVIEW_SKILLS);
  const exclude = params.getAll("exclude").filter(Boolean).slice(0, MAX_EXCLUDED);
  const reviewers = await getSuggestedReviewers(user.id, skillIds, exclude);

  return NextResponse.json({ reviewers }, { headers: { "cache-control": "no-store" } });
}
