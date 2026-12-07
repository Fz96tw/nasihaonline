import Link from "next/link";
import { requireAdminPage } from "@/lib/admin-page";
import { getWeeklyDigestSettings } from "@/lib/settings";
import { getCurrentDigest } from "@/lib/weekly-digest-job";
import { WeeklyDigestSettingsForm } from "@/components/admin/weekly-digest-settings-form";
import { WeeklyDigestActions } from "@/components/admin/weekly-digest-actions";

/**
 * Settings for the weekly activity digest announcement — when it runs, what
 * it covers, and whether inactive members get a teaser email. See the
 * SiteSettings.weeklyDigest* schema comment.
 */
export default async function AdminWeeklyDigestPage() {
  await requireAdminPage();

  const [settings, existingDigest] = await Promise.all([getWeeklyDigestSettings(), getCurrentDigest()]);

  return (
    <main className="mx-auto flex min-h-screen w-full max-w-3xl flex-col gap-6 p-8">
      <div>
        <Link href="/admin" className="text-sm text-muted-foreground hover:underline">
          ← Back to Admin
        </Link>
        <h1 className="mt-2 text-3xl font-bold tracking-tight">Community Digest</h1>
        <p className="text-muted-foreground">
          A recurring announcement summarizing new members, content and activity across the community.
        </p>
      </div>

      <WeeklyDigestActions autoPublish={settings.weeklyDigestAutoPublish} existing={existingDigest} />
      <WeeklyDigestSettingsForm initial={settings} />
    </main>
  );
}
