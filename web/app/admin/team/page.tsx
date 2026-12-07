import Link from "next/link";
import { requireAdminPage } from "@/lib/admin-page";
import { db } from "@/lib/db";
import { withSignedPhotoUrls } from "@/lib/team-server";
import { Button } from "@/components/ui/button";
import { TeamMemberTable } from "@/components/admin/team-member-table";

export default async function AdminTeamPage() {
  await requireAdminPage();

  const members = await db.teamMember.findMany({ orderBy: { displayOrder: "asc" } });

  return (
    <main className="mx-auto flex min-h-screen w-full max-w-5xl flex-col gap-6 p-8">
      <div className="flex items-center justify-between">
        <div>
          <Link href="/admin" className="text-sm text-muted-foreground hover:underline">
            ← Back to Admin
          </Link>
          <h1 className="mt-2 text-3xl font-bold tracking-tight">Our Team</h1>
          <p className="text-muted-foreground">
            Manage the public Our Team page — add, edit, reorder, or remove members.
          </p>
        </div>
        <Button asChild>
          <Link href="/admin/team/new">Add Team Member</Link>
        </Button>
      </div>

      <TeamMemberTable members={await withSignedPhotoUrls(members)} />
    </main>
  );
}
