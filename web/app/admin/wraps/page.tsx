import Link from "next/link";
import { requireAdminPage } from "@/lib/admin-page";
import { listWraps } from "@/lib/wrap-server";
import { DEFAULT_CARD_BODY, DEFAULT_CARD_GREETING, WRAP_PHASE_LABELS, wrapPhase } from "@/lib/wrap";
import { wrapDayInputs } from "@/lib/validation/wrap";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { WrapForm } from "@/components/admin/wraps/wrap-form";
import { WRAP_EVENTS } from "@/lib/analytics";

/**
 * Nasiha Wrap (PRD §4.21): every wrap with its state, and a form to create a
 * new one as a Draft. Admin-only, like the other admin pages.
 */
export default async function AdminWrapsPage() {
  const admin = await requireAdminPage();
  const wraps = await listWraps();
  const now = new Date();
  const year = now.getUTCFullYear();

  return (
    <main className="mx-auto flex min-h-screen w-full max-w-3xl flex-col gap-6 p-8">
      <div>
        <Link href="/admin" className="text-sm text-muted-foreground hover:underline">
          ← Admin
        </Link>
        <h1 className="mt-2 text-3xl font-bold tracking-tight">Nasiha Wrap</h1>
        <p className="text-muted-foreground">
          Personal, animated recaps of each member&apos;s activity over a period you choose. Pilot a wrap with a few members, then launch it to
          everyone for its show window.
        </p>
      </div>

      <Card>
        <CardHeader>
          <CardTitle>Wraps</CardTitle>
        </CardHeader>
        <CardContent>
          {wraps.length === 0 ? (
            <p className="text-sm text-muted-foreground">No wraps yet.</p>
          ) : (
            <ul className="divide-y">
              {wraps.map((wrap) => {
                const days = wrapDayInputs(wrap);
                return (
                  <li key={wrap.id} className="flex items-center justify-between gap-4 py-3">
                    <div className="min-w-0">
                      <Link href={`/admin/wraps/${wrap.id}`} className="font-medium hover:underline">
                        {wrap.title}
                      </Link>
                      <p className="text-sm text-muted-foreground">
                        Activity {days.activityStart} to {days.activityEnd} · Shown {days.showStart} to {days.showEnd}
                      </p>
                    </div>
                    <Badge variant="neutral">{WRAP_PHASE_LABELS[wrapPhase(wrap, now)]}</Badge>
                  </li>
                );
              })}
            </ul>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>New wrap</CardTitle>
          <CardDescription>Saved as a Draft: only admins can see it until you start a pilot or launch it.</CardDescription>
        </CardHeader>
        <CardContent>
          <WrapForm
            previewName={admin.name}
            initial={{
              title: `Your ${year} on NASIHA`,
              activityStart: `${year}-01-01`,
              activityEnd: `${year}-12-31`,
              showStart: now.toISOString().slice(0, 10),
              showEnd: `${year + 1}-01-31`,
              closingMessage: "",
              cardGreeting: DEFAULT_CARD_GREETING,
              cardBody: DEFAULT_CARD_BODY,
              cardSignoff: "",
            }}
          />
        </CardContent>
      </Card>
      <Card>
        <CardHeader>
          <CardTitle>Analytics</CardTitle>
          <CardDescription>
            Umami events for the dashboard card and What&apos;s New row. They carry only the surface and whether the wrap is in pilot or
            live, never the member, the wrap or any stats.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <ul className="flex flex-col gap-2 text-sm">
            {WRAP_EVENTS.map(({ event, meaning }) => (
              <li key={event}>
                <code className="font-mono text-xs">wrap-{event}</code>: {meaning}
              </li>
            ))}
          </ul>
        </CardContent>
      </Card>
    </main>
  );
}
