import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { getSessionUser } from "@/lib/auth";
import { getConductNoticesForUser } from "@/lib/conduct-server";
import type { ConductNoticeView } from "@/lib/conduct";
import { getPrivacyRequestsForUser } from "@/lib/privacy-server";
import type { PrivacyRequestView } from "@/lib/privacy";
import { PasswordChangeForm } from "@/components/settings/password-change-form";
import { EmailChangeForm } from "@/components/settings/email-change-form";
import { getPendingEmailChange } from "@/lib/email-change-server";
import { PrivacyRequestsSection } from "@/components/settings/privacy-requests-section";
import { ConductNoticesSection } from "@/components/settings/conduct-notices-section";
import { SettingsTabs } from "@/components/settings/settings-tabs";
import { ConnectedAppsSection } from "@/components/settings/connected-apps-section";
import { listClientGrants } from "@/lib/mcp/grants-server";

export const metadata: Metadata = {
  title: "Settings",
};

const TAB_VALUES = ["password", "email", "privacy", "apps", "conduct"] as const;

export default async function SettingsPage({
  searchParams,
}: {
  searchParams: { tab?: string };
}) {
  const user = await getSessionUser();
  if (!user) redirect("/sign-in");

  const notices = await getConductNoticesForUser(user.id);
  const noticeViews: ConductNoticeView[] = notices.map((notice) => ({
    id: notice.id,
    description: notice.description,
    actionTaken: notice.actionTaken!,
    actionTakenAt: notice.actionTakenAt!.toISOString(),
    acknowledgedAt: notice.acknowledgedAt ? notice.acknowledgedAt.toISOString() : null,
  }));
  const unacknowledgedConductCount = noticeViews.filter((notice) => !notice.acknowledgedAt).length;

  const privacyRequests = await getPrivacyRequestsForUser(user.id);
  const privacyRequestViews: PrivacyRequestView[] = privacyRequests.map((request) => ({
    id: request.id,
    type: request.type,
    status: request.status,
    requestedAt: request.requestedAt.toISOString(),
    fulfilledAt: request.fulfilledAt ? request.fulfilledAt.toISOString() : null,
  }));
  const pendingPrivacyCount = privacyRequestViews.filter((request) => request.status === "pending").length;

  const connectedApps = await listClientGrants(user.id);
  const pendingEmailChange = await getPendingEmailChange(user.id);

  const showConduct = noticeViews.length > 0;
  const requestedTab = TAB_VALUES.find((tab) => tab === searchParams.tab);
  const defaultTab = requestedTab && (requestedTab !== "conduct" || showConduct) ? requestedTab : "password";

  return (
    <main className="mx-auto flex max-w-[640px] flex-col gap-8 px-3 py-4 sm:px-8 sm:py-8">
      <div>
        <h1 className="text-3xl font-bold tracking-tight">Settings</h1>
        <p className="text-muted-foreground">
          Manage your account security and privacy. Notification and digest preferences arrive in a
          later phase.
        </p>
      </div>

      <SettingsTabs
        defaultTab={defaultTab}
        pendingPrivacyCount={pendingPrivacyCount}
        unacknowledgedConductCount={unacknowledgedConductCount}
        passwordContent={
          <section className="flex flex-col gap-4 rounded-[10px] border bg-card p-6 shadow-sm">
            <div>
              <h2 className="text-lg font-semibold">Password</h2>
              <p className="text-sm text-muted-foreground">Change the password you use to sign in.</p>
            </div>
            <PasswordChangeForm />
          </section>
        }
        emailContent={
          <section className="flex flex-col gap-4 rounded-[10px] border bg-card p-6 shadow-sm">
            <div>
              <h2 className="text-lg font-semibold">Email address</h2>
              <p className="text-sm text-muted-foreground">
                Change the email you sign in with. NASIHA emails go to this address too. We&apos;ll send a
                code to the new address to confirm it&apos;s yours.
              </p>
            </div>
            <EmailChangeForm currentEmail={user.email} initialPendingEmail={pendingEmailChange} />
          </section>
        }
        privacyContent={
          <section className="flex flex-col gap-4 rounded-[10px] border bg-card p-6 shadow-sm">
            <div>
              <h2 className="text-lg font-semibold">Privacy</h2>
              <p className="text-sm text-muted-foreground">
                Request access to or deletion of your personal data.
              </p>
            </div>
            <PrivacyRequestsSection initialRequests={privacyRequestViews} />
          </section>
        }
        appsContent={
          <section className="flex flex-col gap-4 rounded-[10px] border bg-card p-6 shadow-sm">
            <div>
              <h2 className="text-lg font-semibold">Connected AI apps</h2>
              <p className="text-sm text-muted-foreground">
                AI assistants you&apos;ve connected to your NASIHA account. They can see only what you can
                see on NASIHA. Disconnecting an app blocks it from your account right away.{" "}
                <Link href="/ai-assistants" className="underline underline-offset-2">
                  How to connect an assistant
                </Link>
              </p>
            </div>
            <ConnectedAppsSection initialClients={connectedApps} />
          </section>
        }
        conductContent={
          showConduct ? (
            <section className="flex flex-col gap-4 rounded-[10px] border bg-card p-6 shadow-sm">
              <div>
                <h2 className="text-lg font-semibold">Conduct notices</h2>
                <p className="text-sm text-muted-foreground">
                  Visible only to you and to admins — never shown to other members. Acknowledging a
                  notice only clears it from your Dashboard; it stays here for your records.
                </p>
              </div>
              <ConductNoticesSection initialNotices={noticeViews} />
            </section>
          ) : null
        }
      />
    </main>
  );
}
