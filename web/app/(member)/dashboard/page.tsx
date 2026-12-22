import { Suspense } from "react";
import Link from "next/link";
import { Award, LayoutDashboard, ListChecks, User } from "lucide-react";
import { redirect } from "next/navigation";
import { getSessionUser } from "@/lib/auth";
import { Role } from "@/lib/generated/prisma/enums";
import { getDraftKnowledgeItemCount } from "@/lib/library-server";
import { getDraftEventCount } from "@/lib/events-server";
import { StatsRow } from "@/components/dashboard/stats-row";
import { AccountNoticesWidget } from "@/components/dashboard/account-notices-widget";
import { PendingConfirmationsWidget } from "@/components/dashboard/pending-confirmations-widget";
import { ScheduleWidget } from "@/components/dashboard/schedule-widget";
import { InboxWidget } from "@/components/dashboard/inbox-widget";
import { QuickActionsWidget } from "@/components/dashboard/quick-actions-widget";
import { QuickRecordingsSection } from "@/components/dashboard/quick-recordings-section";
import { TrendingSection } from "@/components/dashboard/trending-section";
import { WrapPromptLoader } from "@/components/wrap/wrap-prompt-loader";
import { Card, CardContent, CardHeader } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { Badge } from "@/components/ui/badge";
import { DIRECTORY_TIER_LABELS, TIER_BADGE_VARIANT } from "@/lib/members";
import { cn } from "@/lib/utils";

/** Staggered fade+slide-in for the main/sidebar widgets on load. */
function StaggeredIn({
  index,
  className,
  children,
}: {
  index: number;
  className?: string;
  children: React.ReactNode;
}) {
  return (
    <div
      className={cn("animate-in fade-in slide-in-from-bottom-2 duration-500", className)}
      style={{ animationDelay: `${index * 75}ms` }}
    >
      {children}
    </div>
  );
}

export default async function DashboardPage() {
  const user = await getSessionUser();
  if (!user) redirect("/sign-in");
  const isPrivileged = user.role === Role.moderator || user.role === Role.admin;

  // Save as Draft initiative — a combined count so unfinished drafts aren't
  // only discoverable by spotting a badge mixed into /library/mine or
  // /my-posts; hidden entirely at 0 rather than showing "0 drafts".
  const [draftLibraryCount, draftEventCount] = await Promise.all([
    getDraftKnowledgeItemCount(user.id),
    getDraftEventCount(user.id),
  ]);
  const draftCount = draftLibraryCount + draftEventCount;

  return (
    <main className="mx-auto flex max-w-[1280px] flex-col gap-8 px-3 py-4 sm:px-8 sm:py-8">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="flex items-center gap-2 text-3xl font-bold tracking-tight">
            <LayoutDashboard className="h-7 w-7" />
            Dashboard
          </h1>
          <div className="flex items-center gap-2">
            <p className="text-muted-foreground">
              Welcome back, {user.name ?? user.email}
            </p>
            {user.tier && (
              <Badge variant={TIER_BADGE_VARIANT[user.tier]}>{DIRECTORY_TIER_LABELS[user.tier]}</Badge>
            )}
          </div>
        </div>
        <div className="flex items-center gap-4">
          <Link
            href="/profile"
            className="flex items-center gap-1.5 text-sm font-medium text-primary hover:underline"
          >
            <User className="h-4 w-4" />
            My Profile
          </Link>
          <Link
            href="/contributions"
            className="flex items-center gap-1.5 text-sm font-medium text-primary hover:underline"
          >
            <Award className="h-4 w-4" />
            My Knowledge Hours
          </Link>
          <Link
            href="/my-posts"
            className="flex items-center gap-1.5 text-sm font-medium text-primary hover:underline"
          >
            <ListChecks className="h-4 w-4" />
            All My Activity
            {draftCount > 0 && (
              <span className="text-muted-foreground">
                · {draftCount} draft{draftCount === 1 ? "" : "s"}
              </span>
            )}
          </Link>
        </div>
      </div>

      {/* Nasiha Wrap card (§4.21): its own Suspense, and no card if it fails to load. */}
      <Suspense fallback={null}>
        <WrapPromptLoader user={user} surface="dashboard" />
      </Suspense>

      <Suspense fallback={null}>
        <PendingConfirmationsWidget userId={user.id} />
      </Suspense>

      <Suspense fallback={null}>
        <AccountNoticesWidget userId={user.id} />
      </Suspense>

      <StatsRow userId={user.id} />

      {/*
        Schedule sits alone in column 1; Quick Actions + Inbox stack together
        in column 2. They used to be three separately row-placed grid items
        (Schedule row-span-2 alongside Quick Actions in row 1 / Inbox in row
        2), but CSS Grid grows *both* auto row tracks to fit a row-spanning
        item taller than its siblings — leaving dead space inside row 1,
        below Quick Actions, before row 2 even starts. Grouping Quick Actions
        + Inbox into one flex column makes them a single grid item, so any
        leftover height (Schedule being taller than the two combined) lands
        below Inbox instead of between the two widgets. The wrapper is
        `contents` on mobile so it doesn't affect the flat order-1/2/3
        stacking (Quick Actions above Schedule above Inbox), and becomes a
        real flex column only at the lg breakpoint, once there's a second
        column for it to occupy.
      */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        <StaggeredIn index={0} className="order-2 lg:order-none lg:col-start-1 lg:row-start-1">
          <Suspense fallback={<WidgetSkeleton />}>
            <ScheduleWidget userId={user.id} />
          </Suspense>
        </StaggeredIn>
        <div className="contents lg:flex lg:flex-col lg:gap-6 lg:col-start-2 lg:row-start-1 lg:self-start">
          <StaggeredIn index={1} className="order-1 lg:order-none">
            <QuickActionsWidget />
          </StaggeredIn>
          <StaggeredIn index={2} className="order-3 lg:order-none">
            <Suspense fallback={<WidgetSkeleton />}>
              <InboxWidget userId={user.id} />
            </Suspense>
          </StaggeredIn>
        </div>
      </div>

      <StaggeredIn index={3}>
        <Suspense fallback={null}>
          <QuickRecordingsSection userId={user.id} />
        </Suspense>
      </StaggeredIn>

      <StaggeredIn index={4}>
        <Suspense fallback={null}>
          <TrendingSection userId={user.id} isPrivileged={isPrivileged} />
        </Suspense>
      </StaggeredIn>
    </main>
  );
}

function WidgetSkeleton() {
  return (
    <Card>
      <CardHeader>
        <Skeleton className="h-6 w-40" />
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        <Skeleton className="h-10 w-full" />
        <Skeleton className="h-10 w-full" />
      </CardContent>
    </Card>
  );
}
