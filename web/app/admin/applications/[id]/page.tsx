import Link from "next/link";
import { notFound } from "next/navigation";
import { requireAdminPage } from "@/lib/admin-page";
import { db } from "@/lib/db";
import {
  formatGuestReferral,
  getApplicantAccountActivity,
  STATUS_LABELS,
  STATUS_BADGE_VARIANT,
} from "@/lib/applications";
import { TIER_LABELS } from "@/lib/validation/application-review";
import { HOW_HEARD_LABELS } from "@/lib/validation/application";
import { getProfileLinkLabel, normalizeProfileLink } from "@/lib/profile-link";
import { LocalDateTime } from "@/components/local-date-time";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { AdminApplicationReviewForm } from "@/components/admin-application-review-form";
import { AdminResendInviteButton } from "@/components/admin-resend-invite-button";
import { ApplicantLastLogin } from "@/components/admin/applicant-last-login";

const PENDING_STATUSES = new Set(["submitted", "under_review"]);

function Field({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div>
      <dt className="text-xs font-medium uppercase tracking-wide text-muted-foreground">{label}</dt>
      <dd className="mt-1 text-sm">{value || "—"}</dd>
    </div>
  );
}

export default async function AdminApplicationDetailPage({
  params,
}: {
  params: { id: string };
}) {
  await requireAdminPage();

  const application = await db.membershipApplication.findUnique({
    where: { id: params.id },
    include: {
      referredBy: { select: { name: true } },
      referredViaEvent: { select: { title: true } },
      upgradeFrom: { select: { id: true, name: true, tier: true } },
    },
  });
  if (!application) notFound();
  const applicationLink = normalizeProfileLink(application.linkedinUrl ?? "");
  const accountActivity =
    application.status === "approved"
      ? (await getApplicantAccountActivity([application.email])).get(application.email.toLowerCase())
      : undefined;

  const isPending = PENDING_STATUSES.has(application.status);

  return (
    <main className="mx-auto flex min-h-screen w-full max-w-3xl flex-col gap-6 p-8">
      <div>
        <Link href="/admin/applications" className="text-sm text-muted-foreground hover:underline">
          ← Back to applications
        </Link>
        <div className="mt-2 flex items-center gap-3">
          <h1 className="text-3xl font-bold tracking-tight">
            {application.firstName} {application.lastName}
          </h1>
          <Badge variant={STATUS_BADGE_VARIANT[application.status]}>
            {STATUS_LABELS[application.status]}
          </Badge>
          {application.upgradeFromUserId && (
            <Badge variant="warning" title="An existing Friend of NASIHA asking to move to a full tier. Approving changes their account's tier; no invite is sent.">
              Upgrade from Friend
            </Badge>
          )}
          {application.sourcedFromDonation && (
            <Badge variant="info" title="Auto-submitted from the donate form's Friend of NASIHA checkbox — professional title and how-heard were never collected.">
              From donation
            </Badge>
          )}
        </div>
      </div>

      <Card>
        <CardHeader>
          <CardTitle className="text-lg">Application</CardTitle>
        </CardHeader>
        <CardContent>
          <dl className="grid gap-4 sm:grid-cols-2">
            <Field label="Email" value={application.email} />
            <Field label="Professional title / Occupation" value={application.professionalTitle} />
            <Field
              label={applicationLink ? getProfileLinkLabel(applicationLink) : "LinkedIn / Website"}
              value={
                applicationLink ? (
                  <a
                    href={applicationLink}
                    target="_blank"
                    rel="noreferrer"
                    className="text-primary hover:underline"
                  >
                    {application.linkedinUrl}
                  </a>
                ) : null
              }
            />
            <Field
              label="Requested tier"
              value={application.requestedTier ? TIER_LABELS[application.requestedTier] : "No preference"}
            />
            <Field label="Country / Region" value={application.countryRegion} />
            <Field
              label="How did you hear about NASIHA?"
              value={
                application.howHeardSource
                  ? [
                      HOW_HEARD_LABELS[application.howHeardSource],
                      application.howHeardMemberName,
                      application.howHeardOtherDetail,
                    ]
                      .filter(Boolean)
                      .join(" — ")
                  : null
              }
            />
            {application.referredByUserId && (
              <Field
                label="Referral"
                value={formatGuestReferral(application.referredBy?.name, application.referredViaEvent?.title)}
              />
            )}
            {application.upgradeFromUserId && (
              <Field
                label="Existing account"
                value={
                  application.upgradeFrom ? (
                    <Link href={`/admin/users/${application.upgradeFrom.id}`} className="text-primary hover:underline">
                      {application.upgradeFrom.name ?? application.email}
                      {application.upgradeFrom.tier ? ` (currently ${TIER_LABELS[application.upgradeFrom.tier]})` : ""}
                    </Link>
                  ) : (
                    "Account no longer exists"
                  )
                }
              />
            )}
            {application.expertiseToShare && (
              <div className="sm:col-span-2">
                <Field label="Expertise to share" value={application.expertiseToShare} />
              </div>
            )}
            {application.whyJoin && (
              <div className="sm:col-span-2">
                <Field
                  label={application.upgradeFromUserId ? "Why they'd like to upgrade" : "Why join"}
                  value={<span className="whitespace-pre-wrap">{application.whyJoin}</span>}
                />
              </div>
            )}
            <Field label="Submitted" value={<LocalDateTime iso={application.createdAt.toISOString()} />} />
            <Field label="Email updates opt-in" value={application.emailUpdatesOptIn ? "Yes" : "No"} />
          </dl>
        </CardContent>
      </Card>

      {isPending ? (
        <AdminApplicationReviewForm
          applicationId={application.id}
          requestedTier={application.requestedTier}
          isUpgrade={!!application.upgradeFromUserId}
        />
      ) : (
        <Card>
          <CardHeader>
            <CardTitle className="text-lg">Review outcome</CardTitle>
          </CardHeader>
          <CardContent className="grid gap-4 sm:grid-cols-2">
            <Field
              label="Decision"
              value={
                <Badge variant={STATUS_BADGE_VARIANT[application.status]}>
                  {STATUS_LABELS[application.status]}
                </Badge>
              }
            />
            {application.assignedTier && (
              <Field label="Assigned tier" value={TIER_LABELS[application.assignedTier]} />
            )}
            <Field label="Reviewed by" value={application.reviewedByEmail} />
            <Field
              label="Reviewed at"
              value={application.reviewedAt ? <LocalDateTime iso={application.reviewedAt.toISOString()} /> : null}
            />
            {application.status === "approved" && (
              <Field label="Last login" value={<ApplicantLastLogin activity={accountActivity} />} />
            )}
            <div className="sm:col-span-2">
              <Field
                label={`Admin note${application.adminNoteVisibleToApplicant ? " (visible to applicant)" : ""}`}
                value={application.adminNote}
              />
            </div>
            {application.status === "approved" && !application.upgradeFromUserId && (
              <AdminResendInviteButton applicationId={application.id} lastInvitedAt={application.lastInvitedAt} />
            )}
          </CardContent>
        </Card>
      )}
    </main>
  );
}
