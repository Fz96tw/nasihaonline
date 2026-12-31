import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { getSessionUser } from "@/lib/auth";
import { db } from "@/lib/db";
import { ApplicationStatus, Tier } from "@/lib/generated/prisma/enums";
import { getPendingTierUpgrade, getTierUpgradeFormDefaults } from "@/lib/tier-upgrade-server";
import { TIER_LABELS } from "@/lib/validation/application-review";
import { BackLink } from "@/components/back-link";
import { LocalDateTime } from "@/components/local-date-time";
import { TierUpgradeForm } from "@/components/profile/tier-upgrade-form";

export const metadata: Metadata = {
  title: "Upgrade your membership",
};

/** /profile/upgrade — Friend → Associate/Student/Active request (PRD §3.5). */
export default async function TierUpgradePage() {
  const user = await getSessionUser();
  if (!user) redirect("/sign-in");

  const pending = user.tier === Tier.friend ? await getPendingTierUpgrade(user.id) : null;
  const lastRejected =
    user.tier === Tier.friend && !pending
      ? await db.membershipApplication.findFirst({
          where: { upgradeFromUserId: user.id, status: ApplicationStatus.rejected },
          orderBy: { reviewedAt: "desc" },
          select: { adminNote: true, adminNoteVisibleToApplicant: true, reviewedAt: true },
        })
      : null;

  return (
    <main className="mx-auto flex max-w-2xl flex-col gap-6 px-3 py-4 sm:px-8 sm:py-8">
      <BackLink fallbackHref="/profile" className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:underline" />
      <div>
        <h1 className="text-2xl font-bold tracking-tight">Upgrade your membership</h1>
        <p className="mt-2 text-sm text-muted-foreground">
          As a Friend of NASIHA you can follow members, join forum discussions, explore the Library and attend events.
          Associate, Student / Trainee and Active members can also message members and request 1:1 meetings.
        </p>
      </div>

      {user.tier !== Tier.friend ? (
        <p className="rounded-[10px] border p-4 text-sm">
          You&apos;re already a(n) {user.tier ? TIER_LABELS[user.tier] : "member"}, so there&apos;s nothing to upgrade.{" "}
          <Link href="/profile" className="text-primary hover:underline">
            Back to your profile
          </Link>
        </p>
      ) : pending ? (
        <div className="rounded-[10px] border p-4 text-sm">
          <p className="font-medium">Your upgrade request is under review.</p>
          <p className="mt-1 text-muted-foreground">
            You asked to become a(n) {pending.requestedTier ? TIER_LABELS[pending.requestedTier] : "full member"} on{" "}
            <LocalDateTime iso={pending.createdAt.toISOString()} dateOnly />. The Board will let you know by notification
            and email.
          </p>
        </div>
      ) : (
        <>
          {lastRejected && (
            <div className="rounded-[10px] border p-4 text-sm">
              <p className="font-medium">Your last upgrade request wasn&apos;t approved.</p>
              {lastRejected.adminNoteVisibleToApplicant && lastRejected.adminNote && (
                <p className="mt-1 whitespace-pre-wrap text-muted-foreground">Note from the Board: {lastRejected.adminNote}</p>
              )}
              <p className="mt-1 text-muted-foreground">You&apos;re welcome to send a new request below.</p>
            </div>
          )}
          <TierUpgradeForm defaultValues={await getTierUpgradeFormDefaults(user)} />
        </>
      )}
    </main>
  );
}
