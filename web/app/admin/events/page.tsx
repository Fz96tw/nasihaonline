import Link from "next/link";
import { requireAdminPage } from "@/lib/admin-page";
import { getPastEventsForAttendance } from "@/lib/attendance-server";
import { AdminEventAttendanceQueue } from "@/components/admin-event-attendance-queue";

/**
 * Role-gated the same way as /admin (see that page's comment): the 404 for
 * non-admins comes from requireAdminPage; the POST route underneath is the literal, directly-
 * testable 403/401 for a non-host, non-admin caller.
 */
export default async function AdminEventsPage() {
  await requireAdminPage();

  const events = await getPastEventsForAttendance();

  return (
    <main className="mx-auto flex min-h-screen w-full max-w-5xl flex-col gap-6 p-8">
      <div>
        <Link href="/admin" className="text-sm text-muted-foreground hover:underline">
          ← Back to Admin
        </Link>
        <h1 className="mt-2 text-3xl font-bold tracking-tight">Event Attendance</h1>
        <p className="text-muted-foreground">
          Record a host&apos;s attendance for a past event to auto-post their Knowledge Hours earn transaction.
        </p>
      </div>

      <AdminEventAttendanceQueue initialEvents={events} />
    </main>
  );
}
