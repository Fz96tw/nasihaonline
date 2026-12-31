// Source-level guards for the Spotlight / Need help wiring (PRD §4.13,
// §4.19) that isn't a pure function: where the Spotlight shows (tab, summary
// row, the All feed's onboarding card), fire-and-forget writes, the API routes' auth,
// analytics payloads, the seeded forum, and the dropdown layering and tap
// fixes. Same approach as api-route-rules.test.ts: read the source and pin
// the mechanism, so a refactor that drops it fails here. These don't render
// anything; what a member sees on screen was checked in a browser.
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, test } from "node:test";
import { fileURLToPath } from "node:url";

const WEB = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (path: string) => readFileSync(join(WEB, path), "utf8");

function sourceFiles(dir: string): string[] {
  return readdirSync(join(WEB, dir)).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(join(WEB, path)).isDirectory()) return name === "node_modules" || name === "generated" ? [] : sourceFiles(path);
    return /\.tsx?$/.test(name) ? [path] : [];
  });
}

describe("card outcome API", () => {
  test("[INV:engagement-state-own-row] [AC:a10d4d96:ac_7] the outcome route needs a session and only ever writes the signed-in member's own row", () => {
    const route = read("app/api/me/engagement-cards/route.ts");
    assert.match(route, /await requireUser\(\)/);
    assert.match(route, /recordEngagementCardAction\(user\.id, parsed\.data\.cardKey, parsed\.data\.action\)/);
    assert.doesNotMatch(route, /userId/);
  });
});

describe("Spotlight replaces Your Nasiha (1.10)", () => {
  const server = read("lib/spotlight-server.ts");

  test("[AC:6a458de9:ac_1] the Your Nasiha tile, list button and list are gone, and the Spotlight has no bell-duplicate cards", () => {
    assert.ok(!existsSync(join(WEB, "components/your-nasiha")), "components/your-nasiha should be gone");
    for (const path of sourceFiles("app").concat(sourceFiles("components"), sourceFiles("lib"))) {
      if (path.endsWith(".test.ts")) continue;
      assert.doesNotMatch(read(path), /your-nasiha|YourNasiha|engagement-cards-server|lib\/engagement-cards"/, path);
    }
    // Nothing the bell already notifies, and no "event starting soon" card.
    assert.doesNotMatch(server, /meetingRequest|getPendingConfirmationsForCounterpart|ReviewVolunteerStatus\.pending|getDashboardUpcomingEvents/);
    assert.doesNotMatch(read("lib/spotlight.ts"), /"waiting"|next-event|meeting-request|pending-confirmations|review-offers/);
  });

  test("[INV:analytics-no-personal-data] Spotlight analytics send only card-type prefixes, career stage and small states", () => {
    const calls = sourceFiles("components").flatMap((path) =>
      Array.from(read(path).matchAll(/trackSpotlight\(([^;]*)\);/g)).map((m) => ({ path, args: m[1] })),
    );
    assert.ok(calls.length >= 6, `expected the Spotlight calls, found ${calls.length}`);
    for (const { path, args } of calls) {
      assert.doesNotMatch(args.replace(/cardKeyType\(\w+\.key\)/g, ""), /\.key\b|\bid\b|Id\b|\.title|\.name/, `${path}: ${args}`);
    }
  });
});

describe("conversational Spotlight (1.12)", () => {
  // The deck is gone (1.14); its people cards live on as the Spotlight tab's rail cards.
  const rails = read("components/spotlight/spotlight-rails.tsx");
  const chips = read("components/spotlight/spotlight-conversation.tsx");
  const nudge = read("components/spotlight/spotlight-nudge.tsx");
  const route = read("app/api/me/spotlight/introduce/route.ts");
  const actions = read("components/spotlight/card-actions.ts");

  test("[AC:1c41e509:ac_2] actions are reply chips that record the same outcomes as before", () => {
    assert.match(chips, /data-reply-chip/);
    // The All feed's onboarding card: its button is acted (and a showing), Don't remind me opts out,
    // the launch card's Need help? / Can help? are acted.
    assert.match(nudge, /<ReplyChip primary href=\{card\.action\.href\} onClick=\{engage\}>/);
    assert.match(nudge, /<ReplyChip onClick=\{optOut\}>Don&apos;t remind me<\/ReplyChip>/);
    assert.match(nudge, /onClick=\{\(\) => pickHelp\("need"\)\}/);
    assert.match(nudge, /onClick=\{\(\) => pickHelp\("can"\)\}/);
    // Rail cards: tapping an item or See all is acted.
    assert.match(rails, /postCardAction\(card\.key, "acted"\);/);
  });

  test("[AC:1c41e509:ac_4] Send a hello posts once, stays in the deck, and shows it was sent", () => {
    // Now on the Spotlight tab's people rails: one post, the card stays, and says it went out.
    assert.match(rails, /onClick=\{\(\) => onIntroduce\(person\)\}/);
    assert.match(rails, /intro === "sent" \? \(/);
    assert.match(rails, /Sent to their Inbox/);
    assert.match(actions, /fetch\("\/api\/me\/spotlight\/introduce"/);
    const handler = rails.slice(rails.indexOf("async function onIntroduce"), rails.indexOf("async function onIntroduce") + 700);
    assert.match(handler, /if \(state === "sending" \|\| state === "sent"\) return;/);
    assert.match(handler, /const result = await postIntroduction\(target\.id\);/);
  });

  test("[INV:engagement-state-own-row] [INV:server-side-auth] [INV:api-zod-validation] [AC:1c41e509:ac_6] the introduce route sends only as the signed-in member, after auth and Zod validation", () => {
    assert.match(route, /user = await requireUser\(\);/);
    assert.match(route, /const parsed = spotlightIntroduceSchema\.safeParse\(await request\.json\(\)\.catch\(\(\) => null\)\);/);
    // The sender is always the session's user; the body only names the
    // recipient and an optional Zod-enum purpose ("mentoring", Mentors available).
    assert.match(route, /await introduceMember\(user, parsed\.data\.recipientId, parsed\.data\.purpose\);/);
    assert.doesNotMatch(read("lib/validation/engagement-cards.ts").split("spotlightIntroduceSchema")[1], /senderId|userId/);
    assert.match(read("lib/spotlight-intro-server.ts"), /if \(recipientId === sender\.id\) throw notFound\(\);/);
  });

  test("[INV:analytics-no-personal-data] [AC:1c41e509:ac_7] introductions are tracked with only the card type and career stage", () => {
    assert.match(rails, /trackSpotlight\("introduced", \{ cardType: cardKeyType\(card\.key\), careerStage, source: "tab" \}\);/);
    assert.match(read("lib/analytics.ts"), /\| "introduced"\s*\| "followed"/);
  });

  test("[AC:1c41e509:ac_5] members already in touch get See last message (their latest thread) instead of Send a hello", () => {
    assert.match(rails, /\{person\.conversationHref \? \(\s*\/\/[^\n]*\n\s*<ReplyChip primary href=\{person\.conversationHref\} onClick=\{onEngage\}>/);
    assert.match(rails, /\s+See last message\s*<\/ReplyChip>/);
    assert.match(read("lib/spotlight-server.ts"), /conversationHref: `\/inbox\?item=\$\{match\.threadId\}`/);
  });

  test("[AC:1c41e509:ac_8] error case: over 10 introductions an hour get 429, and the card says to try again later", () => {
    assert.match(route, /rateLimit\(`spotlight-introduce:\$\{user\.id\}`, \{ limit: MAX_INTRODUCTIONS_PER_HOUR, windowSeconds: 3600 \}\)/);
    assert.match(route, /\{ status: 429 \}/);
    assert.match(actions, /return response\.status === 429 \? "rate-limited" : "failed";/);
    assert.match(rails, /intro === "rate-limited" \? \(\s*<span role="status"[^>]*>\s*You&apos;ve sent a lot of introductions\. Try again later\./);
  });

  test("[AC:1c41e509:ac_9] error case: a failed send keeps the deck open and offers the button again with a short error", () => {
    assert.match(actions, /\} catch \{\s*return "failed";\s*\}/);
    // "failed" isn't sent, sending or rate-limited, so the hello chip renders again.
    assert.match(rails, /\) : \(\s*<ReplyChip primary disabled=\{intro === "sending"\} onClick=\{\(\) => onIntroduce\(person\)\}>/);
    assert.match(rails, /\{intro === "failed" && \(\s*<p role="alert"[^>]*>\s*Couldn&apos;t send that\. Please try again\./);
    assert.match(route, /if \(error instanceof IntroduceError \|\| error instanceof SendMessageError\)/);
  });
});

describe("Help requests (1.4; Need help forum retired 2026-12-13)", () => {
  test("[AC:1c958414:ac_4] a help request's row reads '{name} is asking for help' with a Help wanted badge and Offer help", () => {
    const row = read("components/feed/feed-row.tsx");
    assert.match(row, /const isHelpRequestRow = isForumThread && !!item\.helpRequest && !item\.isReply;/);
    assert.match(row, /\{isHelpRequestRow && <span[^>]*> is asking for help<\/span>\}/);
    assert.match(row, /item\.helpRequest \? \(\s*<Badge variant="warning"[^>]*>\s*\{HELP_FEED_FILTER_LABEL\}/);
    assert.match(row, /Offer help\s*<\/span>/);
    assert.match(read("lib/feed.ts"), /export const HELP_FEED_FILTER_LABEL = "Help wanted";/);
  });

  test("[AC:a9a9ec42:ac_2] [AC:a9a9ec42:ac_3] the Need help forum is retired: not seeded, its threads move to General still flagged, and the forum is switched off", () => {
    assert.doesNotMatch(read("prisma/seed.ts"), /name: "Need help"/);
    const migration = read("prisma/migrations/20261213140000_retire_need_help_forum/migration.sql");
    assert.match(migration, /SET "forumId" = g\."id", "isHelpRequest" = true/);
    assert.match(migration, /nh\."slug" = 'need-help'\s+AND g\."slug" = 'general'/);
    assert.match(migration, /SET "active" = false\s+WHERE "slug" = 'need-help'\s+AND EXISTS \(SELECT 1 FROM "forums" WHERE "slug" = 'general'\)/);
  });

  test("[AC:a9a9ec42:ac_1] Need help? → Ask the community opens the post form with \"I'm asking for help\" ticked, landing in General", () => {
    assert.match(read("lib/help-choices.ts"), /label: "Ask the community", [^}]*href: "\/post\/new\?help=1"/);
    const page = read("app/(member)/post/new/page.tsx");
    assert.match(page, /initialHelpRequest=\{searchParams\.help === "1" \|\| searchParams\.forum === "need-help"\}/);
    assert.match(read("components/forums/new-thread-form.tsx"), /isHelpRequest: initialHelpRequest/);
  });

  test("[AC:a9a9ec42:ac_4] old /forums/need-help links redirect: the forum page to Help wanted, a thread to its new address", () => {
    assert.match(read("app/(member)/forums/[category]/page.tsx"), /if \(params\.category === RETIRED_NEED_HELP_FORUM_SLUG\) redirect\("\/whats-new\?type=help"\)/);
    assert.match(read("app/(member)/forums/[category]/[threadId]/page.tsx"), /const movedTo = thread \? null : await getRetiredHelpThread\(params\.category, params\.threadId\);\s+if \(movedTo\) redirect\(`\/forums\/\$\{movedTo\.forumSlug\}\/\$\{movedTo\.id\}`\);\s+if \(!thread\) notFound\(\);/);
  });
});

describe("dimming behind dropdowns (1.8)", () => {
  test("[AC:291a882b:ac_1] the notifications menu and event-strip cards each show the shared page dim above the header", () => {
    for (const path of ["components/notifications/notification-bell.tsx", "components/feed/this-week-events-strip.tsx"]) {
      const text = read(path);
      assert.match(text, /import \{ PageDim \} from "@\/components\/ui\/page-dim";/, path);
      assert.match(text, /<PageDim show=\{/, path);
      assert.match(text, /className="z-\[60\]/, `${path}: the dropdown must sit above the z-50 scrim`);
    }
    assert.match(read("components/ui/page-dim.tsx"), /fixed inset-0 z-50 bg-black\/20/);
  });

  test("[AC:291a882b:ac_2] the scrim is tied to each dropdown's open state, so closing it removes the dim", () => {
    assert.match(read("components/notifications/notification-bell.tsx"), /<PageDim show=\{menuOpen\} \/>/);
    assert.match(read("components/notifications/notification-bell.tsx"), /onOpenChange=\{\(open\) => \{\s*setMenuOpen\(open\);/);
    assert.match(read("components/ui/page-dim.tsx"), /if \(!hasMounted \|\| !show\) return null;/);
  });

  test("[AC:291a882b:ac_3] the scrim never takes clicks, and the event strip has one scrim for all chips", () => {
    assert.match(read("components/ui/page-dim.tsx"), /className="pointer-events-none /);
    const strip = read("components/feed/this-week-events-strip.tsx");
    assert.equal(strip.match(/<PageDim /g)?.length, 1);
    assert.match(strip, /<PageDim show=\{openChipId !== null\} \/>/);
  });
});

describe("+ menu never blocks the filter pills (1.9)", () => {
  const fab = read("components/feed/compose-fab.tsx");

  test("[AC:10de02c3:ac_3] [AC:10de02c3:ac_1] the + menu's wrapper and list never take taps; only the button does while closed", () => {
    assert.match(fab, /className="pointer-events-none fixed bottom-5/);
    assert.match(fab, /<ul className="pointer-events-none /);
    assert.match(fab, /open \? "pointer-events-auto [^"]*" : "pointer-events-none /);
    assert.match(fab, /"pointer-events-auto relative flex h-14 w-14/);
  });

  test("[AC:10de02c3:ac_2] [AC:abba4bb3:ac_5] [AC:6a458de9:ac_7] the + menu's Get help and Offer help open the Need help? / Can help? choices", () => {
    assert.match(fab, /\{ label: "Get help", help: "need"/);
    assert.match(fab, /\{ label: "Offer help", help: "can"/);
    assert.match(fab, /onClick=\{\(\) => openHelp\(action\.help\)\}/);
    assert.match(fab, /<HelpChoicesDialog\s+mode=\{helpMode\}/);
    const choices = read("components/help/help-choices.tsx");
    assert.match(choices, /<HelpChoicesList mode=\{mode\}/);
    assert.match(choices, /helpChoices\(mode, interestAreas\)\.map/);
  });

  test("[AC:6a458de9:ac_7] What's New passes the member's interests to the + menu, which is what turns Get help / Offer help on", () => {
    assert.match(read("app/(member)/whats-new/page.tsx"), /<ComposeFab help=\{\{ interestAreas: profile\.interestAreas, careerStage: profile\.careerStage \}\} \/>/);
    assert.match(fab, /const actions = help \? ACTIONS : ACTIONS\.filter\(\(action\) => "href" in action\);/);
  });
});

describe("error cases", () => {
  const before = (src: string, a: string, b: string) => {
    const i = src.indexOf(a);
    const j = src.indexOf(b);
    assert.ok(i >= 0, `missing ${a}`);
    assert.ok(j >= 0, `missing ${b}`);
    assert.ok(i < j, `${a} should come before ${b}`);
  };

  test("[AC:6a458de9:ac_10] error case: failed writes are swallowed (deck still closes, links still navigate); blocked storage shows no deck", () => {
    const actions = read("components/spotlight/card-actions.ts");
    assert.match(actions, /function post\(url: string, body: unknown\): void \{\s*void \(async \(\) => \{\s*try \{/);
    assert.match(actions, /keepalive: true/);
    assert.match(actions, /\} catch \{/);
    for (const path of sourceFiles("components")) {
      assert.doesNotMatch(read(path), /await postCardAction\(|postCardAction\([^)]*\)\.then/, path);
    }
    // The deck is gone (1.14); the onboarding card hides first, then writes fire-and-forget.
    const nudge = read("components/spotlight/spotlight-nudge.tsx");
    assert.match(nudge, /setHidden\(true\);\s*postCardAction\(card\.key, "shown"\);/);
  });

  test("[INV:engagement-state-own-row] [AC:a10d4d96:ac_8] [AC:a10d4d96:ac_9] error case: the outcome route answers 401 without a session and 400 on a bad body, before writing anything", () => {
    const route = read("app/api/me/engagement-cards/route.ts");
    before(route, "await requireUser()", "safeParse(");
    before(route, "if (!parsed.success) return NextResponse.json({ error: parsed.error.flatten() }, { status: 400 })", "await recordEngagementCardAction(");
    assert.match(route, /if \(error instanceof AuthError\) return authErrorResponse\(error\)/);
    assert.match(route, /await request\.json\(\)\.catch\(\(\) => null\)/);
    assert.match(read("lib/auth.ts"), /if \(!user\) throw new AuthError\(401\)/);
  });

  test("[AC:deced157:ac_8] [AC:deced157:ac_9] error case: only an admin can start or stop the launch tile, and a bad body is refused before anything is written", () => {
    const route = read("app/api/admin/community-engagement/route.ts");
    before(route, "await requireRole([Role.admin])", "bodySchema.safeParse(");
    before(route, "{ status: 400 }", "db.$transaction(");
    assert.match(route, /if \(error instanceof AuthError\) return authErrorResponse\(error\)/);
    assert.match(route, /const bodySchema = z\.object\(\{ helpButtonsLaunched: z\.boolean\(\) \}\)/);
    // A signed-in non-admin gets 403 from requireRole.
    assert.match(read("lib/auth.ts"), /if \(!roles\.includes\(user\.role\)\) throw new AuthError\(403\)/);
  });

  test("error case: the page dim is rendered by its dropdown, so navigating away can't leave it stuck", () => {
    const dim = read("components/ui/page-dim.tsx");
    // A React portal is removed with the component that renders it; nothing is appended to the DOM by hand.
    assert.match(dim, /if \(!hasMounted \|\| !show\) return null;\s*return createPortal\(/);
    assert.doesNotMatch(dim, /appendChild|insertBefore|useEffect|classList/);
  });

  test("error case: the closed + menu passes taps through even before its script has loaded", () => {
    const fab = read("components/feed/compose-fab.tsx");
    // Server-rendered markup already has these classes: static strings, and the menu starts closed.
    assert.match(fab, /const \[open, setOpen\] = useState\(false\)/);
    assert.match(fab, /className="pointer-events-none fixed bottom-5/);
    assert.match(fab, /<ul className="pointer-events-none /);
    assert.match(fab, /open \? "pointer-events-auto [^"]*" : "pointer-events-none /);
  });

  test("[AC:1c958414:ac_8] error case: a switched-off forum's help requests stay out of Help wanted, and /post/new uses the default forum", () => {
    // Since help requests became a flag (any forum), a switched-off forum's help requests stay out of Help wanted.
    assert.match(read("lib/feed-server.ts"), /params\.helpOnly \? \{ isHelpRequest: true, forum: \{ active: true \} \}/);
    // /post/new only offers active forums, then falls back through pickDefaultForum.
    assert.match(read("lib/forums-server.ts"), /where: \{ active: true, slug: \{ notIn: \[EVENTS_FORUM_SLUG/);
    const page = read("app/(member)/post/new/page.tsx");
    before(page, "getForumCategories(", "pickDefaultForum(forums, searchParams.forum)");
  });
});

describe("Spotlight tab (1.13)", () => {
  const page = read("app/(member)/whats-new/page.tsx");
  const panes = read("components/feed/whats-new-panes.tsx");
  const rails = read("components/spotlight/spotlight-rails.tsx");
  const route = read("app/api/me/spotlight/route.ts");
  const server = read("lib/spotlight-server.ts");

  test("Weekly Reflection quote threads never show in Spotlight (help or no-replies rails)", () => {
    assert.equal((server.match(/forum: \{ active: true, slug: \{ not: WEEKLY_REFLECTION_FORUM_SLUG \} \}/g) ?? []).length, 2);
  });

  test("[AC:7689bd37:ac_1] the panes show for every member outside search, with Following only for members who follow someone", () => {
    assert.match(page, /const showPanes = !q;/);
    assert.match(page, /showFollowing=\{followsSomeone\}/);
    assert.match(panes, /whatsNewPaneIds\(showFollowing\)/);
    assert.match(panes, /spotlight: <SpotlightPane active=\{active === "spotlight"\}/);
    assert.match(panes, /spotlight: "Spotlight"/);
  });

  test("[AC:7689bd37:ac_3] the pane reads like the What's New feed: one bordered list of full-width rows, a heading and a See all row per kind", () => {
    // The feed's look (feed-list.tsx / whats-new page): a rounded border around rows split by thick grey dividers.
    assert.match(rails, /data-spotlight-rails className="[^"]*divide-y-8 divide-muted[^"]*rounded-\[10px\] border/);
    assert.match(rails, /<ul aria-label=\{card\.eyebrow\} className="flex flex-col divide-y-8 divide-muted/);
    // Rows keep the feed's padding: the avatar and its speech bubble on top, then one line of details and the button.
    assert.match(rails, /const ROW = "group relative flex flex-col gap-3 p-4 /);
    // The whole row is clickable: thread rows open the question, people rows the member's profile.
    assert.match(rails, /<RowLink href=\{item\.href\} onClick=\{onEngage\} \/>/);
    assert.match(rails, /<RowLink href=\{person\.profileHref\} onClick=\{onEngage\} \/>/);
    // Each kind's member speaks in a bubble pointing at their avatar.
    assert.match(rails, /help: "Can you help\?"/);
    assert.match(rails, /unanswered: "Please share your thoughts"/);
    assert.match(rails, /people: "We like the same things!"/);
    assert.match(rails, /"new-members": "Hi, I just joined!"/);
    // No sideways cards any more: nothing in the pane scrolls or snaps sideways.
    assert.doesNotMatch(rails, /overflow-x-|snap-x|RAIL_CARD/);
    assert.match(rails, /data-rail-see-all\s+href=\{footer\.href\}/);
    // Every rail kind but unanswered has a See all link (unanswered shows the rest in place since 1.21); the people rails go to the Directory.
    // The people rails open their Directory tab with no filter (an ?interest= filter dropped expertise-only matches).
    assert.match(server, /seeAll: directorySeeAll\("sharedInterests"\)/);
    assert.match(server, /seeAll: directorySeeAll\("newMembers"\)/);
    assert.match(server, /href: `\/members\?pane=\$\{pane\}`/);
    assert.match(server, /seeAll: \{ label: "See all help requests", href: "\/whats-new\?type=help" \}/);
    assert.doesNotMatch(server, /Browse forums/);
  });

  test("[AC:7689bd37:ac_4] rail cards keep their actions: Offer help, Volunteer to review, Reply, Send a hello / Welcome them or See last message, Follow", () => {
    assert.match(server, /actionLabel: "Volunteer to review"/);
    assert.match(server, /actionLabel: "Offer help"/);
    assert.match(server, /actionLabel: "Reply"/);
    assert.match(rails, /\{item\.actionLabel \?\? "Open"\}/);
    assert.match(rails, /\{helloLabel\(kind\)\}/);
    assert.match(rails, /See last message/);
    assert.match(rails, /<FollowMemberButton /);
    // Question rows (Can you help?, Waiting to hear from you) carry Follow for the person asking, under the avatar.
    assert.match(server, /return \{ id: user\.id, name: displayName\(user\.name\)/);
    assert.match(rails, /<FollowMemberButton memberId=\{authorId\} memberName=\{name\} variant="nudge" \/>/);
    // Send a hello posts in place (no navigation) and records acted on the card.
    assert.match(rails, /const result = await postIntroduction\(target\.id\);/);
    assert.match(rails, /if \(result === "sent"\) \{\s*postCardAction\(card\.key, "acted"\);/);
  });

  test("[AC:7689bd37:ac_5] the pane stacks vertically, so a sideways swipe anywhere on it switches What's New panes", () => {
    assert.doesNotMatch(rails, /overflow-x-/);
    assert.match(read("components/shared/pane-slider.tsx"), /if \(\(event\.target as Element\)\.closest\("\[data-no-swipe\]"\)\) return;/);
  });

  test("[AC:7689bd37:ac_6] ?view= picks the first pane and stays in the address bar; ?rail= or the hash picks its rail once loaded", () => {
    assert.match(page, /initialPane=\{whatsNewInitialPane\(searchParams\.view, followsSomeone\)\}/);
    // The address bar wins over the server's initialPane, so Back (served from Next's cache of the first URL) returns to the pane the member left.
    assert.match(panes, /const searchParams = useSearchParams\(\);/);
    assert.match(panes, /const urlPane = searchParams \? whatsNewInitialPane\(searchParams\.get\("view"\), showFollowing\) : initialPane;/);
    // A link from inside What's New to What's New (e.g. "See all help requests" → ?type=help) switches to the pane it names.
    assert.match(panes, /useEffect\(\(\) => \{\s*setActive\(urlPane\);\s*\}, \[urlPane\]\);/);
    // Pane and rail changes reach useSearchParams: Next ignores replaceState calls that pass its own state.
    assert.equal((panes.match(/window\.history\.replaceState\(null, "", url\)/g) ?? []).length, 2);
    assert.doesNotMatch(panes + rails, /replaceState\(window\.history\.state/);
    assert.match(panes, /url\.searchParams\.set\("view", id\)/);
    // Since 1.19 a named rail is shown on its own (filtered) instead of scrolled to.
    assert.match(rails, /setRequestedRail\(railFromLocation\(window\.location\.search, window\.location\.hash\)\);/);
    assert.match(rails, /<section id=\{anchor\}/);
  });

  test("[INV:server-side-auth] [AC:7689bd37:ac_7] the rails come from the signed-in member's own session through the shared card builders, and record nothing", () => {
    assert.match(route, /user = await requireUser\(\);/);
    assert.match(route, /getSpotlightRails\(user\)/);
    assert.doesNotMatch(route, /recordEngagementCardAction|searchParams|userId|export async function POST/);
    // The same discovery builders as the summary row's counts, with rail limits.
    assert.match(server, /discoveryCards\(user, profile, \{ items: RAIL_MAX_ITEMS, people: RAIL_MAX_ITEMS, unanswered: RAIL_UNANSWERED_MAX_ITEMS \}\)/);
    assert.doesNotMatch(rails, /\/api\/me\/spotlight", \{ method: "POST"/);
  });

  test("[AC:7689bd37:ac_8] error case: with no rails the pane shows an empty state linking to adding interests", () => {
    assert.match(rails, /if \(rails\.length === 0\) \{[\s\S]*data-spotlight-empty[\s\S]*href="\/profile#interest-areas"/);
  });

  test("[AC:7689bd37:ac_9] error case: a failed load shows an error with Try again inside the Spotlight pane only", () => {
    assert.match(rails, /if \(!response\.ok\) throw new Error/);
    assert.match(rails, /\.catch\(\(\) => setStatus\("error"\)\)/);
    assert.match(rails, /data-spotlight-error role="alert"[\s\S]*onClick=\{load\}[\s\S]*Try again/);
    // Loaded by the pane itself on first activation, so the All and Following panes never wait on or break with it.
    assert.match(rails, /if \(active && status === "idle"\) load\(\);/);
    assert.doesNotMatch(page, /getSpotlightRails/);
    assert.match(route, /status: 500/);
  });
});

describe("New in Spotlight (1.15)", () => {
  const page = read("app/(member)/whats-new/page.tsx");
  const panes = read("components/feed/whats-new-panes.tsx");
  const rails = read("components/spotlight/spotlight-rails.tsx");
  const actions = read("components/spotlight/card-actions.ts");
  const newRoute = read("app/api/me/spotlight/new/route.ts");
  const visitRoute = read("app/api/me/spotlight/visit/route.ts");
  const server = read("lib/spotlight-server.ts");
  const validation = read("lib/validation/engagement-cards.ts");

  test("[AC:45603826:ac_1] the Spotlight pill shows the dot from the member's new count", () => {
    assert.match(panes, /fetch\("\/api\/me\/spotlight\/new", \{ cache: "no-store" \}\)/);
    assert.match(panes, /const spotlightHasNew = !spotlightOpened && showSpotlightDot\(summary\?\.counts\);/);
    assert.match(panes, /label: id === "spotlight" \? <SpotlightLabel hasNew=\{spotlightHasNew\} \/> : PANE_LABELS\[id\]/);
    assert.match(panes, /\{hasNew && \([\s\S]*data-spotlight-dot/);
  });

  test("[INV:server-side-auth] [INV:api-zod-validation] [AC:45603826:ac_2] opening the pane clears the dot here at once and, by recording what it showed, on every device", () => {
    assert.match(panes, /useSpotlightSummaryData\(active === "spotlight"\)/);
    assert.match(panes, /if \(spotlightOpen\) opened\.current = true;/);
    assert.match(panes, /const spotlightHasNew = !spotlightOpened && /);
    // A count that lands after the pane opened can't bring the dot back: the dot is gated on the opened ref, not the summary.
    assert.match(panes, /return \{ summary, opened: opened\.current \};/);
    // What's on screen: every rail under All, one under a filter (1.19), each recorded once per page view.
    assert.match(rails, /const shown = visibleRails\(data\?\.rails \?\? \[\], railFilter\)\.filter\(\(card\) => !recorded\.current\.has\(card\.kind\)\);/);
    assert.match(rails, /const onScreen = railItemRefs\(shown\.map\(\(card\) => railOnScreen\(card, expanded\.has\(card\.kind\)\)\)\);\s*if \(onScreen\.length > 0\) postSpotlightVisit\(onScreen\);/);
    assert.match(actions, /post\("\/api\/me\/spotlight\/visit", \{ items \}\)/);
    // Stored server-side against the signed-in member only, after Zod.
    assert.match(visitRoute, /user = await requireUser\(\);/);
    assert.match(visitRoute, /spotlightVisitSchema\.safeParse/);
    assert.match(visitRoute, /recordSpotlightVisit\(user\.id, parsed\.data\.items\)/);
    assert.doesNotMatch(validation.slice(validation.indexOf("spotlightVisitSchema")), /userId/);
  });

  test("[INV:server-side-auth] [AC:45603826:ac_3] the shared helper counts from the member's own rails, so only items they may see", () => {
    assert.match(server, /export async function getSpotlightNewCounts\(user: UserModel\)/);
    assert.match(server, /getSpotlightRails\(user\),\s*db\.spotlightSeenItem\.findMany\(\{ where: \{ userId: user\.id \}/);
    assert.match(newRoute, /user = await requireUser\(\);/);
    assert.match(newRoute, /getSpotlightSummary\(user\)/);
    assert.match(server, /const counts = spotlightNewCounts\(rails, seen\);/);
    assert.doesNotMatch(newRoute, /searchParams|userId/);
  });

  test("[AC:45603826:ac_4] the dot is named for screen readers, not shown by colour alone", () => {
    assert.match(panes, /data-spotlight-dot aria-hidden="true"/);
    assert.match(panes, /<span className="sr-only">, new items<\/span>/);
    // The chevrons still say "Show Spotlight".
    assert.match(panes, /ariaLabel: PANE_LABELS\[id\]/);
  });

  test("[AC:45603826:ac_5] error case: a failed count leaves the pill without a dot and never holds up the feed", () => {
    assert.match(panes, /\(response\.ok \? \(response\.json\(\) as Promise<SpotlightSummary>\) : null\)/);
    assert.match(panes, /\.catch\(\(\) => \{/);
    // Fetched by the client after the feed renders; the page never waits for it.
    assert.doesNotMatch(page, /getSpotlightNewCounts|spotlight\/new/);
    assert.match(newRoute, /status: 500/);
  });
});

describe("Spotlight summary row (1.16)", () => {
  const page = read("app/(member)/whats-new/page.tsx");
  const panes = read("components/feed/whats-new-panes.tsx");
  const list = read("components/feed/feed-list.tsx");
  const row = read("components/spotlight/spotlight-summary-row.tsx");
  const rails = read("components/spotlight/spotlight-rails.tsx");
  const server = read("lib/spotlight-server.ts");
  const analytics = read("lib/analytics.ts");
  const admin = read("app/admin/community-engagement/page.tsx");

  test("[AC:3c6da9e8:ac_12] each slide shows one person the way the pane does: avatar, name, the category's bubble line and the question title", () => {
    assert.match(row, /import \{ BUBBLE_LINE, SpeechBubble, sectionTone \} from "@\/components\/spotlight\/spotlight-rails";/);
    assert.match(row, /slides\.map\(\(item, slideIndex\) =>/);
    assert.match(row, /<Avatar name=\{shown\.name\} src=\{shown\.avatarUrl\}/);
    assert.match(row, /<SpeechBubble kind=\{item\.kind\} white>[\s\S]*\{shown\.line \?\? BUBBLE_LINE\[item\.kind\]\}[\s\S]*\{shown\.title && /);
    assert.match(rails, /export const BUBBLE_LINE/);
    assert.match(rails, /export function SpeechBubble/);
    // Same request as the pill's dot: one fetch, shared through context.
    assert.match(panes, /<SpotlightSummaryContext\.Provider value=\{summaryContext\}>/);
    assert.match(server, /export async function getSpotlightSummary\(user: UserModel\): Promise<SpotlightSummary>/);
    assert.match(server, /\.\.\.summaryContent\(rails, newRefs\),/);
    assert.match(read("app/api/me/spotlight/new/route.ts"), /getSpotlightSummary\(user\)/);
    // Not a feed row.
    assert.doesNotMatch(row, /data-feed-row/);
  });

  test("[AC:c2a563ab:ac_2] [AC:3c6da9e8:ac_1] the feed places the row once, at a fixed index, so loading more never repeats it", () => {
    assert.match(list, /const slotAfter = summaryRowIndex\(items\.length\);/);
    assert.match(list, /\{insertAfter && index === slotAfter - 1 && insertAfter\}/);
    assert.equal((list.match(/insertAfter &&/g) ?? []).length, 1);
    // Shown is tracked once per page view.
    assert.match(row, /if \(!visible \|\| tracked\.current\) return;\s*tracked\.current = true;/);
  });

  test("[AC:3c6da9e8:ac_11] the row stays in the feed after the pane has been opened, without its new dots", () => {
    assert.match(row, /const visible = !!context && showSpotlightSummary\(summary\);/);
    assert.doesNotMatch(row, /visible = [^;]*spotlightOpened/);
    // The summary loads whichever pane opened first, and a late answer is still used.
    assert.match(panes, /useEffect\(\(\) => \{\s*let cancelled = false;\s*fetch\("\/api\/me\/spotlight\/new"/);
    assert.match(panes, /if \(!cancelled\) setSummary\(result\);/);
    assert.match(row, /const showNew = !context\.spotlightOpened;/);
  });

  test("[AC:3c6da9e8:ac_16] no row during a search or a type filter", () => {
    assert.match(page, /insertAfter=\{summaryRowAllowed\(q, activeType\) \? <SpotlightSummaryRow \/> : undefined\}/);
  });

  test("[AC:3c6da9e8:ac_2] the heading names the category on screen", () => {
    // "Spotlight" as a small label, then the category on screen as the heading, in its colour (2026-12-23).
    assert.match(row, /<Sparkles className="h-4 w-4 flex-shrink-0" \/>\s*Spotlight\s*<\/p>/);
    assert.match(row, /<h2 id="spotlight-summary-title" className="mt-1 text-lg font-bold/);
    assert.match(row, /<span className="sr-only">Spotlight: \{personalHeading\(slide\.kind, slide\.eyebrow, firstName\)\}<\/span>/);
    assert.match(row, /data-spotlight-summary-eyebrow[\s\S]*?sectionTone\(item\.kind\)\.label[\s\S]*?\{personalHeading\(item\.kind, item\.eyebrow, firstName\)\}/);
    assert.match(row, /const slide = slides\[current\] \?\? null;/);
  });

  test("[AC:3c6da9e8:ac_3] [AC:3c6da9e8:ac_4] slides crossfade every SUMMARY_SLIDE_MS, looping, and hold while hovered, focused or off screen", () => {
    // The progress line's animation (SUMMARY_SLIDE_MS long) moves the carousel on when it ends, and pauses with it.
    assert.match(row, /animate-spotlight-progress/);
    assert.match(row, /animationDuration: `\$\{SUMMARY_SLIDE_MS\}ms`, animationPlayState: rotating \? "running" : "paused"/);
    assert.match(row, /const next = nextSlideIndex\(current, slideCount\);\s*if \(next === 0\) setPass\(\(at\) => at \+ 1\);\s*setIndex\(next\);/);
    assert.match(row, /key=\{`\$\{pass\}-\$\{current\}`\}/);
    // Each loop shows each category's next pick; a slide fading out keeps its face.
    assert.match(row, /const shown = slidePick\(item, slidePass\(slideIndex, current, pass\) \+ \(offsets\[item\.kind\] \?\? 0\)\);/);
    // Each page view starts each category at a random person (after mount), unless it has something new.
    assert.match(row, /setOffsets\(slideStartOffsets\(summary\?\.slides \?\? \[\]\)\);/);
    assert.doesNotMatch(row, /setInterval/);
    assert.match(row, /const rotating = visible && carouselRotates\(\{ slideCount, reducedMotion, hovered, focused, onScreen \}\);/);
    // Crossfade in one grid cell, never a sideways slide.
    assert.match(row, /transition-opacity duration-500[^"]*\[grid-area:1\/1\]/);
    assert.match(row, /slideIndex === current \? "opacity-100" : "pointer-events-none opacity-0"/);
    assert.doesNotMatch(row, /translate-x|overflow-x-/);
    // Mouse hover only (a tap on a phone mustn't hold it for good), focus within, and on screen.
    assert.match(row, /if \(event\.pointerType === "mouse"\) setHovered\(true\);/);
    assert.match(row, /onPointerLeave=\{\(\) => setHovered\(false\)\}/);
    assert.match(row, /onFocus=\{\(\) => setFocused\(true\)\}/);
    assert.match(row, /if \(!event\.currentTarget\.contains\(event\.relatedTarget as Node \| null\)\) setFocused\(false\);/);
    assert.match(row, /new IntersectionObserver\(\(\[entry\]\) => setOnScreen\(entry\.isIntersecting\)/);
  });

  test("the row takes the colour of the category on screen, with a progress line in that colour", () => {
    assert.match(row, /const tone = sectionTone\(slide\?\.kind \?\? "people"\);/);
    assert.match(row, /"flex flex-col gap-3 border-l-4 p-4 transition-colors duration-500 motion-reduce:transition-none",\s*tone\.band,/);
    assert.match(row, /data-spotlight-summary-progress\s*className=\{cn\("h-full animate-spotlight-progress rounded-full", tone\.fill\)\}/);
    assert.match(row, /\{slideCount > 1 && !reducedMotion && \(/);
    assert.match(read("tailwind.config.ts"), /"spotlight-progress": \{\s*from: \{ width: "0%" \},\s*to: \{ width: "100%" \},/);
    assert.match(read("tailwind.config.ts"), /"spotlight-progress": "spotlight-progress 3s linear forwards",/);
    // White bubbles on the coloured band, tail included.
    assert.match(row, /<SpeechBubble kind=\{item\.kind\} white>/);
    assert.match(rails, /white && "bg-white"/);
    assert.match(rails, /fill: white \? "#ffffff" : tone\.base/);
    // The same colours as the Spotlight pane's section headings.
    assert.match(rails, /className=\{cn\("border-l-4 px-4 py-3", sectionTone\(card\.kind\)\.heading\)\}/);
  });

  test("[AC:3c6da9e8:ac_5] with reduced motion the first slide stays put", () => {
    assert.match(row, /window\.matchMedia\("\(prefers-reduced-motion: reduce\)"\)/);
    assert.match(row, /const current = reducedMotion \|\| slideCount === 0 \? 0 : index % slideCount;/);
    assert.match(row, /motion-reduce:transition-none/);
  });

  test("[AC:3c6da9e8:ac_6] [AC:3c6da9e8:ac_13] the chips mark the slide on screen, and carry the new dot for kinds with something new", () => {
    assert.match(row, /const chips = summaryChips\(summary\);/);
    assert.match(row, /const active = chip\.kind === slide\.kind;/);
    assert.match(row, /aria-current=\{active \? "true" : undefined\}/);
    assert.match(row, /className=\{cn\(countChipClassName, active \? countChipActive : countChipIdle\)\}/);
    assert.match(row, /\{showNew && chip\.hasNew && \([\s\S]*data-spotlight-summary-new[\s\S]*bg-orange-500/);
  });

  test("the slide and each chip open the Spotlight pane where summaryOpenKind says (the top under All, Mentors on its section); no Open Spotlight button", () => {
    assert.match(row, /href=\{spotlightHref\(summaryOpenKind\(slide\.kind\)\)\}[\s\S]*context\.openSpotlight\(summaryOpenKind\(slide\.kind\)\);/);
    assert.match(row, /context\.openSpotlight\(summaryOpenKind\(chip\.kind\)\);/);
    assert.equal((row.match(/context\.openSpotlight\(/g) ?? []).length, 2, "slide and chips");
    assert.doesNotMatch(row, /Open Spotlight</);
    assert.match(panes, /if \(kind\) url\.searchParams\.set\(RAIL_PARAM, RAIL_ANCHORS\[kind\]\);\s*else url\.searchParams\.delete\(RAIL_PARAM\);/);
    assert.match(panes, /switchTo\("spotlight"\);\s*setRailRequest\(\(count\) => count \+ 1\);\s*window\.scrollTo\(\{ top: 0 \}\);/);
    assert.match(panes, /<SpotlightPane active=\{active === "spotlight"\} railRequest=\{railRequest\} newCounts=\{summary\?\.counts\} \/>/);
    // The pane re-reads the URL for a fresh request even if it had already loaded.
    assert.match(rails, /setRequestedRail\(railFromLocation\(window\.location\.search, window\.location\.hash\)\);\s*\}, \[active, railRequest\]\);/);
  });

  test("[INV:engagement-state-own-row] [AC:c2a563ab:ac_5] [AC:3c6da9e8:ac_14] dismissing records the member's own opted_out state, which the summary honours for 3 days or until something new", () => {
    assert.match(panes, /setSummaryDismissed\(true\);[\s\S]*postCardAction\(summary\.key, "opted_out"\)/);
    assert.match(server, /const key = summaryKey\(counts, newRefs\);/);
    assert.match(server, /userId: user\.id,\s*cardKey: \{ startsWith: SUMMARY_KEY_PREFIX \},\s*outcome: EngagementCardOutcome\.opted_out,\s*updatedAt: \{ gte: new Date\(Date\.now\(\) - SUMMARY_DISMISS_DAYS \* DAY_MS\) \},/);
    assert.match(server, /dismissed: summaryDismissed\(key, counts\.total, dismissals\),/);
  });

  test("[AC:3c6da9e8:ac_15] an empty Spotlight gets one static slide asking for interests", () => {
    assert.match(row, /if \(!slide\) \{[\s\S]*data-spotlight-summary-empty[\s\S]*Add your interests to see who you can help and meet\.[\s\S]*href=\{ADD_INTERESTS_HREF\}/);
  });

  test("[INV:analytics-no-personal-data] [AC:c2a563ab:ac_6] shown, opened, chip (by kind) and dismissed are tracked with types only, and listed for admins", () => {
    for (const event of ["summary-shown", "summary-opened", "summary-chip", "summary-dismissed"]) {
      assert.match(analytics, new RegExp(`\\| "${event}"`));
      assert.match(analytics, new RegExp(`event: "${event}"`));
    }
    assert.match(row, /trackSpotlight\("summary-shown", \{ cardType: "spotlight-summary" \}\)/);
    assert.match(row, /trackSpotlight\("summary-opened", \{ cardType: slide\.kind \}\)/);
    assert.match(row, /trackSpotlight\("summary-chip", \{ cardType: chip\.kind \}\)/);
    assert.match(row, /trackSpotlight\("summary-dismissed", \{ cardType: "spotlight-summary" \}\)/);
    // Never a title, name, href or id.
    for (const call of row.match(/trackSpotlight\([^)]*\)/g) ?? []) assert.doesNotMatch(call, /title|name|href|\.id\b|byline/);
    assert.match(admin, /SPOTLIGHT_EVENTS\.map/);
    assert.match(admin, /spotlight-\{event\}/);
  });

  test("[AC:c2a563ab:ac_7] [AC:3c6da9e8:ac_17] error case: a summary that fails to load leaves the row out; the feed never waits on it", () => {
    assert.match(panes, /\(response\.ok \? \(response\.json\(\) as Promise<SpotlightSummary>\) : null\)/);
    assert.match(panes, /\/\/ No dot and no row: the pill and the feed work as before\./);
    assert.doesNotMatch(page, /getSpotlightSummary/);
    assert.match(row, /if \(!visible \|\| !context \|\| !summary\) return null;/);
  });
});

describe("sideways rows inside the What's New panes", () => {
  test("[INV:any-sideways-scrolling-row-inside] every sideways-scrolling row in feed and Spotlight components carries data-no-swipe", () => {
    const files = [...sourceFiles("components/feed"), ...sourceFiles("components/spotlight")];
    let rows = 0;
    for (const path of files) {
      const source = read(path);
      for (const match of Array.from(source.matchAll(/overflow-x-(?:auto|scroll)/g))) {
        rows += 1;
        // The JSX opening tag the class belongs to: from its "<" up to the class.
        const tag = source.slice(source.lastIndexOf("<", match.index), match.index);
        assert.match(tag, /data-no-swipe/, `${path}: a sideways-scrolling row without data-no-swipe`);
      }
    }
    assert.ok(rows >= 3, "found the known rows (photo gallery, articles, this week)");
    // The All feed's summary row wraps its chips instead of scrolling sideways.
    assert.doesNotMatch(read("components/spotlight/spotlight-summary-row.tsx"), /overflow-x-/);
    assert.match(read("components/shared/pane-slider.tsx"), /closest\("\[data-no-swipe\]"\)\) return;/);
  });
});

describe("the Spotlight pop-up retired; onboarding inline (1.14)", () => {
  const page = read("app/(member)/whats-new/page.tsx");
  const nudge = read("components/spotlight/spotlight-nudge.tsx");
  const loader = read("components/spotlight/spotlight-nudge-loader.tsx");
  const server = read("lib/spotlight-server.ts");
  const lib = read("lib/spotlight.ts");
  const code = sourceFiles("app")
    .concat(sourceFiles("components"), sourceFiles("lib"), sourceFiles("hooks"))
    .filter((path) => !path.endsWith(".test.ts"));

  test("[AC:abe24c0c:ac_1] nothing floats over What's New on its own: no deck, no bottom sheet or corner pop-up, no mid-scroll trigger", () => {
    assert.ok(!existsSync(join(WEB, "components/spotlight/spotlight-deck.tsx")));
    assert.ok(!existsSync(join(WEB, "components/spotlight/spotlight-loader.tsx")));
    for (const path of code) {
      assert.doesNotMatch(read(path), /SpotlightDeck|SpotlightLoader|spotlight-deck|spotlight-loader|data-spotlight-frame|DECK_VISIT_STORAGE_KEY|scrolledPastRows/, path);
    }
    // The card is ordinary page content: no dialog, portal or fixed positioning.
    assert.doesNotMatch(nudge, /Dialog(Primitive)?\.(Root|Portal|Content)|createPortal|\bfixed\b/);
  });

  test("[AC:abe24c0c:ac_2] the one due card sits at the top of the All feed, on the plain browse view, from selectNudge", () => {
    const top = page.indexOf("<SpotlightNudgeLoader");
    assert.ok(top > 0 && top < page.indexOf("<FeedList"), "above the feed list");
    assert.match(page, /\{summaryRowAllowed\(q, activeType\) && \(\s*<Suspense fallback=\{null\}>\s*<SpotlightNudgeLoader user=\{user\} interestAreas=\{profile\.interestAreas\} \/>/);
    assert.match(server, /return \{ card: selectNudge\(candidates, states, new Date\(\)\), careerStage: profile\.careerStage \};/);
    // Only the nudge queries run on every feed load, never the discovery cards.
    const getNudge = server.slice(server.indexOf("export async function getSpotlightNudge"), server.indexOf("export async function getSpotlightNudge") + 500);
    assert.doesNotMatch(getNudge, /discoveryCards/);
    // A single card, never a list.
    assert.match(loader, /if \(!card\) return null;\s*return <SpotlightNudge card=\{card\}/);
  });

  test("[INV:engagement-state-own-row] [AC:abe24c0c:ac_3] × counts a showing (later), its button counts one too, and Don't remind me opts out, all on the member's own row", () => {
    assert.match(nudge, /function later\(\) \{\s*setHidden\(true\);\s*postCardAction\(card\.key, "shown"\);/);
    assert.match(nudge, /function engage\(\) \{\s*postCardAction\(card\.key, "shown"\);\s*postCardAction\(card\.key, "acted"\);/);
    assert.match(nudge, /function optOut\(\) \{\s*setHidden\(true\);\s*postCardAction\(card\.key, "opted_out"\);/);
    assert.match(nudge, /aria-label="Later"/);
    // Showings are counted only for onboarding/launch keys, on the signed-in member's row.
    assert.match(server, /if \(action === "shown"\) \{\s*if \(!isRepeatingKey\(cardKey\)\) return;/);
    assert.match(read("app/api/me/engagement-cards/route.ts"), /recordEngagementCardAction\(user\.id, parsed\.data\.cardKey, parsed\.data\.action\)/);
  });

  test("[AC:abe24c0c:ac_4] the launch card's Need help? / Can help? end it and open the + menu's choices; it still needs the launch date", () => {
    assert.match(nudge, /function pickHelp\(mode: HelpMode\) \{\s*setHidden\(true\);\s*postCardAction\(card\.key, "acted"\);/);
    assert.match(nudge, /<HelpChoicesDialog\s+mode=\{helpMode\}/);
    assert.match(server, /if \(helpButtonsLaunchedAt && now - helpButtonsLaunchedAt\.getTime\(\) < LAUNCH_WINDOW_DAYS \* DAY_MS\)/);
    assert.match(server, /if \(action === "acted" && cardKey === LAUNCH_CARD_KEY && !\(await launchRunning\(\)\)\) return;/);
    // The + menu's choices still end it too.
    assert.match(read("components/feed/compose-fab.tsx"), /postCardAction\(LAUNCH_CARD_KEY, "acted"\);/);
  });

  test("[AC:abe24c0c:ac_5] the ✨ button is gone and nothing links to the old deck", () => {
    for (const path of code) {
      assert.doesNotMatch(read(path), /SpotlightButton|data-spotlight-button|openOnDemand|manualCards/, path);
    }
  });

  test("[AC:abe24c0c:ac_6] daily deck pacing and the ignored-deck backoff are gone: no columns, route, schema or helpers", () => {
    const schema = read("prisma/schema.prisma");
    assert.doesNotMatch(schema, /spotlightShownAt|spotlightIgnoredStreak/);
    const sql = read("prisma/migrations/20261214180000_drop_spotlight_deck_pacing/migration.sql");
    assert.match(sql, /DROP COLUMN "spotlightIgnoredStreak"/);
    assert.match(sql, /DROP COLUMN "spotlightShownAt"/);
    assert.doesNotMatch(lib, /isDeckDue|deckGapDays|nextIgnoredStreak|TRIGGER_DWELL_MS|selectDeck/);
    assert.doesNotMatch(server, /recordSpotlightDeckEvent|spotlightShownAt|spotlightIgnoredStreak/);
    assert.doesNotMatch(read("app/api/me/spotlight/route.ts"), /export async function POST/);
    assert.doesNotMatch(read("lib/validation/engagement-cards.ts"), /spotlightDeckEventSchema/);
    assert.doesNotMatch(read("components/spotlight/card-actions.ts"), /postDeckEvent/);
    assert.doesNotMatch(read("lib/analytics.ts"), /"deck-shown"|"deck-closed"/);
  });

  test("[INV:your-nasiha-never-breaks-feed] [INV:spotlight-never-breaks-feed] [AC:abe24c0c:ac_7] error case: the card loads in its own Suspense boundary and a failure means no card, never a broken page", () => {
    assert.match(loader, /const \{ card, careerStage \} = await loadNudgeOrNone\(\(\) => getSpotlightNudge\(user\)\);/);
    assert.match(page, /<Suspense fallback=\{null\}>\s*<SpotlightNudgeLoader /);
  });

  test("[INV:analytics-no-personal-data] the onboarding card is tracked by card type, career stage and source only", () => {
    for (const call of nudge.match(/trackSpotlight\([^)]*\)/g) ?? []) assert.doesNotMatch(call, /title|name|href|\.key\b|\bid\b/);
    assert.match(nudge, /trackSpotlight\("card-later", \{ cardType, careerStage, source: "feed" \}\);/);
  });
});

describe("Spotlight filter pills (1.19)", () => {
  const rails = read("components/spotlight/spotlight-rails.tsx");
  const panes = read("components/feed/whats-new-panes.tsx");

  test("[AC:db89a296:ac_1] [INV:any-sideways-scrolling-row-inside] the pill row sits above the list and wraps; it never scrolls sideways", () => {
    assert.match(rails, /\{pills\.length > 0 && <RailFilters pills=\{pills\} selected=\{railFilter\} onSelect=\{chooseRail\} \/>\}\s*\{\/\*[^*]*\*\/\}\s*<div data-spotlight-rails/);
    assert.match(rails, /<div data-spotlight-filters role="group" aria-label="Filter Spotlight" className="flex flex-wrap gap-2">/);
    assert.match(rails, /aria-pressed=\{isSelected\}/);
    assert.doesNotMatch(rails, /overflow-x-/);
  });

  test("[AC:db89a296:ac_2] a pill shows only its kind and keeps ?rail= in the address bar; leaving the Spotlight pane drops it", () => {
    assert.match(rails, /\{visibleRails\(rails, railFilter\)\.map\(\(card\) => \(/);
    assert.match(rails, /function chooseRail\(kind: SpotlightCardKind \| null\) \{\s*setRequestedRail\(kind\);\s*syncRailParam\(kind\);/);
    assert.match(rails, /if \(kind\) url\.searchParams\.set\(RAIL_PARAM, RAIL_ANCHORS\[kind\]\);\s*else url\.searchParams\.delete\(RAIL_PARAM\);\s*url\.hash = "";\s*(\/\/[^\n]*\s*)?window\.history\.replaceState\(null, "", url\)/);
    // Reload / Back: read back from the URL whenever the pane is shown.
    assert.match(rails, /if \(!active\) return;\s*setRequestedRail\(railFromLocation\(window\.location\.search, window\.location\.hash\)\);/);
    assert.match(panes, /if \(id !== "spotlight"\) \{\s*url\.hash = "";\s*url\.searchParams\.delete\(RAIL_PARAM\);/);
  });

  test("[AC:db89a296:ac_4] pill dots come from the summary's counts from before the pane opened, and go once a pill is chosen", () => {
    assert.match(panes, /<SpotlightPane active=\{active === "spotlight"\} railRequest=\{railRequest\} newCounts=\{summary\?\.counts\} \/>/);
    assert.match(rails, /const pills = railFilterPills\(rails, newCounts, clearedDots\);/);
    assert.match(rails, /if \(kind\) setClearedDots\(\(prev\) => new Set\(prev\)\.add\(kind\)\);/);
    // Named for screen readers too, never by colour alone.
    assert.match(rails, /data-spotlight-filter-dot[\s\S]{0,200}<span className="sr-only">, new items<\/span>/);
  });

  test("[AC:db89a296:ac_6] the pane applies the requested kind only through activeRailFilter, which falls back to All", () => {
    assert.match(rails, /const railFilter = activeRailFilter\(requestedRail, rails\);/);
  });
});

describe("Spotlight questions (1.21)", () => {
  const server = read("lib/spotlight-server.ts");
  const rails = read("components/spotlight/spotlight-rails.tsx");

  test("[AC:cc00e2e2:ac_6] [AC:cc00e2e2:ac_7] waiting threads come from one database query: at most 2 other live posters, none of them the viewer", () => {
    // Distinct live posters other than the author, counted in the database (removed posts don't count).
    assert.match(server, /SELECT COUNT\(DISTINCT p\."authorId"\) FROM "forum_posts" p\s*WHERE p\."threadId" = t\."id" AND p\."removed" = false AND p\."authorId" <> t\."authorId"\s*\) <= \$\{MAX_OTHER_PARTICIPANTS\}/);
    // Not a thread the viewer has a live post in.
    assert.match(server, /NOT EXISTS \(\s*SELECT 1 FROM "forum_posts" mine\s*WHERE mine\."threadId" = t\."id" AND mine\."removed" = false AND mine\."authorId" = \$\{userId\}\s*\)/);
    assert.match(server, /t\."authorId" <> \$\{userId\}/);
    assert.match(server, /ORDER BY t\."createdAt" DESC\s*LIMIT \$\{UNANSWERED_CANDIDATES\}/);
    assert.match(server, /const UNANSWERED_CANDIDATES = 500;/);
    assert.match(server, /const ordered = waitingFirst\(items, Date\.now\(\)\);/);
    // Never the old scan of a batch of recent threads.
    assert.doesNotMatch(server, /take: 150/);
    assert.doesNotMatch(server, /thread\.posts\.some/);
  });

  test("[AC:3757c5db:ac_3] help requests and open review calls look back through 500 candidates each", () => {
    assert.match(server, /const HELP_CANDIDATES = 500;/);
    assert.equal((server.match(/take: HELP_CANDIDATES,/g) ?? []).length, 2);
    assert.doesNotMatch(server, /take: 100,/);
  });

  test("[AC:3757c5db:ac_4] [AC:3757c5db:ac_5] the rail shows what's on screen and ends with Show more, That's all, or See all", () => {
    assert.match(server, /discoveryCards\(user, profile, \{ items: RAIL_MAX_ITEMS, people: RAIL_MAX_ITEMS, unanswered: RAIL_UNANSWERED_MAX_ITEMS \}\)/);
    assert.match(rails, /const card = railOnScreen\(fullCard, expanded\);\s*const footer = railFooter\(fullCard, expanded\);/);
    assert.match(rails, /footer\?\.kind === "more" && \([\s\S]*data-rail-show-more[\s\S]*onClick=\{\(\) => onExpand\(fullCard\)\}/);
    assert.match(rails, /footer\?\.kind === "done" && \([\s\S]*data-rail-done[\s\S]*<Link href=\{footer\.href\}/);
    // In place: Show more is a button, never a link away.
    assert.match(rails, /<button\s+type="button"\s+data-rail-show-more/);
  });

  test("[AC:3757c5db:ac_6] only what's on screen is recorded as seen; Show more records the questions it reveals", () => {
    assert.match(rails, /const onScreen = railItemRefs\(shown\.map\(\(card\) => railOnScreen\(card, expanded\.has\(card\.kind\)\)\)\);/);
    assert.match(rails, /const revealed = railItemRefs\(\[card\]\)\.slice\(RAIL_MAX_ITEMS\);\s*if \(revealed\.length > 0\) postSpotlightVisit\(revealed\);/);
    // Back keeps a rail opened with Show more open.
    assert.match(rails, /lastLoad\.expanded = expanded;/);
    assert.match(read("lib/spotlight.ts"), /railItemRefs\(rails\.map\(\(card\) => railOnScreen\(card\)\)\)/);
  });
});

describe("Spotlight rows: membership badge, no location pin", () => {
  const server = read("lib/spotlight-server.ts");
  const rails = read("components/spotlight/spotlight-rails.tsx");

  test("every person in a Spotlight row shows their membership level as the feed's tier badge", () => {
    // Who asked (help requests, review calls, questions) and the members in the people sections both carry their tier.
    assert.equal((server.match(/select: \{ name: true, tier: true, profile: \{ select: \{ avatarUrl: true \} \} \} \}/g) ?? []).length, 3);
    assert.match(server, /tier: user\.tier \?\? null/);
    assert.match(server, /user: \{ select: \{ name: true, tier: true, welcomeAnnouncementSentAt: true \} \}/);
    assert.match(server, /tier: match\.tier,/);
    assert.match(rails, /<Badge data-spotlight-tier=\{tier\} variant=\{TIER_BADGE_VARIANT\[tier\]\}[^>]*>\s*\{DIRECTORY_TIER_LABELS\[tier\]\}/);
    assert.match(rails, /<TierBadge tier=\{item\.author\?\.tier\} \/>/);
    assert.match(rails, /<TierBadge tier=\{person\.tier\} \/>/);
  });

  test("the location shows without a pin icon", () => {
    assert.doesNotMatch(rails, /MapPin/);
  });
});
