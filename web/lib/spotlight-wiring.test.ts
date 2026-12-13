// Source-level guards for the Spotlight / Need help wiring (PRD §4.13,
// §4.19) that isn't a pure function: where the deck is mounted and what
// triggers it, its controls, fire-and-forget writes, the API routes' auth,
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
  const deck = read("components/spotlight/spotlight-deck.tsx");
  const server = read("lib/spotlight-server.ts");
  const page = read("app/(member)/whats-new/page.tsx");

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

  test("[AC:6a458de9:ac_2] What's New mounts the deck on the plain browse view; it waits for ~8 rows scrolled or 30s on the feed", () => {
    // Mounted in the filter row (for the ✨ button, 1.11); the paced deck only floats in on the plain browse view.
    assert.match(page, /<Suspense fallback=\{null\}>\s*<SpotlightLoader [^>]*autoOpen=\{spotlightAllowed\(q, activeType\)\}/);
    assert.match(deck, /if \(!autoOpen \|\| data\.cards\.length === 0\) return;/);
    const importers = sourceFiles("app")
      .concat(sourceFiles("components"))
      .filter((path) => /from "@\/components\/spotlight\/spotlight-(loader|deck)"/.test(read(path)));
    assert.deepEqual(importers.sort(), ["app/(member)/whats-new/page.tsx", "components/spotlight/spotlight-loader.tsx"]);
    assert.match(read("components/feed/feed-row.tsx"), /<li data-feed-row>/);
    assert.match(deck, /document\.querySelectorAll<HTMLElement>\("\[data-feed-row\]"\)/);
    assert.match(deck, /if \(scrolledPastRows\(feedRowTops\(\)\)\) fire\("scroll"\);/);
    assert.match(deck, /if \(document\.visibilityState !== "visible"\) return;/);
    assert.match(deck, /if \(visibleMs >= TRIGGER_DWELL_MS\) fire\("dwell"\);/);
    assert.match(read("lib/spotlight.ts"), /export const TRIGGER_DWELL_MS = 30_000;/);
  });

  test("[AC:6a458de9:ac_2] the deck is centered over a blurred, dimmed feed and animates in, fading only under reduced motion", () => {
    assert.match(deck, /fixed inset-0 z-50 bg-black\/\d+ /);
    assert.match(deck, /fixed inset-0 z-50 flex items-center justify-center/);
    assert.match(deck, /data-\[state=open\]:zoom-in-90 data-\[state=open\]:slide-in-from-bottom-8/);
    assert.match(deck, /motion-reduce:data-\[state=open\]:zoom-in-100 motion-reduce:data-\[state=open\]:slide-in-from-bottom-0/);
    assert.match(deck, /const reduceMotion = useReducedMotion\(\);/);
    assert.match(deck, /const slide = reduceMotion \? 0 : 60;/);
  });

  test("[AC:6a458de9:ac_3] pacing uses the member's own stored last deck, on their local clock, so it holds across devices", () => {
    assert.match(deck, /if \(!isDeckDue\(data\.lastShownAt, data\.ignoredStreak, new Date\(\)\)\) return;/);
    assert.match(deck, /postDeckEvent\(\{ event: "shown" \}\);/);
    assert.match(deck, /postDeckEvent\(\{ event: "closed", engaged: engagedRef\.current \}\);/);
    assert.match(server, /lastShownAt: user\.spotlightShownAt\?\.toISOString\(\) \?\? null,/);
    const sql = read("prisma/migrations/20261212120000_spotlight_deck/migration.sql");
    assert.match(sql, /ADD COLUMN "spotlightShownAt" TIMESTAMP\(3\)/);
    assert.match(sql, /ADD COLUMN "spotlightIgnoredStreak" INTEGER NOT NULL DEFAULT 0/);
  });

  test("[AC:6a458de9:ac_5] arrows, buttons and swipes move between cards with a progress bar; ×, scrim, Esc and swipe-down close", () => {
    assert.match(deck, /if \(event\.key === "ArrowRight"\) \{\s*event\.preventDefault\(\);\s*go\(1\);/);
    assert.match(deck, /else if \(event\.key === "ArrowLeft"\) \{\s*event\.preventDefault\(\);\s*go\(-1\);/);
    assert.match(deck, /aria-label="Previous card"/);
    assert.match(deck, /aria-label="Next card"/);
    assert.match(deck, /\{cards\.map\(\(c, i\) => \(\s*<span/);
    assert.match(deck, /if \(outcome === "next"\) go\(1\);\s*else if \(outcome === "prev"\) go\(-1\);/);
    assert.match(deck, /close\("swipe"\)/);
    assert.match(deck, /onEscapeKeyDown=\{\(\) => \{\s*methodRef\.current = "esc";/);
    assert.match(deck, /onPointerDownOutside=\{\(\) => \{\s*methodRef\.current = "scrim";/);
    assert.match(deck, /close\("x"\)/);
    // Items and See all are links: tapping one records it and navigates.
    assert.match(deck, /<Link\s+href=\{item\.href\}\s+onClick=\{\(\) => onEngage\(card\)\}/);
    assert.match(deck, /href=\{card\.seeAll\.href\}\s+onClick=\{\(\) => onEngage\(card\)\}/);
    // The deck never moves the What's New panes, and touch drags only.
    assert.match(deck, /data-no-swipe/);
    assert.match(deck, /if \(event\.pointerType === "mouse"\) return;/);
  });

  test("[AC:6a458de9:ac_6] each card is recorded the first time it comes up, so it's never shown again", () => {
    assert.match(deck, /postCardAction\(card\.key, isRepeatingKind\(card\.kind\) \? "shown" : "seen"\);/);
    assert.match(server, /key: `help:\$\{shown\[0\]\.id\}`/);
    assert.match(server, /key: `unanswered:\$\{shown\[0\]\.id\}`/);
    assert.match(server, /key: `new-members:\$\{shown\[0\]\.userId\}`/);
    assert.match(server, /key: `people:\$\{week\}`/);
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

describe("Spotlight on demand (1.11)", () => {
  const page = read("app/(member)/whats-new/page.tsx");
  const deck = read("components/spotlight/spotlight-deck.tsx");
  const loader = read("components/spotlight/spotlight-loader.tsx");

  test("[AC:a4ae71e6:ac_1] the ✨ button sits at the end of the filter row, not in search results, and only when there is a card", () => {
    // Right after the This week pill, inside the pill row, and never while searching.
    assert.match(page, /<ThisWeekPill \/>[\s\S]{0,400}\{!q && \(\s*<Suspense fallback=\{null\}>\s*<SpotlightLoader /);
    const row = page.slice(page.indexOf("<ThisWeekPill />"), page.indexOf("<ThisWeekEventsStrip />"));
    assert.match(row, /<SpotlightLoader /);
    assert.match(row, /<\/div>\s*$/);
    assert.match(loader, /if \(!hasSpotlight\(data\)\) return null;/);
    assert.match(deck, /if \(!hasSpotlight\(data\)\) return null;[\s\S]*<SpotlightButton glowing=\{glowing\} onClick=\{openOnDemand\} \/>/);
    assert.match(deck, /<Sparkles /);
  });

  test("[AC:a4ae71e6:ac_2] the button opens the on-demand deck (seen cards included) in the same dialog and controls", () => {
    assert.match(deck, /function openOnDemand\(\) \{\s*if \(open \|\| data\.manualCards\.length === 0\) return;\s*openDeck\("manual", data\.manualCards\);/);
    assert.match(read("lib/spotlight-server.ts"), /manualCards: selectDeck\(candidates, states, now, \{ includeSeen: true \}\)/);
    // One dialog for both modes: the same cards state feeds the carousel.
    assert.equal(deck.match(/<DialogPrimitive\.Root/g)?.length, 1);
    assert.match(deck, /setCards\(deck\);/);
  });

  test("[AC:a4ae71e6:ac_3] the button pulses while an unseen card remains, stops once viewed, and is still under reduced motion", () => {
    assert.match(deck, /const glowing = hasUnseenCard\(data\.cards, viewedKeys\);/);
    assert.match(deck, /setViewedKeys\(new Set\(viewed\.current\)\);/);
    assert.match(deck, /\{glowing && \(\s*<span[\s\S]*?motion-safe:animate-ping/);
    assert.doesNotMatch(deck, /[\s"'`]animate-ping/, "the pulse must be motion-safe only");
  });

  test("[AC:a4ae71e6:ac_4] an on-demand deck never posts pacing events, and the automatic deck skips cards viewed on demand", () => {
    assert.match(deck, /if \(mode === "auto"\) postDeckEvent\(\{ event: "closed"/);
    const onDemand = deck.slice(deck.indexOf("function openOnDemand()"), deck.indexOf("function openOnDemand()") + 400);
    assert.doesNotMatch(onDemand, /postDeckEvent/);
    assert.equal(deck.match(/postDeckEvent\(\{ event: "shown" \}\)/g)?.length, 1);
    assert.match(deck, /const remaining = autoDeckCards\(data\.cards, viewed\.current\);\s*if \(remaining\.length === 0\) return;/);
    assert.match(deck, /trigger: "manual"/);
  });

  test("[AC:a4ae71e6:ac_5] the card is see-through (well under 1.10's bg-background/90, at most a 2px blur) over the app's usual unblurred dark scrim", () => {
    const alpha = (re: RegExp) => Number(deck.match(re)?.[1]);
    const cardClass = deck.match(/className="relative overflow-hidden rounded-2xl [^"]*"/)?.[0] ?? "";
    assert.ok(alpha(/relative overflow-hidden rounded-2xl [^"]*bg-background\/(\d+)/) <= 60);
    assert.doesNotMatch(cardClass, /backdrop-blur-(sm|md|lg|xl|2xl|3xl)\b|backdrop-saturate/);
    // The scrim matches components/ui/dialog.tsx: dark, never blurred.
    assert.match(read("components/ui/dialog.tsx"), /fixed inset-0 z-50 bg-black\/40/);
    assert.match(deck, /"fixed inset-0 z-50 bg-black\/40 duration-300"/);
    assert.ok(alpha(/rounded-xl border border-foreground\/10 bg-background\/(\d+)/) <= 50);
  });

  test("[AC:a4ae71e6:ac_5] every card type uses the brand blue; no per-type colour schemes", () => {
    assert.doesNotMatch(deck, /\b(amber|orange|sky|cyan|violet|fuchsia|emerald|teal)-\d{3}/);
    assert.match(deck, /from-primary\/20 to-transparent/);
  });
});

describe("Need help forum (1.4)", () => {
  test("[AC:1c958414:ac_4] a Need help thread's row reads '{name} is asking for help' with a Help wanted badge and Help out", () => {
    const row = read("components/feed/feed-row.tsx");
    assert.match(row, /const isHelpRequestRow = isForumThread && !!item\.helpRequest && !item\.isReply;/);
    assert.match(row, /\{isHelpRequestRow && <span[^>]*> is asking for help<\/span>\}/);
    assert.match(row, /item\.helpRequest \? \(\s*<Badge variant="warning"[^>]*>\s*\{HELP_FEED_FILTER_LABEL\}/);
    assert.match(row, /Help out\s*<\/span>/);
    assert.match(read("lib/feed.ts"), /export const HELP_FEED_FILTER_LABEL = "Help wanted";/);
  });

  test("[AC:1c958414:ac_1] the seed creates a Need help forum with slug need-help and no category", () => {
    const seed = read("prisma/seed.ts");
    const entry = seed.slice(seed.indexOf('name: "Need help"') - 200, seed.indexOf('name: "Need help"') + 300);
    assert.match(entry, /slug: NEED_HELP_FORUM_SLUG/);
    assert.doesNotMatch(entry, /categoryId|categoryName/);
    assert.match(read("lib/forums.ts"), /export const NEED_HELP_FORUM_SLUG = "need-help";/);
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

  test("[INV:your-nasiha-never-breaks-feed] [AC:6a458de9:ac_9] error case: the cards load in their own Suspense boundary and a failure means no deck", () => {
    const loader = read("components/spotlight/spotlight-loader.tsx");
    assert.match(loader, /const data = await loadSpotlightOrNone\(\(\) => getSpotlight\(user\)\);/);
    assert.match(loader, /if \(!hasSpotlight\(data\)\) return null;/);
    assert.match(read("app/(member)/whats-new/page.tsx"), /<Suspense fallback=\{null\}>\s*<SpotlightLoader /);
  });

  test("[AC:6a458de9:ac_10] error case: failed writes are swallowed (deck still closes, links still navigate); blocked storage shows no deck", () => {
    const actions = read("components/spotlight/card-actions.ts");
    assert.match(actions, /function post\(url: string, body: unknown\): void \{\s*void \(async \(\) => \{\s*try \{/);
    assert.match(actions, /keepalive: true/);
    assert.match(actions, /\} catch \{/);
    for (const path of sourceFiles("components")) {
      assert.doesNotMatch(read(path), /await (postCardAction|postDeckEvent)\(|(postCardAction|postDeckEvent)\([^)]*\)\.then/, path);
    }
    const deck = read("components/spotlight/spotlight-deck.tsx");
    // close() updates the UI first; the write is fire-and-forget after it.
    assert.match(deck, /setOpen\(false\);\s*(\/\/[^\n]*\n\s*)*if \(mode === "auto"\) postDeckEvent\(\{ event: "closed"/);
    assert.match(deck, /\} catch \{\s*return null;\s*\}/);
    assert.match(deck, /if \(!flag \|\| flag\.shown\) return;/);
  });

  test("[AC:a4ae71e6:ac_6] error case: a failing card query means no ✨ button and a normal What's New", () => {
    const loader = read("components/spotlight/spotlight-loader.tsx");
    assert.match(loader, /const data = await loadSpotlightOrNone\(\(\) => getSpotlight\(user\)\);\s*\/\/[^\n]*\n\s*if \(!hasSpotlight\(data\)\) return null;/);
    assert.match(read("app/(member)/whats-new/page.tsx"), /<Suspense fallback=\{null\}>\s*<SpotlightLoader /);
  });

  test("[AC:a4ae71e6:ac_7] error case: a failed card-view write from an on-demand deck can't block opening or closing it", () => {
    const deck = read("components/spotlight/spotlight-deck.tsx");
    // The view is recorded fire-and-forget after the deck is already open; close() touches no network for manual decks.
    assert.match(deck, /setViewedKeys\(new Set\(viewed\.current\)\);\s*postCardAction\(card\.key, isRepeatingKind\(card\.kind\) \? "shown" : "seen"\);/);
    assert.match(deck, /function openDeck\([^)]*\) \{[^}]*setOpen\(true\);\s*\}/);
    assert.doesNotMatch(deck, /await postCardAction|postCardAction\([^)]*\)\.then/);
  });

  test("[INV:engagement-state-own-row] [AC:6a458de9:ac_11] error case: the pacing route answers 401 without a session and 400 on a bad body, before writing anything", () => {
    const route = read("app/api/me/spotlight/route.ts");
    before(route, "await requireUser()", "safeParse(");
    before(route, "{ status: 400 }", "await recordSpotlightDeckEvent(");
    assert.match(route, /if \(error instanceof AuthError\) return authErrorResponse\(error\)/);
    assert.match(route, /await request\.json\(\)\.catch\(\(\) => null\)/);
    assert.match(route, /recordSpotlightDeckEvent\(user\.id, /);
    assert.doesNotMatch(route, /userId/);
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

  test("[AC:1c958414:ac_8] error case: a switched-off Need help forum leaves Help wanted empty and /post/new uses the default forum", () => {
    assert.match(read("lib/feed-server.ts"), /params\.helpOnly \? \{ forum: \{ slug: NEED_HELP_FORUM_SLUG, active: true \} \}/);
    // /post/new only offers active forums, then falls back through pickDefaultForum.
    assert.match(read("lib/forums-server.ts"), /where: \{ active: true, slug: \{ notIn: \[EVENTS_FORUM_SLUG/);
    const page = read("app/(member)/post/new/page.tsx");
    before(page, "getForumCategories(", "pickDefaultForum(forums, searchParams.forum)");
  });
});
