import Link from "next/link";
import { ArrowDown, ArrowUp, ArrowUpDown } from "lucide-react";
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

type SortKey = "status" | "submitted" | "lastLogin";
type SortDir = "asc" | "desc";
const SORT_KEYS: SortKey[] = ["status", "submitted", "lastLogin"];
// Workflow order (schema enum order): submitted → under review → approved → rejected.
const STATUS_ORDER: ApplicationStatus[] = Object.values(ApplicationStatus);

/**
 * Sortable column header — a plain link (server-rendered page, sort lives in
 * the URL alongside the filters). Clicking the active column flips direction;
 * a new column starts at its natural direction (newest first for dates).
 */
function SortableHead({
  label,
  sortKey,
  sort,
  dir,
  hrefFor,
  title,
}: {
  label: string;
  sortKey: SortKey;
  sort: SortKey;
  dir: SortDir;
  hrefFor: (key: SortKey, dir: SortDir) => string;
  title?: string;
}) {
  const active = sort === sortKey;
  const nextDir: SortDir = active ? (dir === "asc" ? "desc" : "asc") : sortKey === "status" ? "asc" : "desc";
  const Icon = active ? (dir === "asc" ? ArrowUp : ArrowDown) : ArrowUpDown;
  return (
    <TableHead aria-sort={active ? (dir === "asc" ? "ascending" : "descending") : "none"} title={title}>
      <Link href={hrefFor(sortKey, nextDir)} scroll={false} className="flex items-center gap-1 hover:text-foreground">
        {label}
        <Icon className={`h-3.5 w-3.5 ${active ? "" : "text-muted-foreground/50"}`} />
      </Link>
    </TableHead>
  );
}

/**
 * Role-gated the same way as /admin (see that page's comment): the Forbidden
 * UI here is a 200; GET /api/admin/applications is the literal,
 * directly-testable 403 for this same check.
 */
export default async function AdminApplicationsPage({
  searchParams,
}: {
  searchParams: { status?: string; referredBy?: string; sort?: string; dir?: string };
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

  const sort: SortKey = SORT_KEYS.includes(searchParams.sort as SortKey)
    ? (searchParams.sort as SortKey)
    : "submitted";
  const dir: SortDir = searchParams.dir === "asc" ? "asc" : "desc";
  const sign = dir === "asc" ? 1 : -1;

  // Last-login rank: never signed up < signed up but no activity (by sign-up
  // date) < last seen (by date), so ascending surfaces the approved applicants
  // who never came back. Non-approved rows have no login and always sort last.
  const lastLoginRank = (application: (typeof applications)[number]): [number, number] => {
    const activity = accountActivity.get(application.email.toLowerCase());
    if (!activity) return [0, 0];
    if (!activity.lastActiveAt) return [1, activity.createdAt.getTime()];
    return [2, activity.lastActiveAt.getTime()];
  };

  // Array.prototype.sort is stable, and rows arrive newest-first, so ties
  // (e.g. same status) stay newest-submitted first.
  const sorted = [...applications].sort((a, b) => {
    if (sort === "status") {
      return sign * (STATUS_ORDER.indexOf(a.status) - STATUS_ORDER.indexOf(b.status));
    }
    if (sort === "lastLogin") {
      const aApproved = a.status === ApplicationStatus.approved;
      const bApproved = b.status === ApplicationStatus.approved;
      if (aApproved !== bApproved) return aApproved ? -1 : 1;
      if (!aApproved) return 0;
      const [aTier, aTime] = lastLoginRank(a);
      const [bTier, bTime] = lastLoginRank(b);
      return sign * (aTier - bTier || aTime - bTime);
    }
    return sign * (a.createdAt.getTime() - b.createdAt.getTime());
  });

  const hrefFor = (key: SortKey, nextDir: SortDir) => {
    const params = new URLSearchParams();
    if (status) params.set("status", status);
    if (referredBy) params.set("referredBy", referredBy);
    params.set("sort", key);
    params.set("dir", nextDir);
    return `/admin/applications?${params.toString()}`;
  };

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
        <input type="hidden" name="sort" value={sort} />
        <input type="hidden" name="dir" value={dir} />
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
              <SortableHead label="Status" sortKey="status" sort={sort} dir={dir} hrefFor={hrefFor} />
              <TableHead>How heard</TableHead>
              <SortableHead label="Submitted" sortKey="submitted" sort={sort} dir={dir} hrefFor={hrefFor} />
              <SortableHead
                label="Last login"
                sortKey="lastLogin"
                sort={sort}
                dir={dir}
                hrefFor={hrefFor}
                title="Approved applicants only: when the member was last seen signed in to the site"
              />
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
            {sorted.map((application) => (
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
