import Link from "next/link";
import { redirect } from "next/navigation";
import { getSessionUser } from "@/lib/auth";
import { db } from "@/lib/db";
import {
  buildApplicationFilterWhere,
  formatGuestReferral,
  getApplicantAccountActivity,
  STATUS_LABELS,
  STATUS_BADGE_VARIANT,
} from "@/lib/applications";
import { ApplicationStatus } from "@/lib/generated/prisma/enums";
import { HOW_HEARD_LABELS } from "@/lib/validation/application";
import { LocalDateTime } from "@/components/local-date-time";
import { ApplicantLastLogin } from "@/components/admin/applicant-last-login";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";

/**
 * Role-gated the same way as /admin (see that page's comment): the Forbidden
 * UI here is a 200; GET /api/admin/applications is the literal,
 * directly-testable 403 for this same check.
 */
export default async function AdminApplicationsPage({
  searchParams,
}: {
  searchParams: { status?: string; referredBy?: string };
}) {
  const user = await getSessionUser();
  if (!user) redirect("/sign-in");

  if (user.role !== "admin") {
    return (
      <main className="flex min-h-screen flex-col items-center justify-center gap-2 p-8">
        <h1 className="text-3xl font-bold tracking-tight">Forbidden</h1>
        <p className="text-muted-foreground">You don&apos;t have access to this page.</p>
      </main>
    );
  }

  const status = searchParams.status ?? "";
  const referredBy = searchParams.referredBy ?? "";
  const where = buildApplicationFilterWhere(status || null, referredBy || null);
  const applications = await db.membershipApplication.findMany({
    where,
    orderBy: { createdAt: "desc" },
    include: { referredBy: { select: { name: true } }, referredViaEvent: { select: { title: true } } },
  });
  const accountActivity = await getApplicantAccountActivity(
    applications.filter((a) => a.status === ApplicationStatus.approved).map((a) => a.email),
  );


  return (
    <main className="mx-auto flex min-h-screen w-full max-w-5xl flex-col gap-6 p-8">
      <div>
        <Link href="/admin" className="text-sm text-muted-foreground hover:underline">
          ← Back to Admin
        </Link>
        <h1 className="mt-2 text-3xl font-bold tracking-tight">Applications</h1>
        <p className="text-muted-foreground">Review, approve, or reject membership applications.</p>
      </div>

      <form method="get" className="flex flex-wrap items-end gap-3 rounded-[10px] border p-4">
        <div className="flex flex-col gap-1">
          <label htmlFor="status" className="text-xs font-medium text-muted-foreground">
            Status
          </label>
          <select
            id="status"
            name="status"
            defaultValue={status}
            className="h-10 rounded-md border border-input bg-background px-3 text-sm"
          >
            <option value="">All</option>
            {Object.values(ApplicationStatus).map((value) => (
              <option key={value} value={value}>
                {STATUS_LABELS[value]}
              </option>
            ))}
          </select>
        </div>
        <div className="flex flex-col gap-1">
          <label htmlFor="referredBy" className="text-xs font-medium text-muted-foreground">
            Referred by (member)
          </label>
          <Input
            id="referredBy"
            name="referredBy"
            defaultValue={referredBy}
            placeholder="Search referring member's name…"
            className="w-64"
          />
        </div>
        <Button type="submit">Filter</Button>
        {(status || referredBy) && (
          <Button asChild variant="ghost">
            <Link href="/admin/applications">Clear</Link>
          </Button>
        )}
      </form>

      <div className="rounded-[10px] border shadow-sm">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Applicant</TableHead>
              <TableHead>Email</TableHead>
              <TableHead>Status</TableHead>
              <TableHead>How heard</TableHead>
              <TableHead>Submitted</TableHead>
              <TableHead title="Approved applicants only: when the member was last seen signed in to the site">
                Last login
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {applications.length === 0 && (
              <TableRow>
                <TableCell colSpan={6} className="text-center text-muted-foreground">
                  No applications match these filters.
                </TableCell>
              </TableRow>
            )}
            {applications.map((application) => (
              <TableRow key={application.id}>
                <TableCell>
                  <Link
                    href={`/admin/applications/${application.id}`}
                    className="flex items-center gap-2 font-medium text-primary hover:underline"
                  >
                    {application.firstName} {application.lastName}
                    {application.sourcedFromDonation && (
                      <Badge variant="info" title="Auto-submitted from the donate form">
                        Donation
                      </Badge>
                    )}
                  </Link>
                </TableCell>
                <TableCell className="text-muted-foreground">{application.email}</TableCell>
                <TableCell>
                  <Badge variant={STATUS_BADGE_VARIANT[application.status]}>
                    {STATUS_LABELS[application.status]}
                  </Badge>
                </TableCell>
                <TableCell className="text-muted-foreground">
                  {application.howHeardSource
                    ? [
                        HOW_HEARD_LABELS[application.howHeardSource],
                        application.howHeardMemberName,
                      ]
                        .filter(Boolean)
                        .join(": ")
                    : "—"}
                  {application.referredByUserId && (
                    <span className="block text-xs">
                      {formatGuestReferral(application.referredBy?.name, application.referredViaEvent?.title)}
                    </span>
                  )}
                </TableCell>
                <TableCell className="text-muted-foreground">
                  <LocalDateTime iso={application.createdAt.toISOString()} dateOnly />
                </TableCell>
                <TableCell className="text-xs text-muted-foreground">
                  {application.status === ApplicationStatus.approved ? (
                    <ApplicantLastLogin
                      activity={accountActivity.get(application.email.toLowerCase())}
                      dateOnly
                    />
                  ) : (
                    "—"
                  )}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
    </main>
  );
}
