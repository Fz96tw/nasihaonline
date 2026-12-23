// Nasiha Wrap slides (PRD §4.21): which slides a member gets, the shareable
// image's contents, deck navigation, and the member-view access decision.
// Pure: loads lib/wrap-slides.ts and lib/wrap.ts directly.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import {
  COMMUNITY_FIGURES,
  communityFigures,
  communitySlide,
  DEFAULT_CLOSING_MESSAGE,
  SLIDE_MS,
  autoAdvanceMs,
  buildWrapSlides,
  deckReducer,
  personaReason,
  showStartHint,
  SLIDE_BACKGROUNDS,
  slideDirection,
  keyAction,
  summaryNumbers,
  swipeIntent,
  tapDirection,
  wrapCloseHref,
  wrapHref,
  wrapImageModel,
} from "./wrap-slides.ts";
import { decideWrapView, type WrapCommunityStats, type WrapStats, type WrapStatusValue } from "./wrap.ts";

const ZERO: WrapStats = {
  version: 1,
  sessionsHosted: 0,
  sessionsAttended: 0,
  conferenceMinutes: 0,
  oneOnOnes: 0,
  hoursEarned: 0,
  hoursSpent: 0,
  libraryItems: 0,
  forumThreads: 0,
  forumReplies: 0,
  peerReviews: 0,
  reviewItemsSubmitted: 0,
  opensOfWork: 0,
  newFollowers: 0,
  topTopics: [],
  topPeople: [],
  persona: "explorer",
};

const FULL: WrapStats = {
  ...ZERO,
  sessionsHosted: 2,
  sessionsAttended: 9,
  conferenceMinutes: 640,
  oneOnOnes: 3,
  hoursEarned: 6.5,
  hoursSpent: 2,
  libraryItems: 1,
  forumThreads: 4,
  forumReplies: 17,
  peerReviews: 2,
  opensOfWork: 85,
  newFollowers: 5,
  topTopics: ["Healthcare", "Data Science", "Law"],
  topPeople: [
    { id: "u1", name: "Amina Yusuf" },
    { id: "u2", name: "Omar Khan" },
  ],
  persona: "conversationalist",
};

const WRAP = { title: "Your 2026 on NASIHA", closingMessage: "See you in 2027!", memberName: "Sara Ahmed" };

describe("Nasiha Wrap: slides", () => {
  test("[AC:b02769f7:ac_1] a member with activity gets all eight slides in order, using the wrap's title and closing message", () => {
    const slides = buildWrapSlides(FULL, WRAP);
    assert.deepEqual(
      slides.map((s) => s.kind),
      ["cover", "sessions", "hours", "topics", "shared", "people", "summary", "thanks"],
    );
    assert.deepEqual(slides[0], { kind: "cover", title: WRAP.title, memberName: "Sara Ahmed", memberAvatarUrl: null });
    const summary = slides.find((s) => s.kind === "summary");
    assert.ok(summary && summary.kind === "summary");
    assert.equal(summary.title, WRAP.title);
    assert.equal(summary.persona, "The Conversationalist");
    const thanks = slides.at(-1);
    assert.ok(thanks && thanks.kind === "thanks");
    assert.equal(thanks.closingMessage, "See you in 2027!");
    const people = slides.find((s) => s.kind === "people");
    assert.ok(people && people.kind === "people");
    assert.deepEqual(people.people.map((p) => p.id), ["u1", "u2"], "people carry their ids for profile links");

    // Photos: the member's on the cover, and each person's on the people slide (initials when there's none).
    const withPhotos = buildWrapSlides(FULL, { ...WRAP, memberAvatarUrl: "/api/profile/photo/me.jpg", avatars: { u1: "/api/profile/photo/u1.jpg" } });
    const cover = withPhotos[0];
    assert.ok(cover.kind === "cover");
    assert.equal(cover.memberAvatarUrl, "/api/profile/photo/me.jpg");
    const withPeople = withPhotos.find((s) => s.kind === "people");
    assert.ok(withPeople && withPeople.kind === "people");
    assert.deepEqual(
      withPeople.people.map((p) => p.avatarUrl),
      ["/api/profile/photo/u1.jpg", null],
    );
    // The share image stays photo-free.
    assert.ok(!JSON.stringify(wrapImageModel(FULL, WRAP.title)).includes("photo"));
  });

  test("[AC:b02769f7:ac_2] slides with nothing to show are skipped; a member with no activity gets the cover, summary and thank-you", () => {
    assert.deepEqual(
      buildWrapSlides(ZERO, { ...WRAP, closingMessage: null }).map((s) => s.kind),
      ["cover", "summary", "thanks"],
    );
    const thanks = buildWrapSlides(ZERO, { ...WRAP, closingMessage: "   " }).at(-1);
    assert.ok(thanks && thanks.kind === "thanks");
    assert.equal(thanks.closingMessage, DEFAULT_CLOSING_MESSAGE);

    const onlySpent = buildWrapSlides({ ...ZERO, hoursSpent: 1.5 }, WRAP).find((slide) => slide.kind === "hours");
    assert.ok(onlySpent && onlySpent.kind === "hours");
    assert.deepEqual(onlySpent.stats, [{ label: "Knowledge Hours spent", value: 1.5 }]);

    const onlyReplies = buildWrapSlides({ ...ZERO, forumReplies: 3 }, WRAP);
    assert.deepEqual(onlyReplies.map((s) => s.kind), ["cover", "shared", "summary", "thanks"]);
    const shared = onlyReplies[1];
    assert.ok(shared.kind === "shared");
    assert.deepEqual(shared.stats, [{ label: "Forum replies", value: 3 }], "zero lines inside a slide are dropped too");
  });

  test("[AC:b02769f7:ac_6] the shareable image shows the title, persona and headline numbers only: no names, topics or content", () => {
    const model = wrapImageModel(FULL, WRAP.title);
    assert.deepEqual(Object.keys(model).sort(), ["numbers", "persona", "title"]);
    assert.equal(model.persona, "The Conversationalist");
    assert.ok(model.numbers.length > 0 && model.numbers.length <= 4);
    assert.ok(model.numbers.every((n) => typeof n.value === "number" && n.value > 0));
    const json = JSON.stringify(model);
    for (const forbidden of ["Amina", "Omar", "Sara", "Healthcare", "Data Science", "u1"]) {
      assert.ok(!json.includes(forbidden), `the image must not include "${forbidden}"`);
    }
    assert.deepEqual(summaryNumbers(ZERO), [], "a quiet member's card has no numbers rather than zeros");
  });
});

describe("Nasiha Wrap: Just Getting Started", () => {
  test("a member with no scored activity is Just Getting Started, and the card invites a first contribution", () => {
    const summary = buildWrapSlides(ZERO, WRAP).find((s) => s.kind === "summary");
    assert.ok(summary && summary.kind === "summary");
    assert.equal(summary.persona, "Just Getting Started");
    assert.equal(summary.getStarted, true);
    assert.match(summary.reason, /first contribution/);
    const active = buildWrapSlides(FULL, WRAP).find((s) => s.kind === "summary");
    assert.ok(active && active.kind === "summary" && active.getStarted === false, "active members get no nudge");
  });

  test("Just Getting Started has no image to share or download; active members keep both", () => {
    const thanksOf = (stats: WrapStats) => buildWrapSlides(stats, WRAP).find((s) => s.kind === "thanks");
    const quiet = thanksOf(ZERO);
    assert.ok(quiet && quiet.kind === "thanks" && quiet.shareable === false);
    const active = thanksOf(FULL);
    assert.ok(active && active.kind === "thanks" && active.shareable === true);
  });
});

describe("Nasiha Wrap: persona reason", () => {
  test("[AC:b02769f7:ac_1] the summary card explains the persona from the numbers that picked it", () => {
    const summary = buildWrapSlides(FULL, WRAP).find((s) => s.kind === "summary");
    assert.ok(summary && summary.kind === "summary");
    assert.equal(summary.reason, "You started 4 forum threads and posted 17 forum replies, your biggest activity this period.");

    const cases: [Partial<WrapStats>, string][] = [
      [{ persona: "host", sessionsHosted: 1 }, "You hosted 1 session, your biggest activity this period."],
      [{ persona: "contributor", libraryItems: 3 }, "You shared 3 Library items, your biggest activity this period."],
      [{ persona: "reviewer", peerReviews: 2 }, "You gave feedback on 2 peer reviews, your biggest activity this period."],
      [{ persona: "conversationalist", forumReplies: 9 }, "You posted 9 forum replies, your biggest activity this period."],
      [{ persona: "connector", oneOnOnes: 13 }, "You had 13 1:1 meetings, your biggest activity this period."],
      [{ persona: "helper", hoursEarned: 13.5 }, "You earned 13.5 Knowledge Hours by contributing, your biggest activity this period."],
      [{ persona: "learner", sessionsAttended: 1 }, "You attended 1 session, your biggest activity this period."],
    ];
    for (const [stats, reason] of cases) assert.equal(personaReason({ ...ZERO, ...stats }), reason);
    assert.match(personaReason(ZERO), /^Your NASIHA story starts with your first contribution\./);
    assert.ok(!personaReason(FULL).includes("Amina"), "counts only, never names");
  });
});

describe("Nasiha Wrap: deck navigation", () => {
  const start = { index: 0, paused: false };

  test("[AC:b02769f7:ac_3] the deck auto-advances unless paused, and moves by swipe, tap left/right and arrow keys", () => {
    assert.equal(autoAdvanceMs(false), SLIDE_MS);
    assert.ok(SLIDE_MS >= 5000 && SLIDE_MS <= 6000, "about every 5 to 6 seconds");

    assert.deepEqual(deckReducer(start, { type: "tick" }, 3), { index: 1, paused: false });
    const paused = deckReducer(start, { type: "togglePause" }, 3);
    assert.deepEqual(deckReducer(paused, { type: "tick" }, 3), paused, "a paused deck stays put");
    assert.equal(deckReducer(paused, { type: "next" }, 3).index, 1, "moving by hand still works while paused");
    assert.equal(deckReducer({ index: 2, paused: false }, { type: "tick" }, 3).index, 2, "stops on the last slide");
    assert.equal(deckReducer(start, { type: "prev" }, 3).index, 0);
    assert.equal(deckReducer(start, { type: "goto", index: 9 }, 3).index, 2);

    assert.equal(swipeIntent(-80, 10), "next");
    assert.equal(swipeIntent(80, -5), "prev");
    assert.equal(swipeIntent(-20, 0), null, "a tap isn't a swipe");
    assert.equal(swipeIntent(-60, 120), null, "a mostly vertical drag isn't a swipe");

    assert.equal(tapDirection(50, 400), "prev");
    assert.equal(tapDirection(300, 400), "next");

    assert.deepEqual(keyAction("ArrowRight"), { type: "next" });
    assert.deepEqual(keyAction("ArrowLeft"), { type: "prev" });
    assert.deepEqual(keyAction(" "), { type: "togglePause" });
    assert.equal(keyAction("a"), null);
  });

  test("[AC:b02769f7:ac_3] the cover's how-to-move hint shows until the member first leaves the cover, and never again", () => {
    assert.equal(showStartHint(0, false), true);
    assert.equal(showStartHint(1, false), false);
    assert.equal(showStartHint(0, true), false, "back on the cover later: no hint");
  });

  test("[AC:b02769f7:ac_3] every slide has its own colour, and the transition knows which way it's going", () => {
    const kinds = buildWrapSlides(FULL, { ...WRAP, community: BUSY }).map((slide) => slide.kind);
    assert.deepEqual(Object.keys(SLIDE_BACKGROUNDS).sort(), [...kinds].sort(), "a background for every kind of slide");
    for (let i = 1; i < kinds.length; i++) {
      assert.notEqual(SLIDE_BACKGROUNDS[kinds[i]], SLIDE_BACKGROUNDS[kinds[i - 1]], `${kinds[i - 1]} → ${kinds[i]} changes colour`);
    }
    assert.equal(new Set(Object.values(SLIDE_BACKGROUNDS)).size, kinds.length, "no two slides share a colour");
    assert.equal(slideDirection(0, 1), 1);
    assert.equal(slideDirection(3, 2), -1);
    assert.equal(slideDirection(2, 2), 1);
  });

  test("[AC:b02769f7:ac_4] under reduced motion there's no auto-advance", () => {
    assert.equal(autoAdvanceMs(true), null);
  });
});

describe("Nasiha Wrap: closing goes back where it was opened", () => {
  test("[AC:b02769f7:ac_3] × returns to the dashboard, What's New, All My Activity or the admin preview, and never follows an outside link", () => {
    assert.equal(wrapHref("w1", "feed"), "/wrap/w1?from=feed");
    assert.equal(wrapHref("w1", "admin", "m1"), "/wrap/w1?from=admin&member=m1");
    assert.equal(wrapCloseHref("dashboard", "w1"), "/dashboard");
    assert.equal(wrapCloseHref("feed", "w1"), "/whats-new");
    assert.equal(wrapCloseHref("activity", "w1"), "/my-posts");
    assert.equal(wrapCloseHref("admin", "w1"), "/admin/wraps/w1");
    for (const odd of [undefined, null, "", "https://evil.example", "//evil.example", "/settings"]) {
      assert.equal(wrapCloseHref(odd, "w1"), "/dashboard", `from=${String(odd)} falls back to the dashboard`);
    }
  });
});

describe("Nasiha Wrap: member view access", () => {
  const NOW = new Date("2026-12-28T12:00:00Z");
  const wrap = (status: WrapStatusValue) => ({ status, showStart: new Date("2026-12-26Z"), showEnd: new Date("2027-02-01Z") });
  const member = { id: "m1", role: "member", suspended: false };
  const admin = { id: "a1", role: "admin", suspended: false };

  test("[AC:b02769f7:ac_8] a signed-out visitor is sent to sign-in, whatever the wrap", () => {
    for (const w of [wrap("live"), wrap("draft"), null]) {
      assert.equal(decideWrapView(null, w, undefined, { isPilotMember: false }, NOW), "signin");
    }
  });

  test("[AC:b02769f7:ac_9] drafts, pilots the member isn't in, withdrawn wraps, missing wraps and others' stats are all not found", () => {
    assert.equal(decideWrapView(member, wrap("draft"), undefined, { isPilotMember: false }, NOW), "not_found");
    assert.equal(decideWrapView(member, wrap("pilot"), undefined, { isPilotMember: false }, NOW), "not_found");
    assert.equal(decideWrapView(member, wrap("withdrawn"), undefined, { isPilotMember: true }, NOW), "not_found");
    assert.equal(decideWrapView(member, null, undefined, { isPilotMember: false }, NOW), "not_found");
    assert.equal(decideWrapView(member, wrap("live"), "m2", { isPilotMember: false }, NOW), "not_found");
    assert.equal(decideWrapView({ ...member, suspended: true }, wrap("live"), undefined, { isPilotMember: false }, NOW), "not_found");
    assert.equal(decideWrapView(member, wrap("pilot"), undefined, { isPilotMember: true }, NOW), "ok");
    assert.equal(decideWrapView(member, wrap("live"), "m1", { isPilotMember: false }, NOW), "ok");
  });

  test("[AC:b02769f7:ac_7] an admin can open any member's wrap as slides, in any state", () => {
    for (const status of ["draft", "pilot", "live", "withdrawn"] as const) {
      assert.equal(decideWrapView(admin, wrap(status), "m1", { isPilotMember: false }, NOW), "ok");
    }
  });
});

const BUSY: WrapCommunityStats = {
  version: 1,
  sessionsHeld: 42,
  hoursExchanged: 310.5,
  libraryItems: 18,
  forumPosts: 960,
  newMembers: 27,
  topTopic: "Healthcare",
};
const QUIET: WrapCommunityStats = { version: 1, sessionsHeld: 3, hoursExchanged: 4, libraryItems: 1, forumPosts: 9, newMembers: 2, topTopic: "Law" };
const SLIDE_WRAP = { title: "Your 2026 on NASIHA", closingMessage: null, memberName: "Amina Yusuf" };

describe("Nasiha Wrap: the Together, we… slide", () => {
  test("[AC:d374f884:ac_1] comes after the summary card and before the thank-you, with up to 4 figures and the top topic", () => {
    const slides = buildWrapSlides(FULL, { ...SLIDE_WRAP, community: BUSY });
    assert.deepEqual(slides.map((s) => s.kind).slice(-3), ["summary", "together", "thanks"]);
    const together = slides.find((s) => s.kind === "together");
    assert.deepEqual(together, {
      kind: "together",
      stats: [
        { label: "Sessions held", value: 42 },
        { label: "Knowledge Hours exchanged", value: 310.5 },
        { label: "Library items shared", value: 18 },
        { label: "Forum posts", value: 960 },
      ],
      topTopic: "Healthcare",
    });
    assert.equal(communitySlide({ ...BUSY, topTopic: null })?.topTopic, null, "no topic line when there's no topic");
    assert.ok(SLIDE_BACKGROUNDS.together, "it has its own colour");
    assert.notEqual(SLIDE_BACKGROUNDS.together, SLIDE_BACKGROUNDS.summary);
    assert.notEqual(SLIDE_BACKGROUNDS.together, SLIDE_BACKGROUNDS.thanks);
  });

  test("[AC:d374f884:ac_3] figures below their minimum are left out, and the slide needs at least 2 that qualify", () => {
    assert.deepEqual(communityFigures(QUIET), []);
    assert.equal(communitySlide(QUIET), null, "thin data: no slide");
    const one = { ...QUIET, sessionsHeld: 5 };
    assert.deepEqual(communityFigures(one), [{ label: "Sessions held", value: 5 }]);
    assert.equal(communitySlide(one), null, "one figure isn't enough");
    const two = { ...one, newMembers: 5 };
    assert.deepEqual(communitySlide(two)?.stats.map((s) => s.label), ["Sessions held", "New members"]);
    for (const f of COMMUNITY_FIGURES) {
      const atMin = communityFigures({ ...QUIET, [f.key]: f.min }).map((s) => s.label);
      const below = communityFigures({ ...QUIET, [f.key]: f.min - 1 }).map((s) => s.label);
      assert.ok(atMin.includes(f.label) && !below.includes(f.label), f.label);
    }
    // No totals (they couldn't be computed) or thin ones: the wrap goes straight from the summary to the thank-you.
    for (const community of [null, undefined, QUIET]) {
      const kinds = buildWrapSlides(FULL, { ...SLIDE_WRAP, community }).map((s) => s.kind);
      assert.ok(!kinds.includes("together"));
      assert.deepEqual(kinds.slice(-2), ["summary", "thanks"]);
    }
  });
});
