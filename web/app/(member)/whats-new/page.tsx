import type { Metadata } from "next";
import { Fragment, Suspense } from "react";
import Link from "next/link";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { Rss } from "lucide-react";
import { getSessionUser } from "@/lib/auth";
import { getFeedPage } from "@/lib/feed-server";
import {
  FEED_TYPES,
  FEED_TYPE_LABELS,
  HELP_FEED_FILTER,
  HELP_FEED_FILTER_LABEL,
  feedFilterQuery,
  isFeedFilter,
  type FeedFilter,
} from "@/lib/feed";
import { SpotlightNudgeLoader } from "@/components/spotlight/spotlight-nudge-loader";
import { WrapPromptLoader } from "@/components/wrap/wrap-prompt-loader";
import { summaryRowAllowed, whatsNewInitialPane } from "@/lib/spotlight";
import { FeedList } from "@/components/feed/feed-list";
import { SpotlightSummaryRow } from "@/components/spotlight/spotlight-summary-row";
import { ComposeFab } from "@/components/feed/compose-fab";
import { WhatsNewPanes } from "@/components/feed/whats-new-panes";
import { ThisWeekEventsStrip, ThisWeekPill, WeekStripProvider } from "@/components/feed/this-week-events-strip";
import { getWeekStripEvents } from "@/lib/events-server";
import { getFollowingFeedAuthorIds } from "@/lib/member-follows-server";
import { MyCommunitiesCheckbox } from "@/components/shared/my-communities-checkbox";
import { cn } from "@/lib/utils";
import { getAllCommunities, getMemberCommunityIdsForFiltering, getOrCreateProfile } from "@/lib/profile-server";

export const metadata: Metadata = {
  title: "What's New",
};

// Defined here (not exported from the "use client" MyCommunitiesCheckbox
// module, passed down instead as a prop) — a plain value exported from a
// "use client" file resolves to `{}` rather than the real string when
// imported into a Server Component, since the client-module proxy replaces
// every export, not just components. Same pattern as
// library/page.tsx's LIBRARY_SORT_COOKIE / calendar/page.tsx's
// COMMUNITY_FILTER_COOKIE.
const MY_COMMUNITIES_COOKIE = "whats_new_my_communities";
// Set by the "This week"/"Upcoming" events strip's × to expire at the viewer's next local
// Monday 00:00 — while it exists the strip renders collapsed, as a pill at
// the end of the filter row.
const WEEK_STRIP_DISMISSED_COOKIE = "whats_new_week_strip_dismissed";

/** /whats-new — the post-sign-in landing page: a merged, newest-first feed across Events/Blog/Library/Forums/Announcements. */
export default async function WhatsNewPage({
  searchParams,
}: {
  searchParams: { type?: string; q?: string; myCommunities?: string; view?: string };
}) {
  const user = await getSessionUser();
  if (!user) redirect("/sign-in");

  // A real feed type, or the Help wanted pseudo-type (?type=help, §4.13/§4.19).
  const activeType: FeedFilter | undefined = isFeedFilter(searchParams.type) ? searchParams.type : undefined;
  const q = searchParams.q?.trim() || undefined;
  // "Show only my communities" — explicit "1"/"0" in the URL (from clicking
  // the checkbox, or a link that preserves it) always wins; otherwise fall
  // back to the cookie so the setting survives a brand-new search typed
  // into the header, which knows nothing about this toggle. Unchecked
  // (false) when neither is set.
  const myCommunities =
    searchParams.myCommunities === "1"
      ? true
      : searchParams.myCommunities === "0"
        ? false
        : cookies().get(MY_COMMUNITIES_COOKIE)?.value === "1";
  const [profile, communities, followedIds] = await Promise.all([
    getOrCreateProfile(user.id),
    getAllCommunities(),
    getFollowingFeedAuthorIds(user.id),
  ]);
  // The All | Following | Spotlight panes show for every member, but never
  // during a search (search results are one merged list). Following only
  // exists for members who follow someone (§4.19, 1.13).
  const showPanes = !q;
  const followsSomeone = followedIds.length > 0;
  const communityIds = getMemberCommunityIdsForFiltering(profile, myCommunities);
  // Same rationale as CommunityFilterPills(Nav): once the member already
  // belongs to every community, "Show only my communities" is a no-op, so
  // hide it rather than leave a checkbox that can't change anything.
  const joinedAllCommunities =
    profile.followsAllCommunities || (communities.length > 0 && profile.communities.length >= communities.length);
  // The "This week"/"Upcoming" events strip (or its collapsed pill) belongs to the plain
  // browse view and the Events filter only — not a search or any other
  // single-type filter.
  const showWeekStrip = !q && (!activeType || activeType === "event");
  const weekStripDismissed = cookies().get(WEEK_STRIP_DISMISSED_COOKIE)?.value === "1";
  const [{ items, nextCursor, hasMore, totalCount, countsByType, helpCount }, weekStripEvents] = await Promise.all([
    getFeedPage({
      cursor: null,
      ...feedFilterQuery(activeType),
      viewerId: user.id,
      viewerRole: user.role,
      q,
      communityIds,
    }),
    showWeekStrip ? getWeekStripEvents(user.id, communityIds) : Promise.resolve([]),
  ]);

  const filterLinkClasses = (isActive: boolean) =>
    cn(
      "rounded-full border px-2.5 py-0.5 text-[13px] font-medium transition-colors sm:px-3 sm:py-1 sm:text-sm",
      isActive
        ? "border-primary bg-primary text-primary-foreground"
        : "border-input text-muted-foreground hover:bg-accent/50 hover:text-foreground",
    );

  // Preserves the active search query and myCommunities toggle across a
  // type-pill click (and vice versa) — the pills, the search form, and the
  // communities checkbox all filter the same feed together, not as
  // separate, mutually-clearing views.
  const filterHref = (type?: string) => {
    const params = new URLSearchParams();
    if (type) params.set("type", type);
    if (q) params.set("q", q);
    if (myCommunities) params.set("myCommunities", "1");
    const qs = params.toString();
    return qs ? `/whats-new?${qs}` : "/whats-new";
  };

  const myCommunitiesHref = (() => {
    const params = new URLSearchParams();
    if (activeType) params.set("type", activeType);
    if (q) params.set("q", q);
    params.set("myCommunities", myCommunities ? "0" : "1");
    return `/whats-new?${params.toString()}`;
  })();

  // The Inbox pill only makes sense while a search is active (getFeedPage's
  // inbox branch never returns anything without a query) — hidden outside
  // search mode rather than left clickable into a dead, unexplained "0
  // results" state. In search mode, every pill is further narrowed to only
  // those types with at least one match (via countsByType) — same "don't
  // offer a dead click" rationale, extended to every type, not just Inbox —
  // except the currently-active pill, kept visible even at zero results so
  // there's still an obvious way back to "All". FEED_TYPES itself stays
  // canonical/unfiltered everywhere else (feed-server.ts, the API route) —
  // this only changes what renders here.
  // Help wanted follows the same search rule: shown only when it has matches
  // (or is active). It rides on the Forum pill's slot, so it also needs Forum
  // to be listed — in search mode a help request match is always a Forum match.
  const showHelpPill = !q || activeType === HELP_FEED_FILTER || (helpCount ?? 0) > 0;
  const visiblePillTypes = FEED_TYPES.filter((type) => {
    if (type === "inbox" && !q) return false;
    if (!countsByType) return true;
    if (type === activeType) return true;
    if (type === "forum_thread" && activeType === HELP_FEED_FILTER) return true;
    return (countsByType[type] ?? 0) > 0;
  });

  const headerNode = (
    <>
      <h1 className="flex items-center gap-2 text-2xl font-bold tracking-tight sm:text-3xl">
        {q ? (
          `${totalCount ?? 0} search result${totalCount === 1 ? "" : "s"} for: "${q}"`
        ) : (
          <>
            <Rss className="h-6 w-6 sm:h-7 sm:w-7" aria-hidden="true" />
            What&apos;s New
          </>
        )}
      </h1>
    </>
  );

  // Filters the All pane only (the Following pane ignores communities), so
  // WhatsNewPanes hides it while Following is showing.
  const communitiesControl = !joinedAllCommunities ? (
    <MyCommunitiesCheckbox checked={myCommunities} href={myCommunitiesHref} cookieName={MY_COMMUNITIES_COOKIE} />
  ) : null;

  const allPaneContent = (
    <>
      {/* data-no-swipe: the pill row scrolls sideways on phones, so a touch that starts here never begins a pane swipe. */}
      <div data-no-swipe className="flex flex-wrap gap-2">
        <Link href={filterHref()} className={filterLinkClasses(activeType === undefined)}>
          All
        </Link>
        {visiblePillTypes.map((type) => (
          <Fragment key={type}>
            <Link href={filterHref(type)} className={filterLinkClasses(activeType === type)}>
              {FEED_TYPE_LABELS[type]}
            </Link>
            {/* Help wanted sits between Forum and Peer Review (§4.13). */}
            {type === "forum_thread" && showHelpPill && (
              <Link href={filterHref(HELP_FEED_FILTER)} className={filterLinkClasses(activeType === HELP_FEED_FILTER)}>
                {HELP_FEED_FILTER_LABEL}
              </Link>
            )}
          </Fragment>
        ))}
        <ThisWeekPill />
      </div>

      <ThisWeekEventsStrip />

      {/* The Nasiha Wrap row (§4.21): in the onboarding/launch card's slot, ahead of
          it (that card yields while a wrap is due), on the plain browse view only.
          Its own Suspense boundary; a failure means no row, never a broken feed. */}
      {summaryRowAllowed(q, activeType) && (
        <Suspense fallback={null}>
          <WrapPromptLoader user={user} surface="feed" />
        </Suspense>
      )}

      {/* The due onboarding or launch card (§4.19, 1.14), at the top of the plain
          browse view only. Its own Suspense boundary, so a slow query never delays
          the feed; it never floats over the page. */}
      {summaryRowAllowed(q, activeType) && (
        <Suspense fallback={null}>
          <SpotlightNudgeLoader user={user} interestAreas={profile.interestAreas} />
        </Suspense>
      )}

      {/* Named so it slides with the strip's collapse/expand view transition instead of jumping. */}
      <div className="rounded-[10px] border" style={{ viewTransitionName: "whats-new-feed" }}>
        <FeedList
          key={`${activeType ?? "all"}-${q ?? ""}-${myCommunities}`}
          initialItems={items}
          initialCursor={nextCursor}
          initialHasMore={hasMore}
          totalCount={totalCount}
          activeType={activeType}
          q={q}
          myCommunities={myCommunities}
          currentUserId={user.id}
          // Spotlight summary (1.16): only on the plain browse view; it renders nothing until it has something new.
          insertAfter={summaryRowAllowed(q, activeType) ? <SpotlightSummaryRow /> : undefined}
        />
      </div>
    </>
  );
  // The provider renders no element of its own, so the pane's children stay
  // direct flex items of whatever lays them out.
  const allPane =
    weekStripEvents.length > 0 ? (
      <WeekStripProvider
        events={weekStripEvents}
        cookieName={WEEK_STRIP_DISMISSED_COOKIE}
        initialDismissed={weekStripDismissed}
      >
        {allPaneContent}
      </WeekStripProvider>
    ) : (
      allPaneContent
    );

  return (
    <main className="mx-auto flex max-w-[720px] flex-col gap-4 px-[2px] py-4 sm:gap-6 sm:px-8 sm:py-8">
      {showPanes ? (
        <WhatsNewPanes
          header={headerNode}
          allPaneControls={communitiesControl}
          allPane={allPane}
          currentUserId={user.id}
          showFollowing={followsSomeone}
          initialPane={whatsNewInitialPane(searchParams.view, followsSomeone)}
        />
      ) : (
        <>
          <div className="flex flex-col gap-1.5">
            {headerNode}
            {communitiesControl}
          </div>
          {allPane}
        </>
      )}
      {!q && <ComposeFab help={{ interestAreas: profile.interestAreas, careerStage: profile.careerStage }} />}
    </main>
  );
}
