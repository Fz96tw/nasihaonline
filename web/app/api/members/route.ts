import { NextResponse, type NextRequest } from "next/server";
import { AuthError, authErrorResponse, requireUser } from "@/lib/auth";
import { getDirectoryMembers, searchDirectoryMembers } from "@/lib/members-server";
import { DIRECTORY_TIERS } from "@/lib/members";

export async function GET(request: NextRequest) {
  try {
    await requireUser();
  } catch (error) {
    if (error instanceof AuthError) return authErrorResponse(error);
    throw error;
  }

  // Empty/absent query = full browse listing (plain Postgres query, sorted
  // by name); a real query is delegated to Meilisearch (§7.2/§9) rather than
  // scanning Postgres for a text match.
  const query = request.nextUrl.searchParams.get("q")?.trim() ?? "";
  const listed = query ? await searchDirectoryMembers(query) : await getDirectoryMembers();
  // ?scope=directory is the Directory page itself, which lists Friend-tier
  // members too. Every other caller is a people picker (Inbox recipients,
  // invitees, co-hosts, @mentions), where Friends can't be picked (§2.2).
  const members =
    request.nextUrl.searchParams.get("scope") === "directory"
      ? listed
      : listed.filter((member) => member.tier && DIRECTORY_TIERS.includes(member.tier));

  return NextResponse.json(
    { members },
    { headers: { "cache-control": "no-store" } },
  );
}
