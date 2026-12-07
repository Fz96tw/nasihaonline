import Link from "next/link";
import { requireAdminPage } from "@/lib/admin-page";
import { TeamMemberForm } from "@/components/admin/team-member-form";

export default async function NewTeamMemberPage() {
  await requireAdminPage();

  return (
    <main className="mx-auto flex min-h-screen w-full max-w-2xl flex-col gap-6 p-8">
      <div>
        <Link href="/admin/team" className="text-sm text-muted-foreground hover:underline">
          ← Back to Our Team
        </Link>
        <h1 className="mt-2 text-3xl font-bold tracking-tight">Add Team Member</h1>
        <p className="text-muted-foreground">
          New members are added to the end of the public page; use reorder from the list to move them.
        </p>
      </div>
      <TeamMemberForm />
    </main>
  );
}
