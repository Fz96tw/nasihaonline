import Link from "next/link";
import { notFound } from "next/navigation";
import { requireAdminPage } from "@/lib/admin-page";
import { db } from "@/lib/db";
import { withSignedPhotoUrl } from "@/lib/team-server";
import { TeamMemberForm } from "@/components/admin/team-member-form";

export default async function EditTeamMemberPage({ params }: { params: { id: string } }) {
  await requireAdminPage();

  const member = await db.teamMember.findUnique({ where: { id: params.id } });
  if (!member) notFound();

  const withPhoto = await withSignedPhotoUrl(member);

  return (
    <main className="mx-auto flex min-h-screen w-full max-w-2xl flex-col gap-6 p-8">
      <div>
        <Link href="/admin/team" className="text-sm text-muted-foreground hover:underline">
          ← Back to Our Team
        </Link>
        <h1 className="mt-2 text-3xl font-bold tracking-tight">Edit Team Member</h1>
      </div>
      <TeamMemberForm member={withPhoto} />
    </main>
  );
}
