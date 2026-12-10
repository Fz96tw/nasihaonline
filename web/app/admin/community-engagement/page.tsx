import type { Metadata } from "next";
import Link from "next/link";
import { LaunchTileForm } from "@/components/admin/launch-tile-form";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { requireAdminPage } from "@/lib/admin-page";
import { db } from "@/lib/db";
import { LAUNCH_WINDOW_DAYS } from "@/lib/engagement-cards";

export const metadata: Metadata = { title: "Community Engagement" };

/**
 * /admin/community-engagement — Your Nasiha (PRD §4.19). For now one control:
 * the "New: Need help / Can help" launch tile, which runs for 60 days from
 * when an admin starts it.
 */
export default async function AdminCommunityEngagementPage() {
  await requireAdminPage();
  const settings = await db.siteSettings.findUnique({ where: { id: 1 }, select: { helpButtonsLaunchedAt: true } });
  const launchedAt = settings?.helpButtonsLaunchedAt ?? null;
  const endsAt = launchedAt ? new Date(launchedAt.getTime() + LAUNCH_WINDOW_DAYS * 24 * 60 * 60 * 1000) : null;

  return (
    <main className="mx-auto flex min-h-screen w-full max-w-4xl flex-col gap-6 p-8">
      <div>
        <Link href="/admin" className="text-sm text-muted-foreground hover:underline">
          ← Back to Admin
        </Link>
        <h1 className="mt-2 text-3xl font-bold tracking-tight">Community Engagement</h1>
        <p className="text-muted-foreground">
          Your Nasiha tiles pop up on What&apos;s New when something concerns a member. The Need help / Can help
          buttons are always in the Your Nasiha list and the + menu.
        </p>
      </div>

      <Card>
        <CardHeader>
          <CardTitle>Need help / Can help launch tile</CardTitle>
          <CardDescription>
            Introduces the new buttons to every member, at most twice and a week apart, for {LAUNCH_WINDOW_DAYS} days.
            It always waits behind real events and a new member&apos;s welcome tiles.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <LaunchTileForm launchedAt={launchedAt?.toISOString() ?? null} endsAt={endsAt?.toISOString() ?? null} />
        </CardContent>
      </Card>
    </main>
  );
}
