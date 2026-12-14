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

  test("[AC:6a458de9:ac_2] the deck slides up as a full-width bottom sheet over the feed, fading only under reduced motion", () => {
    // The page behind is dimmed like the app's other dialogs (no blur); a tap on it closes the sheet.
    assert.match(read("components/ui/dialog.tsx"), /fixed inset-0 z-50 bg-black\/40/);
    assert.match(deck, /"fixed inset-0 z-50 bg-black\/40 duration-300"/);
    assert.doesNotMatch(deck, /backdrop-blur-(sm|md|lg|xl|2xl|3xl)[^"]*duration-300/);
    // Bottom sheet (2026-12-12): docked to the bottom edge, full width, rounded top, grab handle.
    assert.match(deck, /"pointer-events-none fixed inset-x-0 bottom-0 z-50"/);
    // Never wider than the What's New feed column (2026-12-12): it measures the feed's content box.
    assert.match(read("app/(member)/whats-new/page.tsx"), /<main data-spotlight-frame className="mx-auto flex max-w-\[720px\]/);
    assert.match(deck, /document\.querySelector<HTMLElement>\("\[data-spotlight-frame\]"\)/);
    assert.match(deck, /: frame\s*\? \{ left: frame\.left, width: frame\.width, right: "auto" \}\s*: undefined/);
    assert.match(deck, /window\.addEventListener\("resize", measure\)/);
    assert.match(deck, /data-\[state=open\]:slide-in-from-bottom-full/);
    assert.match(deck, /motion-reduce:data-\[state=open\]:slide-in-from-bottom-0/);
    assert.match(deck, /rounded-t-2xl border border-b-0 shadow-\[0_-8px_28px_-10px_rgba\(0,0,0,0\.35\)\]/);
    // The sheet never follows the finger (2026-12-12): no framer drag; swipes are judged on lift.
    assert.doesNotMatch(deck, /\bdrag(Controls|Elastic|Constraints|DirectionLock|SnapToOrigin)?=|^\s+drag$|useDragControls/m);
    // Touch events, not pointer events: those are cancelled once the body starts scrolling,
    // which swallowed swipes down (fixed 2026-12-12).
    assert.match(deck, /onTouchStart=\{onTouchStart\}\s+onTouchEnd=\{onTouchEnd\}/);
    assert.match(deck, /const outcome = deckSwipeOutcome\(\{\s*dx: touch\.clientX - start\.x,\s*dy: touch\.clientY - start\.y,/);
    // A swipe down only closes when the body is (and stays) scrolled to the top.
    assert.match(deck, /if \(start\.scrollTop > 0 \|\| \(bodyRef\.current\?\.scrollTop \?\? 0\) > 0\) return;/);
    assert.match(deck, /Grab handle/);
    // Compact (2026-12-12): one header row, and the body is capped and scrolls.
    assert.match(deck, /relative max-h-\[60dvh\] overflow-y-auto/);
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
    // Decluttered (2026-12-12): no footer bar of chevrons; the reply chips, swipes and arrow keys move on,
    // and the progress bars under the header show where you are.
    assert.doesNotMatch(deck, /aria-label="Previous"|aria-label="Next"|\{index \+ 1\} of \{cards\.length\}/);
    assert.match(deck, /\{cards\.map\(\(c, i\) => \(\s*<span/);
    assert.match(deck, /if \(outcome === "next"\) go\(1\);\s*else if \(outcome === "prev"\) go\(-1\);/);
    assert.match(deck, /close\("swipe"\)/);
    assert.match(deck, /onEscapeKeyDown=\{\(\) => \{\s*methodRef\.current = "esc";/);
    assert.match(deck, /onPointerDownOutside=\{\(event\) => \{[\s\S]*?methodRef\.current = "scrim";/);
    assert.match(deck, /close\("x"\)/);
    // Items and See all are links (See all now a reply chip, 1.12): tapping one records it and navigates.
    const talk = read("components/spotlight/spotlight-conversation.tsx");
    assert.match(talk, /<Link\s+href=\{item\.href\}\s+onClick=\{onEngage\}/);
    assert.match(talk, /href=\{card\.seeAll\.href\} onClick=\{onEngage\}/);
    assert.match(deck, /onEngage=\{\(\) => onEngage\(card\)\}/);
    // The deck never moves the What's New panes, and touch drags only.
    assert.match(deck, /data-no-swipe/);
    assert.doesNotMatch(deck, /onPointerDown=|onPointerUp=/);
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
    assert.match(deck, /if \(!hasSpotlight\(data\)\) return null;[\s\S]*<SpotlightButton glowing=\{glowing\} open=\{open\} onClick=\{toggleFromButton\} \/>/);
    // The button toggles (2026-12-12): a second click closes whichever deck is open.
    assert.match(deck, /function toggleFromButton\(\) \{\s*if \(open\) close\("button"\);\s*else openOnDemand\(\);/);
    assert.match(deck, /aria-expanded=\{open\}/);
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

  test("[AC:a4ae71e6:ac_5] the sheet is translucent and looks exactly like the live-events sheet (2026-12-12, on request)", () => {
    const drawer = read("components/sessions/live-events-drawer.tsx");
    const look = ["rounded-t-2xl border border-b-0", "shadow-[0_-8px_28px_-10px_rgba(0,0,0,0.35)]", "bg-card/90 supports-[backdrop-filter]:bg-card/60 supports-[backdrop-filter]:backdrop-blur-xl", "h-1 w-10 rounded-full bg-muted-foreground/40"];
    for (const piece of look) {
      assert.ok(drawer.includes(piece), `live-events sheet: ${piece}`);
      assert.ok(deck.includes(piece), `Spotlight sheet: ${piece}`);
    }
  });

  test("[AC:a4ae71e6:ac_5] every card type uses the brand blue; no per-type colour schemes", () => {
    assert.doesNotMatch(deck, /\b(amber|orange|sky|cyan|violet|fuchsia|emerald|teal)-\d{3}/);
    assert.match(read("components/spotlight/spotlight-deck.tsx"), /<Icon className="h-3\.5 w-3\.5 text-primary" aria-hidden="true" \/>/);
  });
});

describe("conversational Spotlight (1.12)", () => {
  const deck = read("components/spotlight/spotlight-deck.tsx");
  const talk = read("components/spotlight/spotlight-conversation.tsx");
  const route = read("app/api/me/spotlight/introduce/route.ts");
  const actions = read("components/spotlight/card-actions.ts");

  test("[AC:1c41e509:ac_1] each card's message, lines and replies show at once: no typing dots and no fade-in", () => {
    // Typing dots, then the fade-in, removed on request (2026-12-12).
    assert.doesNotMatch(talk, /TypingDots|useTyping|TYPING_MS|animate-bounce|STAGGER_MS|staggerChildren|framer-motion|motion\./);
    assert.equal(talk.match(/<DialogPrimitive\.Title/g)?.length, 1);
    // Plain text since 2026-12-12: no bubbles or panels around the message, members or items.
    assert.match(talk, /<DialogPrimitive\.Title id=\{titleId\} className="text-base font-semibold leading-snug">/);
    assert.doesNotMatch(talk, /rounded-tl-sm|bg-background\/50 p-|rounded-xl border border-foreground\/10/);
    assert.match(deck, /<SpotlightConversation/);
  });

  test("[AC:1c41e509:ac_2] actions are reply chips that record the same outcomes as before", () => {
    assert.match(talk, /data-reply-chip/);
    assert.doesNotMatch(talk + deck, /<Button\b[^>]*asChild|HelpButtons/);
    // Action / See all: acted + navigate; Need help? / Can help?: acted; Don't remind me: opted out; Later / Not now: just next.
    assert.match(talk, /href=\{card\.action\.href\} onClick=\{onEngage\}/);
    assert.match(talk, /href=\{card\.seeAll\.href\} onClick=\{onEngage\}/);
    assert.match(talk, /onClick=\{\(\) => onHelpPick\("need"\)\}/);
    assert.match(talk, /onClick=\{\(\) => onHelpPick\("can"\)\}/);
    assert.match(talk, /<ReplyChip onClick=\{onOptOut\}>Don&apos;t remind me<\/ReplyChip>/);
    assert.match(deck, /function onEngage\(target: SpotlightCard\) \{\s*engagedRef\.current = true;\s*postCardAction\(target\.key, "acted"\);/);
    assert.match(deck, /function onOptOut\(target: SpotlightCard\) \{\s*postCardAction\(target\.key, "opted_out"\);/);
    assert.match(deck, /onNext=\{\(\) => go\(1\)\}/);
  });

  test("[AC:1c41e509:ac_3] members are a swipeable carousel, each with avatar, name, location and shared interests and expertise", () => {
    assert.match(talk, /<Avatar name=\{person\.name\} src=\{person\.avatarUrl\} size="lg" className="h-20 w-20 flex-shrink-0 text-2xl" \/>/);
    // Carousel (2026-12-12): horizontal snap scroll, neighbours peek in, dots show where you are.
    assert.match(talk, /data-spotlight-carousel/);
    assert.match(talk, /flex snap-x snap-mandatory gap-3 overflow-x-auto/);
    // Centred (2026-12-12): each member snaps to the middle with equal padding either side.
    assert.match(talk, /className="flex w-full flex-shrink-0 snap-center flex-col gap-2\.5"/);
    assert.match(talk, /people\.length > 1 \? "px-\[10%\]" : "px-4"/);
    assert.doesNotMatch(talk, /snap-start/);
    assert.match(talk, /people\.map\(\(person, position\) => \(\s*<PersonSlide/);
    // Desktop (2026-12-12): ‹ › arrows for mouse/trackpad only, and clickable dots everywhere.
    assert.match(talk, /aria-label="Previous member"/);
    assert.match(talk, /aria-label="Next member"/);
    assert.equal(talk.match(/hidden h-7 w-7 [^"]*\[@media\(hover:hover\)\]:inline-flex/g)?.length, 2);
    assert.match(talk, /onClick=\{\(\) => scrollToMember\(position\)\}\s*aria-label=\{`Show member \$\{position \+ 1\} of \$\{people\.length\}`\}/);
    assert.match(talk, /el\.scrollTo\(\{ left: target \* stepWidth\(\), behavior: reduce \? "auto" : "smooth" \}\);/);
    // Its swipes scroll the carousel, never change card; arrows and chevrons move between cards.
    assert.match(deck, /if \(\(event\.target as Element\)\.closest\("\[data-spotlight-carousel\]"\) \|\| event\.touches\.length !== 1\)/);
    assert.match(talk, /\{person\.location && \(/);
    // Profile links (2026-12-12): the avatar and the name (in the link colour) open /members/{id};
    // "View profile" was dropped when the layout was decluttered.
    assert.equal(talk.match(/<Link\s+href=\{person\.profileHref\}\s+onClick=\{onEngage\}/g)?.length, 2);
    assert.doesNotMatch(talk, /View profile/);
    assert.match(talk, /truncate text-base font-semibold text-primary/);
    assert.match(read("lib/spotlight-server.ts"), /profileHref: `\/members\/\$\{match\.userId\}`,/);
    // Shared interests and expertise are pills in the same row as what they are open to.
    assert.match(talk, /\{sharedInterests\.map\(\(tag\) =>/);
    // Every "open to" choice (2026-12-13), profile wording, the viewer's match filled and first.
    assert.doesNotMatch(talk, /person\.note/);
    // All pills in one wrapping row (2026-12-13): open to, then interests and expertise in common.
    assert.match(talk, /<MemberPills person=\{person\} \/>/);
    const pills = talk.slice(talk.indexOf("function MemberPills("), talk.indexOf("function PersonSlide("));
    assert.equal(pills.match(/<ul /g)?.length, 1);
    assert.match(pills, /\{openTo\.map\(\(item\) =>[\s\S]*\{sharedInterests\.map\(\(tag\) =>[\s\S]*\{sharedExpertise\.map\(\(tag\) =>/);
    assert.match(talk, /item\.match \? "bg-primary text-primary-foreground" : "border border-foreground\/15 text-muted-foreground"/);
    const server = read("lib/spotlight-server.ts");
    assert.match(server, /const ticked = OPEN_TO_OPTIONS\.filter\(\(tag\) => match\.openTo\.includes\(tag\)\);\s*ticked\.sort\(\(a, b\) => Number\(b === preferred\) - Number\(a === preferred\)\);/);
    assert.match(server, /openTo: openToFor\(match, preferredOpenTo\),/);
    // Each member carries only their own action; the card gets one "Not now", and only when
    // another card follows (× closes the last one). Same rule for every card type (2026-12-13).
    assert.doesNotMatch(talk, /Maybe later/);
    assert.match(talk, /\{\(people\.length === 0 \|\| hasNext\) && \(/);
    assert.match(talk, /\{people\.length > 0 \? \(\s*<ReplyChip onClick=\{onNext\}>Not now<\/ReplyChip>/);
    assert.match(talk, /\{hasNext && <ReplyChip onClick=\{onNext\}>\{isRepeatingKind\(card\.kind\) \? "Later" : "Not now"\}<\/ReplyChip>\}/);
    assert.match(talk, /\{hasNext && <ReplyChip onClick=\{onNext\}>Not now<\/ReplyChip>\}/);
    assert.match(deck, /hasNext=\{index < cards\.length - 1\}/);
    // Follow (2026-12-13): the existing private follow button on every member; acted, deck stays open.
    assert.match(talk, /<span onClickCapture=\{onFollow\} className="contents">\s*<FollowMemberButton memberId=\{person\.id\} memberName=\{person\.name\}/);
    const follow = deck.slice(deck.indexOf("function onFollow("), deck.indexOf("function onEngage("));
    assert.match(follow, /postCardAction\(target\.key, "acted"\);/);
    assert.match(follow, /trackSpotlight\("followed", \{ cardType: cardKeyType\(target\.key\), careerStage \}\);/);
    assert.doesNotMatch(follow, /close\(/);
    assert.match(deck, /const next = deckStep\(cards\.length, index, step\);/);
    assert.match(read("lib/spotlight-server.ts"), /people: shown\.map\(\(match\) => person\(match, preferredOpenTo\)\)/);
  });

  test("[AC:1c41e509:ac_4] Send a hello posts once, stays in the deck, and shows it was sent", () => {
    assert.match(talk, /onClick=\{\(\) => onIntroduce\(person\)\}/);
    assert.match(talk, /intro=\{intros\[person\.id\]\}/);
    assert.match(talk, /intro === "sent" \? \(/);
    // Label renamed from "Introduce yourself" on request (2026-12-12): it says a message goes out.
    assert.match(talk, /\s+Send a hello\s*<\/ReplyChip>/);
    assert.doesNotMatch(talk, /Introduce yourself/);
    assert.match(talk, /Sent! They&apos;ll find it in their Inbox/);
    assert.match(actions, /fetch\("\/api\/me\/spotlight\/introduce"/);
    const handler = deck.slice(deck.indexOf("async function onIntroduce"), deck.indexOf("function onEngage"));
    assert.match(handler, /if \(state === "sending" \|\| state === "sent"\) return;/);
    assert.match(handler, /const result = await postIntroduction\(target\.id\);/);
    assert.doesNotMatch(handler, /close\(/, "introducing never closes the deck");
  });

  test("[INV:engagement-state-own-row] [INV:server-side-auth] [INV:api-zod-validation] [AC:1c41e509:ac_6] the introduce route sends only as the signed-in member, after auth and Zod validation", () => {
    assert.match(route, /user = await requireUser\(\);/);
    assert.match(route, /const parsed = spotlightIntroduceSchema\.safeParse\(await request\.json\(\)\.catch\(\(\) => null\)\);/);
    assert.match(route, /await introduceMember\(user, parsed\.data\.recipientId\);/);
    assert.doesNotMatch(read("lib/validation/engagement-cards.ts").split("spotlightIntroduceSchema")[1], /senderId|userId/);
    assert.match(read("lib/spotlight-intro-server.ts"), /if \(recipientId === sender\.id\) throw notFound\(\);/);
  });

  test("[INV:analytics-no-personal-data] [AC:1c41e509:ac_7] introductions are tracked with only the card type and career stage", () => {
    assert.match(deck, /trackSpotlight\("introduced", \{ cardType: cardKeyType\(card\.key\), careerStage \}\);/);
    assert.match(read("lib/analytics.ts"), /\| "introduced"\s*\| "followed"/);
  });

  test("[AC:1c41e509:ac_5] members already in touch get See last message (their latest thread) instead of Send a hello", () => {
    assert.match(talk, /\{person\.conversationHref \? \(\s*\/\/[^\n]*\n\s*<ReplyChip primary href=\{person\.conversationHref\} onClick=\{onEngage\}>/);
    assert.match(talk, /\s+See last message\s*<\/ReplyChip>/);
    assert.doesNotMatch(talk, /Open conversation/);
    assert.match(read("lib/spotlight-server.ts"), /conversationHref: `\/inbox\?item=\$\{match\.threadId\}`/);
  });

  test("[AC:1c41e509:ac_10] the automatic deck waits while an event is live (rechecked on every scroll and tick); the ✨ button doesn't", () => {
    assert.match(deck, /const reminders = useReminderSessions\(armed \? "\/api\/session-reminders" : null\);/);
    assert.match(deck, /reminders\.isError \? false : reminders\.data === undefined \|\| eventIsLive\(reminders\.data, Date\.now\(\)\)/);
    assert.match(deck, /useDeckTrigger\(armed && !open, holdForEvent,/);
    assert.match(deck, /if \(fired\.current \|\| isHeld\.current\(\)\) return;/);
    const onDemand = deck.slice(deck.indexOf("function openOnDemand()"), deck.indexOf("function openOnDemand()") + 400);
    assert.doesNotMatch(onDemand, /holdForEvent|eventIsLive/);
  });

  test("[AC:1c41e509:ac_11] on desktop the Spotlight is a non-modal corner popup above the event reminder; phones keep the bottom sheet", () => {
    assert.match(deck, /const isPhone = useIsPhone\(\);\s*const corner = !isPhone;/);
    assert.match(deck, /modal=\{!corner\}/);
    assert.match(deck, /\{!corner && \(\s*<DialogPrimitive\.Overlay/);
    assert.match(deck, /"pointer-events-none fixed right-4 z-50 w-\[28rem\] max-w-\[calc\(100vw-2rem\)\]"/);
    // The page stays usable: outside clicks and focus never close it, and an automatic popup doesn't take focus.
    assert.match(deck, /if \(corner\) return event\.preventDefault\(\);/);
    assert.match(deck, /onFocusOutside=\{\(event\) => \{\s*if \(corner\) event\.preventDefault\(\);/);
    assert.match(deck, /if \(corner && mode === "auto"\) event\.preventDefault\(\);/);
    // Stacks above the event reminder card when it's showing.
    assert.match(deck, /setCornerBottom\(reminder \? 16 \+ reminder\.offsetHeight \+ 12 : 16\);/);
    assert.match(read("components/sessions/session-reminder.tsx"), /data-session-reminder/);
    assert.match(deck, /"rounded-xl border shadow-lg supports-\[backdrop-filter\]:backdrop-brightness-\[0\.6\]"/);
  });

  test("[AC:1c41e509:ac_8] error case: over 10 introductions an hour get 429, and the card says to try again later", () => {
    assert.match(route, /rateLimit\(`spotlight-introduce:\$\{user\.id\}`, \{ limit: MAX_INTRODUCTIONS_PER_HOUR, windowSeconds: 3600 \}\)/);
    assert.match(route, /\{ status: 429 \}/);
    assert.match(actions, /return response\.status === 429 \? "rate-limited" : "failed";/);
    assert.match(talk, /intro === "rate-limited" \? \(\s*<span role="status"[^>]*>\s*You&apos;ve sent a lot of introductions\. Try again later\./);
  });

  test("[AC:1c41e509:ac_9] error case: a failed send keeps the deck open and offers the button again with a short error", () => {
    assert.match(actions, /\} catch \{\s*return "failed";\s*\}/);
    // "failed" isn't sent, sending or rate-limited, so the Introduce chip renders again.
    assert.match(talk, /\) : \(\s*<ReplyChip primary disabled=\{intro === "sending"\} onClick=\{\(\) => onIntroduce\(person\)\}>/);
    assert.match(talk, /\{intro === "failed" && \(\s*<p role="alert"[^>]*>\s*Couldn&apos;t send that\. Please try again\./);
    assert.match(route, /if \(error instanceof IntroduceError \|\| error instanceof SendMessageError\)/);
  });
});

describe("Help requests (1.4; Need help forum retired 2026-12-13)", () => {
  test("[AC:1c958414:ac_4] a help request's row reads '{name} is asking for help' with a Help wanted badge and Help out", () => {
    const row = read("components/feed/feed-row.tsx");
    assert.match(row, /const isHelpRequestRow = isForumThread && !!item\.helpRequest && !item\.isReply;/);
    assert.match(row, /\{isHelpRequestRow && <span[^>]*> is asking for help<\/span>\}/);
    assert.match(row, /item\.helpRequest \? \(\s*<Badge variant="warning"[^>]*>\s*\{HELP_FEED_FILTER_LABEL\}/);
    assert.match(row, /Help out\s*<\/span>/);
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

  test("[AC:7689bd37:ac_1] the panes show for every member outside search, with Following only for members who follow someone", () => {
    assert.match(page, /const showPanes = !q;/);
    assert.match(page, /showFollowing=\{followsSomeone\}/);
    assert.match(panes, /whatsNewPaneIds\(showFollowing\)/);
    assert.match(panes, /spotlight: <SpotlightPane active=\{active === "spotlight"\}/);
    assert.match(panes, /spotlight: "Spotlight"/);
  });

  test("[AC:7689bd37:ac_3] each rail is a snapping sideways row of ~85%-wide cards, with hover-screen arrows and a See all card", () => {
    assert.match(rails, /overflow-x-auto/);
    assert.match(rails, /snap-x snap-mandatory/);
    assert.match(rails, /const RAIL_CARD = "w-\[85%\] max-w-\[20rem\] flex-shrink-0 snap-start";/);
    // Arrows only on hover-capable (mouse/trackpad) screens; touch screens swipe (see the touch-hover note in MEMORY).
    assert.match(rails, /hidden h-8 w-8[^"]*\[@media\(hover:hover\)\]:inline-flex/);
    assert.match(rails, /aria-label=\{`Previous in \$\{card\.eyebrow\}`\}/);
    assert.match(rails, /aria-label=\{`Next in \$\{card\.eyebrow\}`\}/);
    assert.match(rails, /data-rail-see-all\s+href=\{card\.seeAll\.href\}/);
    // Every rail kind has a See all link: help and unanswered already did, the people rails go to the Directory.
    assert.equal((server.match(/seeAll: directorySeeAll\(profile\)/g) ?? []).length, 2);
    assert.match(server, /seeAll: \{ label: "See all help requests", href: "\/whats-new\?type=help" \}/);
    assert.match(server, /seeAll: \{ label: "Browse forums", href: "\/forums" \}/);
  });

  test("[AC:7689bd37:ac_4] rail cards keep their actions: Offer help, Volunteer to review, Reply, Send a hello / Welcome them or See last message, Follow", () => {
    assert.match(server, /actionLabel: "Volunteer to review"/);
    assert.match(server, /actionLabel: "Offer help"/);
    assert.match(server, /actionLabel: "Reply"/);
    assert.match(rails, /\{item\.actionLabel \?\? "Open"\}/);
    assert.match(rails, /\{helloLabel\(kind\)\}/);
    assert.match(rails, /See last message/);
    assert.match(rails, /<FollowMemberButton /);
    // Send a hello posts in place (no navigation) and records the same outcome as the deck.
    assert.match(rails, /const result = await postIntroduction\(target\.id\);/);
    assert.match(rails, /if \(result === "sent"\) \{\s*postCardAction\(card\.key, "acted"\);/);
  });

  test("[AC:7689bd37:ac_5] a swipe that starts on a rail scrolls the rail, never the What's New panes", () => {
    assert.match(rails, /data-no-swipe\s+data-rail-track/);
    assert.match(read("components/shared/pane-slider.tsx"), /if \(\(event\.target as Element\)\.closest\("\[data-no-swipe\]"\)\) return;/);
  });

  test("[AC:7689bd37:ac_6] ?view= picks the first pane and stays in the address bar; the hash scrolls to its rail once loaded", () => {
    assert.match(page, /initialPane=\{whatsNewInitialPane\(searchParams\.view, followsSomeone\)\}/);
    assert.match(panes, /useState<string>\(initialPane\)/);
    assert.match(panes, /url\.searchParams\.set\("view", id\)/);
    assert.match(rails, /const kind = railFromHash\(window\.location\.hash\);/);
    assert.match(rails, /document\.getElementById\(RAIL_ANCHORS\[kind\]\)\?\.scrollIntoView/);
    assert.match(rails, /<section id=\{anchor\}/);
  });

  test("[INV:server-side-auth] [INV:spotlight-manual-never-paced] [AC:7689bd37:ac_7] the rails come from the signed-in member's own session through the deck's builders, and never pace the deck", () => {
    const get = route.slice(route.indexOf("export async function GET"), route.indexOf("export async function POST"));
    assert.match(get, /user = await requireUser\(\);/);
    assert.match(get, /getSpotlightRails\(user\)/);
    assert.doesNotMatch(get, /recordSpotlightDeckEvent|recordEngagementCardAction|searchParams|userId/);
    // Same builders as the deck, only bigger limits.
    assert.match(server, /discoveryCards\(user, profile, \{ items: RAIL_MAX_ITEMS, people: RAIL_MAX_ITEMS \}\)/);
    assert.match(server, /discoveryCards\(user, profile, \{ items: CARD_MAX_ITEMS, people: CARD_MAX_PEOPLE \}\)/);
    assert.doesNotMatch(rails, /postDeckEvent|\/api\/me\/spotlight", \{ method: "POST"/);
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
    // A count that lands after the pane opened can't bring the dot back.
    assert.match(panes, /if \(!cancelled && !opened\.current\) setSummary\(result\);/);
    assert.match(rails, /const onScreen = railItemRefs\(data\?\.rails \?\? \[\]\);\s*if \(onScreen\.length > 0\) postSpotlightVisit\(onScreen\);/);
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

  test("[AC:c2a563ab:ac_1] the row shows the title, stacked faces, the top new item and a chip per kind, from the shared summary", () => {
    assert.match(row, /Spotlight for you/);
    assert.match(row, /-space-x-2[\s\S]*summary\.avatars\.map/);
    assert.match(row, /data-spotlight-summary-top[\s\S]*\{summary\.top\.title\}[\s\S]*\{summary\.top\.byline\}/);
    assert.match(row, /const chips = summaryChips\(summary\.counts\);/);
    assert.match(row, /data-spotlight-summary-chip=\{chip\.kind\}/);
    // Same request as the pill's dot: one fetch, shared through context.
    assert.match(panes, /<SpotlightSummaryContext\.Provider value=\{summaryContext\}>/);
    assert.match(server, /export async function getSpotlightSummary\(user: UserModel\): Promise<SpotlightSummary>/);
    assert.match(read("app/api/me/spotlight/new/route.ts"), /getSpotlightSummary\(user\)/);
    // Not a feed row: the old deck's scroll trigger never counts it.
    assert.doesNotMatch(row, /data-feed-row/);
  });

  test("[AC:c2a563ab:ac_2] the feed places the row once, at a fixed index, so loading more never repeats it", () => {
    assert.match(list, /const slotAfter = summaryRowIndex\(items\.length\);/);
    assert.match(list, /\{insertAfter && index === slotAfter - 1 && insertAfter\}/);
    assert.equal((list.match(/insertAfter &&/g) ?? []).length, 1);
    // Shown is tracked once per page view.
    assert.match(row, /if \(!visible \|\| tracked\.current\) return;\s*tracked\.current = true;/);
  });

  test("[AC:c2a563ab:ac_3] no row during a search or a type filter, nor without something new, nor once the pane was opened", () => {
    assert.match(page, /insertAfter=\{summaryRowAllowed\(q, activeType\) \? <SpotlightSummaryRow \/> : undefined\}/);
    assert.match(row, /const visible = !!context && !context\.spotlightOpened && showSpotlightSummary\(summary\);/);
    assert.match(row, /if \(!visible \|\| !context \|\| !summary\) return null;/);
  });

  test("[AC:c2a563ab:ac_4] a chip opens the pane at its rail, Open Spotlight at the top", () => {
    assert.match(row, /context\.openSpotlight\(chip\.kind\);/);
    assert.match(row, /context\.openSpotlight\(\);/);
    assert.match(panes, /url\.hash = kind \? RAIL_ANCHORS\[kind\] : "";/);
    assert.match(panes, /switchTo\("spotlight"\);\s*setRailRequest\(\(count\) => count \+ 1\);\s*window\.scrollTo\(\{ top: 0 \}\);/);
    assert.match(panes, /<SpotlightPane active=\{active === "spotlight"\} railRequest=\{railRequest\} \/>/);
    // The pane honours a fresh request's hash even if it had already loaded.
    assert.match(rails, /if \(railRequest > 0\) scrolledToHash\.current = false;/);
    assert.match(rails, /\}, \[active, status, railRequest\]\);/);
  });

  test("[INV:engagement-state-own-row] [AC:c2a563ab:ac_5] dismissing records the member's own opted_out state for these counts, which the summary reads back", () => {
    assert.match(panes, /setSummaryDismissed\(true\);[\s\S]*postCardAction\(summary\.key, "opted_out"\)/);
    assert.match(server, /const key = summaryKey\(counts, newRefs\);/);
    assert.match(server, /where: \{ userId_cardKey: \{ userId: user\.id, cardKey: key \} \}/);
    assert.match(server, /dismissed: dismissedRow\?\.outcome === EngagementCardOutcome\.opted_out/);
  });

  test("[INV:analytics-no-personal-data] [AC:c2a563ab:ac_6] shown, opened, chip (by kind) and dismissed are tracked with types only, and listed for admins", () => {
    for (const event of ["summary-shown", "summary-opened", "summary-chip", "summary-dismissed"]) {
      assert.match(analytics, new RegExp(`\\| "${event}"`));
      assert.match(analytics, new RegExp(`event: "${event}"`));
    }
    assert.match(row, /trackSpotlight\("summary-shown", \{ cardType: "spotlight-summary" \}\)/);
    assert.match(row, /trackSpotlight\("summary-opened", \{ cardType: "spotlight-summary" \}\)/);
    assert.match(row, /trackSpotlight\("summary-chip", \{ cardType: chip\.kind \}\)/);
    assert.match(row, /trackSpotlight\("summary-dismissed", \{ cardType: "spotlight-summary" \}\)/);
    // Never a title, name, href or id.
    for (const call of row.match(/trackSpotlight\([^)]*\)/g) ?? []) assert.doesNotMatch(call, /title|name|href|\.id\b|byline/);
    assert.match(admin, /SPOTLIGHT_EVENTS\.map/);
    assert.match(admin, /spotlight-\{event\}/);
  });

  test("[AC:c2a563ab:ac_7] error case: a summary that fails to load leaves the row out; the feed never waits on it", () => {
    assert.match(panes, /\(response\.ok \? \(response\.json\(\) as Promise<SpotlightSummary>\) : null\)/);
    assert.match(panes, /\/\/ No dot and no row: the pill and the feed work as before\./);
    assert.doesNotMatch(page, /getSpotlightSummary/);
    assert.match(row, /if \(!visible \|\| !context \|\| !summary\) return null;/);
  });
});

describe("sideways rows inside the What's New panes", () => {
  // Rendered only inside the Spotlight deck's dialog (a portal, outside the panes), so no pane swipe can start there.
  const OUTSIDE_PANES = new Set(["components/spotlight/spotlight-conversation.tsx"]);

  test("[INV:any-sideways-scrolling-row-inside] every sideways-scrolling row in feed and Spotlight components carries data-no-swipe", () => {
    const files = [...sourceFiles("components/feed"), ...sourceFiles("components/spotlight")].filter(
      (path) => !OUTSIDE_PANES.has(path.split("\\").join("/")),
    );
    let rows = 0;
    for (const path of files) {
      const source = read(path);
      for (const match of source.matchAll(/overflow-x-(?:auto|scroll)/g)) {
        rows += 1;
        // The JSX opening tag the class belongs to: from its "<" up to the class.
        const tag = source.slice(source.lastIndexOf("<", match.index), match.index);
        assert.match(tag, /data-no-swipe/, `${path}: a sideways-scrolling row without data-no-swipe`);
      }
    }
    assert.ok(rows >= 4, "found the known rows (photo gallery, articles, this week, rails)");
    // The All feed's summary row wraps its chips instead of scrolling sideways.
    assert.doesNotMatch(read("components/spotlight/spotlight-summary-row.tsx"), /overflow-x-/);
    assert.match(read("components/shared/pane-slider.tsx"), /closest\("\[data-no-swipe\]"\)\) return;/);
  });
});
