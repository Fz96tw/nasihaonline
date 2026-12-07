import Link from "next/link";
import { requireAdminPage } from "@/lib/admin-page";
import { getAdminUsers } from "@/lib/users-server";
import { UserTable } from "@/components/admin/user-table";

export default async function AdminUsersPage() {
  await requireAdminPage();

  const users = await getAdminUsers();

  return (
    <main className="mx-auto flex min-h-screen w-full max-w-5xl flex-col gap-6 p-8">
      <div>
        <Link href="/admin" className="text-sm text-muted-foreground hover:underline">
          ← Back to Admin
        </Link>
        <h1 className="mt-2 text-3xl font-bold tracking-tight">Users</h1>
        <p className="text-muted-foreground">
          Search and manage member accounts — role, tier, and suspension status.
        </p>
      </div>

      <UserTable users={users} />
    </main>
  );
}
