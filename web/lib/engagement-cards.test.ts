// Your Nasiha tiles (PRD §4.19): which card pops up, what the list shows, the
// onboarding repeat schedule, and the per-device daily cap.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import {
  cardKeyType,
  helpChoices,
  isOnboardingDue,
  loadCardsOrNone,
  parseDailyCount,
  primaryHelpMode,
  selectListCards,
  selectPopupCard,
  type EngagementCard,
  type EngagementCardStateLite,
} from "./engagement-cards.ts";

const DAY = 24 * 60 * 60 * 1000;
const NOW = new Date("2026-12-10T12:00:00Z");

function card(overrides: Partial<EngagementCard> & Pick<EngagementCard, "key">): EngagementCard {
  return {
    kind: "info",
    priority: 3,
    sortAt: "2026-12-10T00:00:00Z",
    popup: true,
    title: overrides.key,
    lines: [],
    action: { label: "Go", href: "/" },
    ...overrides,
  };
}

function state(cardKey: string, overrides: Partial<EngagementCardStateLite> = {}): [string, EngagementCardStateLite] {
  return [cardKey, { cardKey, outcome: "dismissed", hiddenFromList: false, showCount: 0, lastShownAt: null, ...overrides }];
}

const daysAgo = (n: number) => new Date(NOW.getTime() - n * DAY);

describe("selectPopupCard", () => {
  test("picks the lowest priority, then the newest", () => {
    const cards = [
      card({ key: "next-event:a", priority: 2 }),
      card({ key: "meeting-request:old:1", kind: "waiting", priority: 1, sortAt: "2026-12-01T00:00:00Z" }),
      card({ key: "meeting-request:new:1", kind: "waiting", priority: 1, sortAt: "2026-12-09T00:00:00Z" }),
    ];
    assert.equal(selectPopupCard(cards, new Map(), NOW)?.key, "meeting-request:new:1");
  });

  test("an event card that was dismissed or acted on never pops up again", () => {
    const cards = [card({ key: "review-call:a", priority: 3 }), card({ key: "next-event:b", priority: 2 })];
    const states = new Map([state("next-event:b"), state("review-call:a", { outcome: "acted" })]);
    assert.equal(selectPopupCard(cards, states, NOW), null);
  });

  test("a new item of the same kind has a new key, so it pops up", () => {
    const cards = [card({ key: "meeting-request:m:2", kind: "waiting", priority: 1 })];
    const states = new Map([state("meeting-request:m:1")]);
    assert.equal(selectPopupCard(cards, states, NOW)?.key, "meeting-request:m:2");
  });

  test("list-only cards (People to meet) never pop up", () => {
    assert.equal(selectPopupCard([card({ key: "people:music:2026-W50", popup: false, priority: 4 })], new Map(), NOW), null);
  });

  test("onboarding tiles never outrank an event tile", () => {
    const cards = [card({ key: "onboarding:profile", kind: "onboarding", priority: 6 }), card({ key: "next-event:x", priority: 2 })];
    assert.equal(selectPopupCard(selectListCards(cards, new Map()), new Map(), NOW)?.key, "next-event:x");
  });

  test("a dismissed onboarding tile comes back on its schedule", () => {
    const cards = [card({ key: "onboarding:profile", kind: "onboarding", priority: 6 })];
    const tooSoon = new Map([state("onboarding:profile", { showCount: 1, lastShownAt: daysAgo(2) })]);
    const due = new Map([state("onboarding:profile", { showCount: 1, lastShownAt: daysAgo(3) })]);
    assert.equal(selectPopupCard(cards, tooSoon, NOW), null);
    assert.equal(selectPopupCard(cards, due, NOW)?.key, "onboarding:profile");
  });

  test("the launch tile waits while a welcome/intro tile still has showings left", () => {
    const cards = [
      card({ key: "onboarding:intro", kind: "onboarding", priority: 6 }),
      card({ key: "launch:help-buttons", kind: "launch", priority: 7, action: null }),
    ];
    // Intro shown once, 1 day ago: not due, but not finished — the launch tile still waits.
    const waiting = new Map([state("onboarding:intro", { showCount: 1, lastShownAt: daysAgo(1) })]);
    assert.equal(selectPopupCard(cards, waiting, NOW), null);
    // Intro ran its course (3 showings): the launch tile may show.
    const done = new Map([state("onboarding:intro", { showCount: 3, lastShownAt: daysAgo(20) })]);
    assert.equal(selectPopupCard(cards, done, NOW)?.key, "launch:help-buttons");
    // Intro opted out: same.
    const optedOut = new Map([state("onboarding:intro", { outcome: "opted_out", showCount: 1, lastShownAt: daysAgo(1) })]);
    assert.equal(selectPopupCard(selectListCards(cards, optedOut), optedOut, NOW)?.key, "launch:help-buttons");
  });
});

describe("selectListCards", () => {
  test("keeps dismissed cards, drops hidden and opted-out ones", () => {
    const cards = [card({ key: "a:1" }), card({ key: "b:1" }), card({ key: "onboarding:intro", kind: "onboarding", priority: 6 })];
    const states = new Map([state("a:1"), state("b:1", { hiddenFromList: true }), state("onboarding:intro", { outcome: "opted_out" })]);
    assert.deepEqual(selectListCards(cards, states).map((c) => c.key), ["a:1"]);
  });

  test("acted informational cards drop out; acted waiting cards stay until resolved", () => {
    const cards = [card({ key: "next-event:a", priority: 2 }), card({ key: "meeting-request:m:1", kind: "waiting", priority: 1 })];
    const states = new Map([state("next-event:a", { outcome: "acted" }), state("meeting-request:m:1", { outcome: "acted" })]);
    assert.deepEqual(selectListCards(cards, states).map((c) => c.key), ["meeting-request:m:1"]);
  });

  test("onboarding cards come first, then priority order", () => {
    const cards = [
      card({ key: "people:x:w", priority: 4, popup: false }),
      card({ key: "pending-confirmations:1", kind: "waiting", priority: 1 }),
      card({ key: "onboarding:interests", kind: "onboarding", priority: 6 }),
      card({ key: "launch:help-buttons", kind: "launch", priority: 7, action: null }),
    ];
    assert.deepEqual(selectListCards(cards, new Map()).map((c) => c.key), [
      "onboarding:interests",
      "pending-confirmations:1",
      "people:x:w",
      "launch:help-buttons",
    ]);
  });

  test("a launch tile whose button was clicked is gone", () => {
    const cards = [card({ key: "launch:help-buttons", kind: "launch", priority: 7, action: null })];
    assert.deepEqual(selectListCards(cards, new Map([state("launch:help-buttons", { outcome: "acted" })])), []);
  });
});

describe("isOnboardingDue", () => {
  test("follows the [0, 3, 7]-day profile schedule and stops after 3 showings", () => {
    const key = "onboarding:profile";
    assert.equal(isOnboardingDue(key, undefined, NOW), true);
    assert.equal(isOnboardingDue(key, state(key, { showCount: 1, lastShownAt: daysAgo(3) })[1], NOW), true);
    assert.equal(isOnboardingDue(key, state(key, { showCount: 2, lastShownAt: daysAgo(6) })[1], NOW), false);
    assert.equal(isOnboardingDue(key, state(key, { showCount: 2, lastShownAt: daysAgo(7) })[1], NOW), true);
    assert.equal(isOnboardingDue(key, state(key, { showCount: 3, lastShownAt: daysAgo(30) })[1], NOW), false);
  });

  test("interests: 2 showings, 14 days apart", () => {
    const key = "onboarding:interests";
    assert.equal(isOnboardingDue(key, state(key, { showCount: 1, lastShownAt: daysAgo(13) })[1], NOW), false);
    assert.equal(isOnboardingDue(key, state(key, { showCount: 1, lastShownAt: daysAgo(14) })[1], NOW), true);
    assert.equal(isOnboardingDue(key, state(key, { showCount: 2, lastShownAt: daysAgo(40) })[1], NOW), false);
  });

  test("Don't remind me stops it for good", () => {
    assert.equal(isOnboardingDue("onboarding:intro", state("onboarding:intro", { outcome: "opted_out" })[1], NOW), false);
  });
});

describe("helpers", () => {
  test("cardKeyType keeps only the prefix (never ids) for analytics", () => {
    assert.equal(cardKeyType("meeting-request:ck123:ck456"), "meeting-request");
    assert.equal(cardKeyType("onboarding:profile"), "onboarding");
  });

  test("parseDailyCount resets on a new local day and ignores junk", () => {
    assert.equal(parseDailyCount("2026-12-10:2", "2026-12-10"), 2);
    assert.equal(parseDailyCount("2026-12-09:3", "2026-12-10"), 0);
    assert.equal(parseDailyCount("garbage", "2026-12-10"), 0);
    assert.equal(parseDailyCount(null, "2026-12-10"), 0);
  });

  test("experts get Can help? as primary; everyone else (and no stage) Need help?", () => {
    assert.equal(primaryHelpMode("expert"), "can");
    assert.equal(primaryHelpMode("student"), "need");
    assert.equal(primaryHelpMode(null), "need");
  });

  test("Find a mentor is pre-filtered on the member's interests", () => {
    const [mentor] = helpChoices("need", ["music", "law"]);
    assert.equal(mentor.href, "/members?openTo=mentoring&interest=music%2Claw");
    assert.ok(helpChoices("need", []).some((choice) => choice.href === "/post/new?forum=need-help"));
  });
});

describe("loadCardsOrNone", () => {
  test("[AC:130282a9:ac_8] a failing card load yields no cards instead of throwing", async () => {
    const logged: unknown[] = [];
    const result = await loadCardsOrNone(
      async () => {
        throw new Error("db down");
      },
      (_message, error) => logged.push(error),
    );
    assert.deepEqual(result, { listCards: [], popupCard: null });
    assert.equal(logged.length, 1);
  });

  test("passes a successful load through unchanged", async () => {
    const cards = [card({ key: "next-event:a:b" })];
    const result = await loadCardsOrNone(async () => ({ listCards: cards, popupCard: cards[0] }));
    assert.equal(result.popupCard?.key, "next-event:a:b");
    assert.equal(result.listCards.length, 1);
  });
});
