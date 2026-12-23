import Link from "next/link";
import { notFound } from "next/navigation";
import { requireAdminPage } from "@/lib/admin-page";
import { getWrapCommunity, getWrapForAdmin } from "@/lib/wrap-server";
import { WRAP_PHASE_LABELS, isWrapEditable, wrapCardText, wrapPhase } from "@/lib/wrap";
import { wrapDayInputs } from "@/lib/validation/wrap";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { WrapForm } from "@/components/admin/wraps/wrap-form";
import { WrapLifecycle } from "@/components/admin/wraps/wrap-lifecycle";
import { WrapStatsPreview } from "@/components/admin/wraps/wrap-stats-preview";
import { WrapCommunityPreview } from "@/components/admin/wraps/wrap-community-preview";

/** One wrap: edit (Draft, Pilot or Withdrawn), lifecycle actions, and a stats preview. */
export default async function AdminWrapPage({ params }: { params: { id: string } }) {
  const admin = await requireAdminPage();
  const wrap = await getWrapForAdmin(params.id);
  if (!wrap) notFound();

  const phase = wrapPhase(wrap, new Date());
  const days = wrapDayInputs(wrap);
  const editable = isWrapEditable(wrap.status);
  const community = await getWrapCommunity(wrap.id);

  return (
    <main className="mx-auto flex min-h-screen w-full max-w-4xl flex-col gap-6 p-8">
      <div>
        <Link href="/admin/wraps" className="text-sm text-muted-foreground hover:underline">
          ← Nasiha Wrap
        </Link>
        <div className="mt-2 flex flex-wrap items-center gap-3">
          <h1 className="text-3xl font-bold tracking-tight">{wrap.title}</h1>
          <Badge variant="neutral">{WRAP_PHASE_LABELS[phase]}</Badge>
        </div>
        <p className="text-muted-foreground">
          Activity {days.activityStart} to {days.activityEnd} · Shown {days.showStart} to {days.showEnd} (UTC) ·{" "}
          {wrap._count.memberStats} member{wrap._count.memberStats === 1 ? "" : "s"} with cached stats
        </p>
      </div>

      <Card>
        <CardHeader>
          <CardTitle>Status</CardTitle>
          <CardDescription>
            Only one wrap can be live at a time; a pilot never blocks another wrap. Withdrawn wraps are hidden from every member.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <WrapLifecycle
            wrapId={wrap.id}
            status={wrap.status}
            phase={phase}
            cardResetAt={wrap.cardResetAt ? wrap.cardResetAt.toISOString() : null}
            pilotMembers={wrap.pilotMembers.map((m) => ({ id: m.user.id, name: m.user.name, avatarUrl: m.user.profile?.avatarUrl ?? null }))}
          />
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Preview</CardTitle>
          <CardDescription>The numbers a member&apos;s wrap will show, computed once and then cached.</CardDescription>
        </CardHeader>
        <CardContent>
          <WrapStatsPreview wrapId={wrap.id} adminId={admin.id} />
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Together, we…</CardTitle>
          <CardDescription>The community totals every member sees after their summary card, computed once and then cached.</CardDescription>
        </CardHeader>
        <CardContent>
          <WrapCommunityPreview community={community} />
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Details</CardTitle>
          {wrap.status === "live" && (
            <CardDescription>
              This wrap is live: changes show to members straight away. Changing the activity period recalculates everyone&apos;s
              numbers.
            </CardDescription>
          )}
        </CardHeader>
        {editable && (
          <CardContent>
            <WrapForm wrapId={wrap.id} previewName={admin.name} initial={{ title: wrap.title, ...days, closingMessage: wrap.closingMessage ?? "", cardGreeting: wrapCardText(wrap).greeting, cardBody: wrapCardText(wrap).body, cardSignoff: wrap.cardSignoff ?? "" }} />
          </CardContent>
        )}
      </Card>
    </main>
  );
}
