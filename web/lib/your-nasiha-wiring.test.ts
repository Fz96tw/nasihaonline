// Source-level guards for the Your Nasiha / Need help wiring (PRD §4.13,
// §4.19) that isn't a pure function: the migration, the API route's auth,
// where the tile is mounted, swipe isolation, fire-and-forget writes,
// analytics payloads, the seeded forum, and the dropdown layering and tap
// fixes. Same approach as api-route-rules.test.ts: read the source and pin
// the mechanism, so a refactor that drops it fails here. These don't render
// anything; what a member sees on screen was checked in a browser.
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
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

describe("card engine storage and API (1.1)", () => {
  test("[AC:a10d4d96:ac_1] one migration adds EngagementCardState, User.lastWhatsNewVisitAt and SiteSettings.helpButtonsLaunchedAt", () => {
    const migrations = readdirSync(join(WEB, "prisma/migrations")).filter((name) =>
      statSync(join(WEB, "prisma/migrations", name)).isDirectory(),
    );
    const sql = (name: string) => read(`prisma/migrations/${name}/migration.sql`);
    const touching = migrations.filter((name) => /engagement_card_states|lastWhatsNewVisitAt|helpButtonsLaunchedAt/.test(sql(name)));
    assert.deepEqual(touching, ["20261210120000_engagement_card_states"]);
    const text = sql(touching[0]);
    assert.match(text, /CREATE TABLE "engagement_card_states"/);
    assert.match(text, /ALTER TABLE "users" ADD COLUMN "lastWhatsNewVisitAt"/);
    assert.match(text, /ALTER TABLE "site_settings" ADD COLUMN "helpButtonsLaunchedAt"/);
    assert.match(text, /UNIQUE INDEX "engagement_card_states_userId_cardKey_key"/);
  });

  test("[INV:engagement-state-own-row] [AC:a10d4d96:ac_7] the outcome route needs a session and only ever writes the signed-in member's own row", () => {
    const route = read("app/api/me/engagement-cards/route.ts");
    assert.match(route, /await requireUser\(\)/);
    assert.match(route, /recordEngagementCardAction\(user\.id, parsed\.data\.cardKey, parsed\.data\.action\)/);
    assert.doesNotMatch(route, /userId/);
  });
});

describe("pop-up tile (1.2)", () => {
  test("[AC:130282a9:ac_2] the tile is mounted only from What's New, behind the browse-view check", () => {
    const importers = sourceFiles("app")
      .concat(sourceFiles("components"))
      .filter((path) => /from "@\/components\/your-nasiha\/your-nasiha-(cards|loaded|tile)"/.test(read(path)));
    assert.deepEqual(importers.sort(), [
      "app/(member)/whats-new/page.tsx",
      "components/your-nasiha/your-nasiha-cards.tsx",
      "components/your-nasiha/your-nasiha-loaded.tsx",
    ]);
    const page = read("app/(member)/whats-new/page.tsx");
    assert.match(page, /showTile=\{yourNasihaTileAllowed\(q, activeType\)\}/);
    assert.match(read("components/your-nasiha/your-nasiha-loaded.tsx"), /if \(!showTile \|\| !popupCard\) return null;/);
  });

  test("[AC:130282a9:ac_1] the tile floats in about 1s after load, centered over a light scrim", () => {
    const tile = read("components/your-nasiha/your-nasiha-tile.tsx");
    assert.match(tile, /const APPEAR_DELAY_MS = 1000;/);
    assert.match(tile, /window\.setTimeout\(\(\) => \{\s*if \(!claimTileSlot\(\)\) return;\s*setOpen\(true\);/);
    assert.match(tile, /<DialogPrimitive\.Overlay className="fixed inset-0 z-50 bg-black\/20/);
    assert.match(tile, /fixed inset-0 z-50 flex items-center justify-center/);
    assert.match(tile, /max-w-\[400px\]/);
  });

  test("[AC:130282a9:ac_3] ×, scrim and Esc close the tile through the Radix dialog, recorded by method", () => {
    const tile = read("components/your-nasiha/your-nasiha-tile.tsx");
    assert.match(tile, /onEscapeKeyDown=\{\(\) => \{\s*methodRef\.current = "esc";/);
    assert.match(tile, /onPointerDownOutside=\{\(\) => \{\s*methodRef\.current = "scrim";/);
    assert.match(tile, /if \(!next\) close\(methodRef\.current \?\? "x"\);/);
  });

  test("[AC:130282a9:ac_5] focus goes to the primary button on open; reduced motion drops the zoom and slide", () => {
    const tile = read("components/your-nasiha/your-nasiha-tile.tsx");
    assert.match(tile, /onOpenAutoFocus=\{\(event\) => \{\s*event\.preventDefault\(\);\s*primaryRef\.current\?\.focus\(\);/);
    // Radix Dialog returns focus to the trigger/previously focused element on close unless onCloseAutoFocus prevents it.
    assert.doesNotMatch(tile, /onCloseAutoFocus/);
    assert.match(tile, /motion-reduce:data-\[state=open\]:zoom-in-100 motion-reduce:data-\[state=open\]:slide-in-from-bottom-0/);
  });

  test("[AC:130282a9:ac_4] the tile carries data-no-swipe, which the All/Following pane slider ignores", () => {
    assert.match(read("components/your-nasiha/your-nasiha-tile.tsx"), /data-no-swipe/);
    assert.match(read("components/shared/pane-slider.tsx"), /closest\("\[data-no-swipe\]"\)\) return;/);
  });

  test("[AC:130282a9:ac_7] card outcomes are fire-and-forget (keepalive, never awaited), so the primary button navigates at once", () => {
    const actions = read("components/your-nasiha/card-actions.ts");
    assert.match(actions, /export function postCardAction\([^)]*\): void/);
    assert.match(actions, /keepalive: true/);
    for (const path of sourceFiles("components")) {
      assert.doesNotMatch(read(path), /await postCardAction\(/, path);
    }
  });

  test("[INV:analytics-no-personal-data] [AC:130282a9:ac_9] Your Nasiha analytics send only the card-type prefix and career stage, never ids", () => {
    const analytics = read("lib/analytics.ts");
    const fn = analytics.slice(analytics.indexOf("export function trackYourNasiha"));
    const body = fn.slice(0, fn.indexOf("\n}\n"));
    assert.match(body, /data: \{ cardType\?: string; careerStage\?: string \| null; method\?: string; source\?: string \}/);
    const calls = sourceFiles("components").flatMap((path) =>
      Array.from(read(path).matchAll(/trackYourNasiha\(([^;]*)\);/g)).map((m) => ({ path, args: m[1] })),
    );
    assert.ok(calls.length >= 6, `expected the Your Nasiha calls, found ${calls.length}`);
    for (const { path, args } of calls) {
      const cardType = args.match(/cardType(?:: ([^,}]+))?/);
      if (cardType?.[1]) assert.match(cardType[1].trim(), /^cardKeyType\(\w+\.key\)$/, `${path}: ${args}`);
      assert.doesNotMatch(args.replace(/cardKeyType\(\w+\.key\)/g, ""), /\.key\b|\bid\b|Id\b/, `${path}: ${args}`);
    }
    // The tile's shorthand `cardType` is the prefix, not the key.
    assert.match(read("components/your-nasiha/your-nasiha-tile.tsx"), /const cardType = cardKeyType\(card\.key\);/);
  });
});

describe("Your Nasiha list (1.3)", () => {
  test("[AC:abba4bb3:ac_1] the Your Nasiha button shows the eligible-card count, and no count at all when there are none", () => {
    const list = read("components/your-nasiha/your-nasiha-list.tsx");
    assert.match(list, /const count = cards\?\.length \?\? 0;/);
    // The badge and the count in the label only render above zero. The button itself stays: it opens Need help? / Can help?.
    assert.match(list, /\{count > 0 && \(\s*<span[^>]*>\s*\{count\}/);
    assert.match(list, /aria-label=\{count > 0 \? `Your Nasiha, \$\{count\} item/);
  });

  test("[AC:abba4bb3:ac_2] the list shows Need help? / Can help? first, then the cards, then Open dashboard", () => {
    const list = read("components/your-nasiha/your-nasiha-list.tsx");
    const body = list.slice(list.indexOf("const body = helpMode"));
    const buttons = body.indexOf("<HelpButtons careerStage={careerStage} onPick={pickHelp} />");
    const cards = body.indexOf("cards.map((card) =>");
    const dashboard = body.indexOf('href="/dashboard"');
    assert.ok(buttons > 0 && cards > buttons && dashboard > cards, `order: buttons ${buttons}, cards ${cards}, dashboard ${dashboard}`);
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
  test("[AC:291a882b:ac_1] the Your Nasiha list, notifications menu and event-strip cards each show the shared page dim above the header", () => {
    for (const path of [
      "components/your-nasiha/your-nasiha-list.tsx",
      "components/notifications/notification-bell.tsx",
      "components/feed/this-week-events-strip.tsx",
    ]) {
      const text = read(path);
      assert.match(text, /import \{ PageDim \} from "@\/components\/ui\/page-dim";/, path);
      assert.match(text, /<PageDim show=\{/, path);
      assert.match(text, /className="z-\[60\]/, `${path}: the dropdown must sit above the z-50 scrim`);
    }
    assert.match(read("components/ui/page-dim.tsx"), /fixed inset-0 z-50 bg-black\/20/);
  });

  test("[AC:291a882b:ac_2] the scrim is tied to each dropdown's open state, so closing it removes the dim", () => {
    assert.match(read("components/your-nasiha/your-nasiha-list.tsx"), /<PageDim show=\{open\} \/>/);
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

  test("[AC:10de02c3:ac_2] [AC:abba4bb3:ac_5] the + menu's Get help and Offer help open the Need help? / Can help? choices", () => {
    assert.match(fab, /\{ label: "Get help", help: "need"/);
    assert.match(fab, /\{ label: "Offer help", help: "can"/);
    assert.match(fab, /yourNasiha\?\.openHelpDialog\(action\.help, "compose"\)/);
    // The dialog the + menu opens and the list's panel render the same choices.
    assert.match(read("components/your-nasiha/your-nasiha-provider.tsx"), /<HelpChoicesDialog\s+mode=\{dialogMode\}/);
    const choices = read("components/your-nasiha/help-choices.tsx");
    assert.equal(choices.match(/<HelpChoicesList mode=\{mode\}/g)?.length, 2);
    assert.match(choices, /helpChoices\(mode, interestAreas\)\.map/);
  });
});

describe("error cases (Phase 1)", () => {
  const before = (src: string, a: string, b: string) => {
    const i = src.indexOf(a);
    const j = src.indexOf(b);
    assert.ok(i >= 0, `missing ${a}`);
    assert.ok(j >= 0, `missing ${b}`);
    assert.ok(i < j, `${a} should come before ${b}`);
  };

  test("[INV:engagement-state-own-row] [AC:a10d4d96:ac_8] [AC:a10d4d96:ac_9] error case: the outcome route answers 401 without a session and 400 on a bad body, before writing anything", () => {
    const route = read("app/api/me/engagement-cards/route.ts");
    before(route, "await requireUser()", "safeParse(");
    before(route, "if (!parsed.success) return NextResponse.json({ error: parsed.error.flatten() }, { status: 400 })", "await recordEngagementCardAction(");
    assert.match(route, /if \(error instanceof AuthError\) return authErrorResponse\(error\)/);
    assert.match(route, /await request\.json\(\)\.catch\(\(\) => null\)/);
    assert.match(read("lib/auth.ts"), /if \(!user\) throw new AuthError\(401\)/);
  });

  test("[AC:130282a9:ac_10] error case: a failed card-outcome write is swallowed, so the tile still closes and its button still navigates", () => {
    const actions = read("components/your-nasiha/card-actions.ts");
    assert.match(actions, /export function postCardAction\([^)]*\): void \{\s*void \(async \(\) => \{\s*try \{/);
    assert.match(actions, /\} catch \{/);
    for (const path of ["components/your-nasiha/your-nasiha-tile.tsx", "components/your-nasiha/your-nasiha-list.tsx"]) {
      const src = read(path);
      assert.match(src, /postCardAction\(/, path);
      assert.doesNotMatch(src, /await postCardAction|postCardAction\([^)]*\)\.then/, path);
    }
  });

  test("[AC:deced157:ac_10] error case: an onboarding tile opens before its showing is recorded, and a failed write is swallowed (that showing just goes uncounted)", () => {
    const tile = read("components/your-nasiha/your-nasiha-tile.tsx");
    // The tile opens first; the "shown" write is fire-and-forget after it, never awaited.
    before(tile, "setOpen(true);", 'if (isRepeating) postCardAction(card.key, "shown");');
    assert.doesNotMatch(tile, /await postCardAction|postCardAction\([^)]*\)\.then/);
    const actions = read("components/your-nasiha/card-actions.ts");
    assert.match(actions, /export function postCardAction\([^)]*\): void \{\s*void \(async \(\) => \{\s*try \{/);
    assert.match(actions, /\} catch \{/);
  });

  test("[INV:your-nasiha-never-breaks-feed] [AC:abba4bb3:ac_8] error case: if the cards fail to load, the list still offers Need help? / Can help? and Open dashboard", () => {
    assert.match(read("components/your-nasiha/your-nasiha-cards.tsx"), /loadCardsOrNone\(/);
    const list = read("components/your-nasiha/your-nasiha-list.tsx");
    // The help buttons come before the cards-or-empty branch, Open dashboard after it: neither depends on cards.
    before(list, "<HelpButtons careerStage={careerStage}", "{cards && cards.length > 0 ? (");
    before(list, "You're all caught up.", "Open dashboard");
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
