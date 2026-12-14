import type { Metadata } from "next";
import Link from "next/link";
import { LaunchTileForm } from "@/components/admin/launch-tile-form";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { requireAdminPage } from "@/lib/admin-page";
import { db } from "@/lib/db";
import { SPOTLIGHT_EVENTS } from "@/lib/analytics";
import { LAUNCH_WINDOW_DAYS } from "@/lib/spotlight";

export const metadata: Metadata = { title: "Community Engagement" };

/**
 * /admin/community-engagement — Spotlight (PRD §4.19): the "New: Need help /
 * Can help" launch card, which runs for 60 days from when an admin starts it,
 * and the list of Spotlight events measured in Umami (types and states only).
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
          What&apos;s New has a Spotlight tab with members, questions and help requests in each member&apos;s field,
          a summary row in the All feed, and at most one onboarding card at the top of the All feed. The Need help /
          Can help buttons are always in the + menu.
        </p>
      </div>

      <Card>
        <CardHeader>
          <CardTitle>Need help / Can help launch card</CardTitle>
          <CardDescription>
            Introduces the new buttons to every member as a card at the top of their All feed, at most twice and a
            week apart, for {LAUNCH_WINDOW_DAYS} days. It waits behind a new member&apos;s welcome cards.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <LaunchTileForm launchedAt={launchedAt?.toISOString() ?? null} endsAt={endsAt?.toISOString() ?? null} />
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>What we measure</CardTitle>
          <CardDescription>
            Spotlight events go to Umami (Events) under these names. They carry only card types, rail kinds, career
            stage and small states, never member or item ids, names or titles.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <dl className="grid gap-x-6 gap-y-2 text-sm sm:grid-cols-[max-content_1fr]">
            {SPOTLIGHT_EVENTS.map(({ event, meaning }) => (
              <div key={event} className="contents">
                <dt>
                  <code className="rounded bg-muted px-1.5 py-0.5 text-xs">spotlight-{event}</code>
                </dt>
                <dd className="text-muted-foreground">{meaning}</dd>
              </div>
            ))}
          </dl>
        </CardContent>
      </Card>
    </main>
  );
}
