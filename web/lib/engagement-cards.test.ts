// Your Nasiha tiles (PRD §4.19): which card pops up, what the list shows, the
// onboarding repeat schedule, and the per-device daily cap.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import {
  cardKeyType,
  claimTileSlotDecision,
  helpChoices,
  isOnboardingDue,
  loadCardsOrNone,
  parseDailyCount,
  primaryHelpMode,
  selectListCards,
  selectPopupCard,
  swipeOutcome,
  yourNasihaTileAllowed,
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
  test("[AC:a10d4d96:ac_2] [AC:130282a9:ac_6] picks the lowest priority, then the newest", () => {
    const cards = [
      card({ key: "next-event:a", priority: 2 }),
      card({ key: "meeting-request:old:1", kind: "waiting", priority: 1, sortAt: "2026-12-01T00:00:00Z" }),
      card({ key: "meeting-request:new:1", kind: "waiting", priority: 1, sortAt: "2026-12-09T00:00:00Z" }),
    ];
    assert.equal(selectPopupCard(cards, new Map(), NOW)?.key, "meeting-request:new:1");
  });

  test("[AC:a10d4d96:ac_3] [AC:130282a9:ac_7] an event card that was dismissed or acted on never pops up again", () => {
    const cards = [card({ key: "review-call:a", priority: 3 }), card({ key: "next-event:b", priority: 2 })];
    const states = new Map([state("next-event:b"), state("review-call:a", { outcome: "acted" })]);
    assert.equal(selectPopupCard(cards, states, NOW), null);
  });

  test("[AC:a10d4d96:ac_3] a new item of the same kind has a new key, so it pops up", () => {
    const cards = [card({ key: "meeting-request:m:2", kind: "waiting", priority: 1 })];
    const states = new Map([state("meeting-request:m:1")]);
    assert.equal(selectPopupCard(cards, states, NOW)?.key, "meeting-request:m:2");
  });

  test("[AC:8c6ee936:ac_3] list-only cards (People to meet) never pop up", () => {
    assert.equal(selectPopupCard([card({ key: "people:music:2026-W50", popup: false, priority: 4 })], new Map(), NOW), null);
  });

  test("[AC:deced157:ac_6] onboarding tiles never outrank an event tile", () => {
    const cards = [card({ key: "onboarding:profile", kind: "onboarding", priority: 6 }), card({ key: "next-event:x", priority: 2 })];
    assert.equal(selectPopupCard(selectListCards(cards, new Map()), new Map(), NOW)?.key, "next-event:x");
  });

  test("[AC:deced157:ac_1] a dismissed onboarding tile comes back on its schedule", () => {
    const cards = [card({ key: "onboarding:profile", kind: "onboarding", priority: 6 })];
    const tooSoon = new Map([state("onboarding:profile", { showCount: 1, lastShownAt: daysAgo(2) })]);
    const due = new Map([state("onboarding:profile", { showCount: 1, lastShownAt: daysAgo(3) })]);
    assert.equal(selectPopupCard(cards, tooSoon, NOW), null);
    assert.equal(selectPopupCard(cards, due, NOW)?.key, "onboarding:profile");
  });

  test("[AC:deced157:ac_6] the launch tile waits while a welcome/intro tile still has showings left", () => {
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
  test("[AC:abba4bb3:ac_4] [AC:deced157:ac_5] keeps dismissed cards, drops hidden and opted-out ones", () => {
    const cards = [card({ key: "a:1" }), card({ key: "b:1" }), card({ key: "onboarding:intro", kind: "onboarding", priority: 6 })];
    const states = new Map([state("a:1"), state("b:1", { hiddenFromList: true }), state("onboarding:intro", { outcome: "opted_out" })]);
    assert.deepEqual(selectListCards(cards, states).map((c) => c.key), ["a:1"]);
  });

  test("acted informational cards drop out; acted waiting cards stay until resolved", () => {
    const cards = [card({ key: "next-event:a", priority: 2 }), card({ key: "meeting-request:m:1", kind: "waiting", priority: 1 })];
    const states = new Map([state("next-event:a", { outcome: "acted" }), state("meeting-request:m:1", { outcome: "acted" })]);
    assert.deepEqual(selectListCards(cards, states).map((c) => c.key), ["meeting-request:m:1"]);
  });

  test("[AC:abba4bb3:ac_2] onboarding cards come first, then priority order", () => {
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

  test("[AC:deced157:ac_4] a launch tile whose button was clicked is gone", () => {
    const cards = [card({ key: "launch:help-buttons", kind: "launch", priority: 7, action: null })];
    assert.deepEqual(selectListCards(cards, new Map([state("launch:help-buttons", { outcome: "acted" })])), []);
  });
});

describe("isOnboardingDue", () => {
  test("[AC:deced157:ac_1] follows the [0, 3, 7]-day profile schedule and stops after 3 showings", () => {
    const key = "onboarding:profile";
    assert.equal(isOnboardingDue(key, undefined, NOW), true);
    assert.equal(isOnboardingDue(key, state(key, { showCount: 1, lastShownAt: daysAgo(3) })[1], NOW), true);
    assert.equal(isOnboardingDue(key, state(key, { showCount: 2, lastShownAt: daysAgo(6) })[1], NOW), false);
    assert.equal(isOnboardingDue(key, state(key, { showCount: 2, lastShownAt: daysAgo(7) })[1], NOW), true);
    assert.equal(isOnboardingDue(key, state(key, { showCount: 3, lastShownAt: daysAgo(30) })[1], NOW), false);
  });

  test("[AC:deced157:ac_3] interests: 2 showings, 14 days apart", () => {
    const key = "onboarding:interests";
    assert.equal(isOnboardingDue(key, state(key, { showCount: 1, lastShownAt: daysAgo(13) })[1], NOW), false);
    assert.equal(isOnboardingDue(key, state(key, { showCount: 1, lastShownAt: daysAgo(14) })[1], NOW), true);
    assert.equal(isOnboardingDue(key, state(key, { showCount: 2, lastShownAt: daysAgo(40) })[1], NOW), false);
  });

  test("[AC:deced157:ac_5] Don't remind me stops it for good", () => {
    assert.equal(isOnboardingDue("onboarding:intro", state("onboarding:intro", { outcome: "opted_out" })[1], NOW), false);
  });
});

describe("helpers", () => {
  test("[INV:analytics-no-personal-data] [AC:130282a9:ac_9] cardKeyType keeps only the prefix (never ids) for analytics", () => {
    assert.equal(cardKeyType("meeting-request:ck123:ck456"), "meeting-request");
    assert.equal(cardKeyType("onboarding:profile"), "onboarding");
  });

  test("[AC:130282a9:ac_6] [AC:130282a9:ac_11] parseDailyCount resets on a new local day and ignores junk", () => {
    assert.equal(parseDailyCount("2026-12-10:2", "2026-12-10"), 2);
    assert.equal(parseDailyCount("2026-12-09:3", "2026-12-10"), 0);
    assert.equal(parseDailyCount("garbage", "2026-12-10"), 0);
    assert.equal(parseDailyCount(null, "2026-12-10"), 0);
  });

  test("[AC:abba4bb3:ac_3] experts get Can help? as primary; everyone else (and no stage) Need help?", () => {
    assert.equal(primaryHelpMode("expert"), "can");
    assert.equal(primaryHelpMode("student"), "need");
    assert.equal(primaryHelpMode(null), "need");
  });

  test("[AC:abba4bb3:ac_6] Find a mentor is pre-filtered on the member's interests", () => {
    const [mentor] = helpChoices("need", ["music", "law"]);
    assert.equal(mentor.href, "/members?openTo=mentoring&interest=music%2Claw");
    assert.ok(helpChoices("need", []).some((choice) => choice.href === "/post/new?forum=need-help"));
  });
});

describe("loadCardsOrNone", () => {
  test("[INV:your-nasiha-never-breaks-feed] [AC:130282a9:ac_8] a failing card load yields no cards instead of throwing", async () => {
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

describe("onboarding schedules (more)", () => {
  test("[AC:deced157:ac_2] intro: first visit, then 3 and 7 days later, at most 3 showings", () => {
    const key = "onboarding:intro";
    assert.equal(isOnboardingDue(key, undefined, NOW), true);
    assert.equal(isOnboardingDue(key, state(key, { showCount: 1, lastShownAt: daysAgo(2) })[1], NOW), false);
    assert.equal(isOnboardingDue(key, state(key, { showCount: 1, lastShownAt: daysAgo(3) })[1], NOW), true);
    assert.equal(isOnboardingDue(key, state(key, { showCount: 2, lastShownAt: daysAgo(7) })[1], NOW), true);
    assert.equal(isOnboardingDue(key, state(key, { showCount: 3, lastShownAt: daysAgo(30) })[1], NOW), false);
  });

  test("[AC:deced157:ac_4] launch tile: at most twice, a week apart", () => {
    const key = "launch:help-buttons";
    assert.equal(isOnboardingDue(key, undefined, NOW), true);
    assert.equal(isOnboardingDue(key, state(key, { showCount: 1, lastShownAt: daysAgo(6) })[1], NOW), false);
    assert.equal(isOnboardingDue(key, state(key, { showCount: 1, lastShownAt: daysAgo(7) })[1], NOW), true);
    assert.equal(isOnboardingDue(key, state(key, { showCount: 2, lastShownAt: daysAgo(30) })[1], NOW), false);
  });

  test("[AC:deced157:ac_4] the launch tile has no single action: it shows Need help? and Can help?", () => {
    // action: null is what makes the tile render the two HelpButtons instead of one primary link.
    const launch = card({ key: "launch:help-buttons", kind: "launch", priority: 7, action: null });
    assert.equal(selectPopupCard([launch], new Map(), NOW)?.action, null);
  });

  test("[AC:deced157:ac_5] an opted-out onboarding tile never pops up, even when its next showing is due", () => {
    const cards = [card({ key: "onboarding:profile", kind: "onboarding", priority: 6 })];
    const states = new Map([state("onboarding:profile", { outcome: "opted_out", showCount: 1, lastShownAt: daysAgo(30) })]);
    assert.equal(selectPopupCard(cards, states, NOW), null);
    assert.deepEqual(selectListCards(cards, states), []);
  });
});

describe("tile limits and placement", () => {
  test("[AC:130282a9:ac_6] one tile per visit: a second claim in the same visit is refused", () => {
    assert.equal(claimTileSlotDecision(true, null, "2026-12-10").show, false);
  });

  test("[AC:130282a9:ac_6] at most three tiles per local day; a new day starts over", () => {
    const first = claimTileSlotDecision(false, null, "2026-12-10");
    assert.deepEqual(first, { show: true, cookieValue: "2026-12-10:1" });
    assert.deepEqual(claimTileSlotDecision(false, "2026-12-10:2", "2026-12-10"), { show: true, cookieValue: "2026-12-10:3" });
    assert.equal(claimTileSlotDecision(false, "2026-12-10:3", "2026-12-10").show, false);
    assert.deepEqual(claimTileSlotDecision(false, "2026-12-09:3", "2026-12-10"), { show: true, cookieValue: "2026-12-10:1" });
  });

  test("[AC:130282a9:ac_6] with several pending, the highest priority pops up and the rest count as '+N more'", () => {
    const cards = [
      card({ key: "next-event:a:b", priority: 2 }),
      card({ key: "pending-confirmations:1", kind: "waiting", priority: 1 }),
      card({ key: "review-call:r", priority: 3 }),
    ];
    const list = selectListCards(cards, new Map());
    const popup = selectPopupCard(list, new Map(), NOW);
    assert.equal(popup?.key, "pending-confirmations:1");
    // YourNasihaLoaded's "+N more": every listed card except the one popping up.
    assert.equal(list.filter((c) => c.key !== popup?.key).length, 2);
  });

  test("[AC:130282a9:ac_2] the tile is allowed only on the plain browse view (no search, no type filter)", () => {
    assert.equal(yourNasihaTileAllowed(undefined, undefined), true);
    assert.equal(yourNasihaTileAllowed("music", undefined), false);
    assert.equal(yourNasihaTileAllowed(undefined, "forum_thread"), false);
    assert.equal(yourNasihaTileAllowed(undefined, "help"), false);
  });

  test("[AC:130282a9:ac_3] a long enough drag in any direction dismisses; a short slow drag springs back", () => {
    const size = { width: 400, height: 300, elapsedMs: 1000 };
    for (const [dx, dy] of [[130, 0], [-130, 0], [0, 100], [0, -100], [100, 100]]) {
      assert.equal(swipeOutcome({ dx, dy, ...size }), "dismiss", `dx=${dx} dy=${dy}`);
    }
    assert.equal(swipeOutcome({ dx: 40, dy: 20, ...size }), "spring-back");
  });

  test("[AC:130282a9:ac_3] a fast flick dismisses even when short", () => {
    assert.equal(swipeOutcome({ dx: 60, dy: 0, width: 400, height: 300, elapsedMs: 50 }), "dismiss");
  });
});
