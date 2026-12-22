// Source-level guards for the Nasiha Wrap slides (PRD §4.21) that aren't a
// pure function: the page and image route's access handling, the deck's
// motion and swipe mechanics, the share image and the admin link. Same
// approach as spotlight-wiring.test.ts: read the source and pin the
// mechanism, so a refactor that drops it fails here.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, test } from "node:test";
import { fileURLToPath } from "node:url";

const WEB = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (path: string) => readFileSync(join(WEB, path), "utf8");

const PAGE = "app/(wrap)/wrap/[id]/page.tsx";
const IMAGE = "app/(wrap)/wrap/[id]/image/route.tsx";
const DECK = "components/wrap/wrap-deck.tsx";
const SLIDE = "components/wrap/wrap-slide.tsx";

describe("Nasiha Wrap page and image wiring", () => {
  test("[AC:b02769f7:ac_1] /wrap/[id] renders the member's slides from resolveWrapView, with the wrap's title and closing message", () => {
    const page = read(PAGE);
    assert.match(page, /resolveWrapView\(user, params\.id, member\)/);
    assert.match(page, /buildWrapSlides\(view\.stats, \{\s*title: view\.wrap\.title,\s*closingMessage: view\.wrap\.closingMessage,\s*memberName: view\.member\.name/);
    assert.match(page, /<WrapDeck slides=\{slides\}/);
    assert.match(read("app/(wrap)/layout.tsx"), /min-h-\[100dvh\]/, "full screen, without the site header");
    assert.match(read(DECK), /h-\[100dvh\] w-full[^"]*sm:w-\[420px\] sm:rounded-\[2rem\]/, "full screen on phones, a centred card on wider screens");
  });

  test("[AC:b02769f7:ac_8] signed-out requests for the page or the image go to sign-in, before any stats are read", () => {
    const page = read(PAGE);
    assert.match(page, /view\.kind === "signin"\) \{[\s\S]*?redirect\(signInHref\(returnTo\)\)/);
    const image = read(IMAGE);
    assert.match(image, /view\.kind === "signin"\) \{[\s\S]*?return NextResponse\.redirect\(new URL\(signInHref\(returnTo\), request\.url\)\)/);
    assert.match(read("middleware.ts"), /pathname\.startsWith\("\/wrap\/"\)/, "middleware's protected page routes include /wrap/");
    const server = read("lib/wrap-server.ts");
    const resolve = server.slice(server.indexOf("export async function resolveWrapView"));
    assert.ok(resolve.indexOf('return { kind: "signin" }') < resolve.indexOf("getWrapWith("), "sign-in is decided before stats are read");
  });

  test("[AC:b02769f7:ac_9] a wrap the member can't see is a 404 for both the page and the image", () => {
    assert.match(read(PAGE), /view\.kind === "not_found"\) notFound\(\)/);
    assert.match(read(IMAGE), /view\.kind === "not_found"\) return new NextResponse\("Not found", \{ status: 404 \}\)/);
  });

  test("[AC:b02769f7:ac_10] stats that aren't ready show a friendly message, not a broken page", () => {
    const page = read(PAGE);
    assert.match(page, /view\.kind === "not_ready"/);
    assert.match(page, /Your wrap isn&apos;t ready yet/);
  });

  test("[AC:b02769f7:ac_6] the image is a private PNG of wrapImageModel only, and no wrap page is public or indexed", () => {
    const image = read(IMAGE);
    assert.match(image, /new ImageResponse\(/);
    assert.match(image, /const card = wrapImageModel\(view\.stats, view\.wrap\.title\)/);
    assert.doesNotMatch(image, /view\.member|topPeople|topTopics|view\.stats\./, "the image reads nothing beyond the card model");
    assert.match(image, /"Cache-Control", "private, no-store"/);
    assert.match(read(PAGE), /robots: \{ index: false, follow: false \}/);
    assert.match(read("app/robots.ts") + read("app/sitemap.ts"), /^(?![\s\S]*\/wrap)/, "no wrap URL in robots or the sitemap");
  });

  test("[AC:b02769f7:ac_7] the admin preview links each looked-up member to their slides", () => {
    const preview = read("components/admin/wraps/wrap-stats-preview.tsx");
    assert.match(preview, /<SlidesLink href=\{`\/wrap\/\$\{wrapId\}\?member=\$\{encodeURIComponent\(memberId\)\}`\} \/>/);
    assert.match(preview, /View as slides/);
  });
});

describe("Nasiha Wrap deck mechanics", () => {
  const deck = read(DECK);
  const slide = read(SLIDE);

  test("[AC:b02769f7:ac_3] progress ticks drive auto-advance, with a pause button, swipe, tap zones, arrow keys, count-up and a cycling topic word", () => {
    assert.match(deck, /onAnimationEnd=\{\(\) => dispatch\(\{ type: "tick" \}\)\}/, "the tick's animation is the timer");
    assert.match(deck, /animationPlayState: state\.paused \? "paused" : "running"/);
    assert.match(deck, /aria-label=\{state\.paused \? "Play" : "Pause"\}/);
    assert.match(deck, /window\.addEventListener\("keydown"/);
    assert.match(deck, /swipeIntent\(/);
    assert.match(deck, /tapDirection\(/);
    assert.match(slide, /useCountUp\(/);
    assert.match(slide, /setInterval\(\(\) => setIndex\(\(i\) => \(i \+ 1\) % topics\.length\), TOPIC_CYCLE_MS\)/);
    assert.match(slide, /<Celebration \/>/, "a celebration when the summary card appears");
  });

  test("[AC:b02769f7:ac_4] reduced motion turns off auto-advance, count-up and the cycling word, and shows final values", () => {
    assert.match(deck, /const reduced = useReducedMotion\(\) \?\? false/);
    assert.match(deck, /const autoMs = autoAdvanceMs\(reduced\)/);
    assert.match(deck, /autoMs === null \? \(\s*<div className="h-full w-full bg-white" \/>/, "no timed tick under reduced motion");
    assert.match(deck, /\{!reduced && <BackgroundShapes \/>\}/);
    assert.match(slide, /if \(reduced \|\| topics\.length < 2\) return;/);
    assert.match(slide, /\{!reduced && <Celebration \/>\}/);
    // useCountUp shows the final value at once under reduced motion.
    assert.match(read("lib/count-up.ts"), /if \(from === to \|\| prefersReducedMotion\(\)\) \{\s*onFrame\(to\);/);
  });

  test("[AC:b02769f7:ac_5] swiping uses touch events (as PaneSlider does for Safari and Firefox) and no slide uses hover styles", () => {
    assert.match(deck, /onTouchStart=\{onTouchStart\}/);
    assert.match(deck, /onTouchEnd=\{onTouchEnd\}/);
    assert.match(deck, /event\.changedTouches\[0\]/);
    assert.match(deck, /touch-pan-y/, "vertical scrolling stays with the browser; horizontal swipes are ours");
    assert.doesNotMatch(deck, /onPointer(Down|Move|Up)/, "pointer events behave differently across mobile browsers here");
    for (const name of readdirSync(join(WEB, "components/wrap"))) {
      assert.doesNotMatch(read(`components/wrap/${name}`), /\bhover:|group-hover|onMouseEnter|whileHover/, `${name} uses a hover effect`);
    }
  });
});
