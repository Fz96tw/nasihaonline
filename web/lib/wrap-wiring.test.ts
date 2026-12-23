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
    assert.match(read(DECK), /h-\[100dvh\] w-full[^"]*sm:h-\[min\(747px,calc\(100dvh-3rem\)\)\] sm:w-\[min\(420px,calc\(\(100dvh-3rem\)\*9\/16\)\)\][^"]*sm:rounded-\[2rem\]/, "full screen on phones, a centred 9:16 card on wider screens");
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

  test("[AC:b02769f7:ac_1] × goes back where the wrap was opened, through the fixed list in wrapCloseHref", () => {
    assert.match(read(PAGE), /closeHref=\{wrapCloseHref\(member \? "admin" : from, view\.wrap\.id\)\}/);
    assert.doesNotMatch(read(PAGE), /closeHref=\{[^}]*searchParams/, "the from value is never used as a URL");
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
    assert.match(preview, /<SlidesLink href=\{wrapHref\(wrapId, "admin", memberId\)\} \/>/);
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

  test("[AC:b02769f7:ac_3] the deck shows how to move: a start hint, ‹ › buttons beside the card on wider screens, and Back to start", () => {
    assert.match(deck, /\{showStartHint\(state\.index, leftCover\) && <StartHint reduced=\{reduced\} \/>\}/);
    assert.match(deck, /if \(state\.index > 0\) setLeftCover\(true\);/);
    assert.match(deck, /<span className="sm:hidden">Tap or swipe to continue<\/span>/);
    assert.match(deck, /<span className="hidden sm:inline">Click or press → to continue<\/span>/);
    assert.match(deck, /<DeskArrow direction="prev" hidden=\{atStart\} onClick=\{\(\) => dispatch\(\{ type: "prev" \}\)\} \/>/);
    assert.match(deck, /<DeskArrow direction="next" hidden=\{atEnd\} onClick=\{\(\) => dispatch\(\{ type: "next" \}\)\} \/>/);
    assert.match(deck, /hidden h-12 w-12[^`]*sm:flex/, "the side arrows only show on wider screens");
    assert.match(deck, /onRestart=\{\(\) => dispatch\(\{ type: "goto", index: 0 \}\)\}/);
    assert.match(slide, /onClick=\{onRestart\}[\s\S]*?Back to start/);
    // The hint holds still under reduced motion (where nothing advances by itself), but stays until the member moves.
    assert.match(deck, /animate=\{reduced \? undefined : \{ x: \[0, 6, 0\] \}\}/);
  });

  test("[AC:b02769f7:ac_3] each slide's own background sweeps in from the side it's coming from; the text follows", () => {
    assert.match(deck, /className=\{`absolute inset-0 bg-gradient-to-br \$\{SLIDE_BACKGROUNDS\[slide\.kind\]\}`\}/);
    assert.match(deck, /<AnimatePresence initial=\{false\} custom=\{direction\}>\s*<motion\.div\s*key=\{state\.index\}/);
    assert.match(deck, /const direction = slideDirection\(previousIndex\.current, state\.index\);/);
    assert.match(deck, /enter: \(direction: 1 \| -1\) => \(\{ x: direction > 0 \? "100%" : "-100%" \}\)/);
    assert.match(deck, /variants=\{CONTENT_VARIANTS\}/);
    assert.doesNotMatch(deck, /from-blue-950 via-indigo-900 to-violet-900/, "no single shared gradient on the deck itself");
    // Reduced motion: the colour and text swap instantly.
    assert.equal((deck.match(/initial=\{reduced \? false : "enter"\}/g) ?? []).length, 2);
    assert.equal((deck.match(/exit=\{reduced \? undefined : "exit"\}/g) ?? []).length, 2);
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

describe("Nasiha Wrap card wiring (dashboard, What's New, All My Activity)", () => {
  const dashboard = read("app/(member)/dashboard/page.tsx");
  const whatsNew = read("app/(member)/whats-new/page.tsx");
  const myPosts = read("app/(member)/my-posts/page.tsx");
  const prompt = read("components/wrap/wrap-prompt.tsx");
  const loader = read("components/wrap/wrap-prompt-loader.tsx");
  const nudgeLoader = read("components/spotlight/spotlight-nudge-loader.tsx");

  test("[AC:cd2f6f71:ac_1] [AC:cd2f6f71:ac_2] the dashboard and What's New show the card from getWrapPrompt, linking to the member's wrap", () => {
    assert.match(dashboard, /<Suspense fallback=\{null\}>\s*<WrapPromptLoader user=\{user\} surface="dashboard" \/>/);
    assert.match(whatsNew, /<Suspense fallback=\{null\}>\s*<WrapPromptLoader user=\{user\} surface="feed" \/>/);
    assert.match(loader, /await loadWrapPromptOrNone\(\(\) => getWrapPrompt\(user\)\)/);
    assert.match(prompt, /href=\{wrapHref\(prompt\.wrapId, surface\)\}/);
    const view = read("components/wrap/wrap-card-view.tsx");
    assert.match(view, /<WrapLogo \/>/, "the card carries the NASIHA logo");
    assert.match(read("components/wrap/wrap-logo.tsx"), /<Image src="\/images\/nasihalogo-cropped\.png" alt="NASIHA"/);
    assert.match(prompt, /<WrapCardView\s+card=\{prompt\.card\}/, "the real card and the admin preview share one look");
    assert.match(read("components/admin/wraps/wrap-form.tsx"), /<WrapCardView\s+preview/);
    assert.match(view, /text-lg font-bold leading-snug sm:text-xl">\s*\{card\.greeting\}/, "the greeting is large and bold");
    assert.match(view, /text-white\/90 sm:text-base">\{card\.body\}/, "the body is regular weight underneath");
    assert.match(view, /\{card\.signoff && <p className="[^"]*text-white\/70">\{card\.signoff\}<\/p>\}/, "an optional, muted sign-off");
    assert.doesNotMatch(view + prompt, /one of the first|quick look back/, "no second line competes with the card message");
    assert.match(view, /className="relative flex items-start gap-3/, "the logo sits at the top, level with the greeting");
    assert.match(view, /<div className="mt-2">\s*\{preview \|\| !href/, "the button sits under the text on every screen size");
    assert.match(read("lib/wrap-server.ts"), /const prompt = selectWrapPrompt\(/);
    assert.match(read("lib/wrap-server.ts"), /card: personalizeCard\(prompt\.card, user\.name, prompt\.title\)/, "\"Hello {name}!\" is filled per member");
  });

  test("[AC:cd2f6f71:ac_3] the row takes the onboarding card's slot ahead of it, on the plain browse view, in its own Suspense", () => {
    const row = whatsNew.indexOf('<WrapPromptLoader user={user} surface="feed" />');
    const nudge = whatsNew.indexOf("<SpotlightNudgeLoader");
    assert.ok(row > 0 && row < nudge && nudge < whatsNew.indexOf("<FeedList"), "above the onboarding card, above the feed");
    assert.match(whatsNew, /\{summaryRowAllowed\(q, activeType\) && \(\s*<Suspense fallback=\{null\}>\s*<WrapPromptLoader user=\{user\} surface="feed" \/>\s*<\/Suspense>\s*\)\}/);
    // The onboarding/launch card yields while a wrap row is due.
    assert.match(nudgeLoader, /if \(await loadWrapPromptOrNone\(\(\) => getWrapPrompt\(user\)\)\) return null;\s*const \{ card, careerStage \} = await loadNudgeOrNone/);
    // Ordinary page content: no dialog, portal or fixed positioning.
    assert.doesNotMatch(prompt, /<\w*Dialog|createPortal|className="[^"]*\bfixed\b/);
  });

  test("[AC:cd2f6f71:ac_4] × records the member's own per-wrap dismissal through the engagement-cards endpoint, read back on every surface", () => {
    assert.match(prompt, /postCardAction\(wrapCardKey\(prompt\.wrapId\), "opted_out"\)/);
    assert.match(read("components/spotlight/card-actions.ts"), /post\("\/api\/me\/engagement-cards", \{ cardKey, action \}\)/);
    assert.match(read("lib/wrap-server.ts"), /db\.engagementCardState\.findMany\(\{\s*where: \{ userId: user\.id, cardKey: \{ in: ids\.map\(wrapCardKey\) \} \}/);
  });

  test("[AC:cd2f6f71:ac_5] [AC:cd2f6f71:ac_6] All My Activity lists the member's wraps from getActivityWraps, in its own Suspense", () => {
    assert.match(myPosts, /<Suspense fallback=\{null\}>\s*<ActivityWraps user=\{user\} \/>/);
    const list = read("components/wrap/activity-wraps.tsx");
    assert.match(list, /wraps = await getActivityWraps\(user\)/);
    assert.match(list, /href=\{wrapHref\(wrap\.id, "activity"\)\}/);
    assert.match(read("lib/wrap-server.ts"), /return wrapsForActivity\(user, wraps, now\)/);
  });

  test("[AC:cd2f6f71:ac_7] a failing card or list load leaves the dashboard, What's New and All My Activity rendering without it", () => {
    assert.match(loader, /if \(!prompt\) return null;/);
    assert.match(read("components/wrap/activity-wraps.tsx"), /\} catch \(error\) \{[\s\S]*?return null;/);
    assert.match(nudgeLoader, /loadWrapPromptOrNone\(/, "the onboarding card's check is failure-safe too");
  });

  test("[INV:analytics-no-personal-data] [AC:cd2f6f71:ac_8] the card is tracked with only its surface and phase", () => {
    const calls = prompt.match(/trackWrap\([^)]*\)/g) ?? [];
    assert.equal(calls.length, 3);
    for (const call of calls) assert.doesNotMatch(call, /wrapId|title|name|stats|\bid\b/, call);
    assert.match(prompt, /const data = \{ surface, phase: prompt\.phase \};/);
    assert.match(read("lib/analytics.ts"), /umami\?\.track\?\.\(`wrap-\$\{event\}`, \{ surface: data\.surface, phase: data\.phase \}\)/);
  });
});

describe("Nasiha Wrap: the Together, we… slide on screen", () => {
  test("[AC:d374f884:ac_1] the page passes the wrap's community totals to the slides, and the slide shows its figures and top topic", () => {
    assert.match(read(PAGE), /community: view\.community,/);
    const slide = read(SLIDE);
    assert.match(slide, /case "together":[\s\S]*?Together, we…[\s\S]*?slide\.stats\.map[\s\S]*?slide\.topTopic &&/);
    assert.match(read("lib/wrap-server.ts"), /const community = await getCommunityWith\(communityDeps, wrapId\);/);
  });

  test("[AC:d374f884:ac_6] the admin wrap page shows every community figure, its minimum, whether it shows and whether the slide appears", () => {
    const page = read("app/admin/wraps/[id]/page.tsx");
    assert.match(page, /const community = await getWrapCommunity\(wrap\.id\);/);
    assert.match(page, /<WrapCommunityPreview community=\{community\} \/>/);
    const preview = read("components/admin/wraps/wrap-community-preview.tsx");
    assert.match(preview, /const slide = communitySlide\(community\);/);
    assert.match(preview, /COMMUNITY_FIGURES\.map\(\(f\) =>/);
    assert.match(preview, /\{f\.min\}/);
    assert.match(preview, /shown\.has\(f\.label\) \? "Yes" : "No"/);
    assert.match(preview, /won't appear/);
    assert.match(preview, /community\.topTopic/);
  });
});

describe("Nasiha Wrap: Just Getting Started", () => {
  test("no Download image on the summary, and no Share or Download image on the thank-you slide", () => {
    const slide = read(SLIDE);
    assert.match(slide, /\{!slide\.getStarted && \([\s\S]*?download="nasiha-wrap\.png"/, "the summary's Download image is hidden for them");
    assert.match(slide, /\{slide\.shareable && <ShareButtons imageHref=\{imageHref\} \/>\}/, "and the thank-you slide's Share and Download image");
  });
});

describe("Nasiha Wrap: NASIHA branding", () => {
  test("[AC:b02769f7:ac_1] the cover and thank-you slides and the share image carry the NASIHA logo", () => {
    const slide = read(SLIDE);
    assert.match(slide, /case "cover":[\s\S]*?<WrapLogo[\s\S]*?case "sessions"/, "on the cover");
    assert.match(slide, /case "cover":[\s\S]*?<Avatar[\s\S]*?<p className=\{`flex items-center gap-2 \$\{EYEBROW\}`\}>\s*<WrapLogo[^>]*\/>\s*\{slide\.title\}/, "beside the cover's title, under the photo");
    assert.match(slide, /case "thanks":[\s\S]*?<WrapLogo[\s\S]*?Thank you/, "on the thank-you slide");
    assert.equal(slide.match(/<WrapLogo/g)?.length, 2, "and on no other slide");
    const image = read(IMAGE);
    assert.match(image, /path\.join\(process\.cwd\(\), "public", "images", "nasihalogo-cropped\.png"\)/);
    assert.match(image, /<img src=\{logo\} alt="NASIHA"/);
  });
});
