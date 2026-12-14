// Spotlight (PRD §4.19): deck assembly, the deck's daily pacing with backoff,
// the onboarding repeat schedule, the mid-scroll trigger and the swipe rules,
// plus the Need help? / Can help? choices. Pure functions only; the card
// queries are covered by spotlight.db.test.ts.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import {
  eventIsLive,
  CONTENT_KIND_ORDER,
  DECK_MAX_CARDS,
  MAX_INTRODUCTIONS_PER_HOUR,
  NO_SPOTLIGHT,
  TRIGGER_ROWS,
  autoDeckCards,
  cardKeyType,
  deckStep,
  introductionMessage,
  listPhrase,
  deckGapDays,
  deckSwipeOutcome,
  hasSpotlight,
  hasUnseenCard,
  isDeckDue,
  isOnboardingDue,
  loadSpotlightOrNone,
  nextIgnoredStreak,
  scrolledPastRows,
  selectDeck,
  spotlightAllowed,
  RAIL_ANCHORS,
  helloLabel,
  railFromHash,
  spotlightRails,
  whatsNewInitialPane,
  whatsNewPaneIds,
  railItemRefs,
  seenItemKey,
  showSpotlightDot,
  spotlightNewCounts,
  spotlightNewItems,
  showSpotlightSummary,
  summaryChips,
  summaryContent,
  summaryKey,
  summaryRowAllowed,
  summaryRowIndex,
  type SpotlightNewCounts,
  type SpotlightSummary,
  type EngagementCardStateLite,
  type SpotlightCard,
  type SpotlightCardKind,
} from "./spotlight.ts";
import { helpChoices, primaryHelpMode } from "./help-choices.ts";

const DAY = 24 * 60 * 60 * 1000;
const NOW = new Date("2026-12-12T12:00:00");

function card(kind: SpotlightCardKind, key: string, itemCount = 1): SpotlightCard {
  return {
    key,
    kind,
    eyebrow: "x",
    title: key,
    items: Array.from({ length: itemCount }, (_, i) => ({ id: `${key}-${i}`, title: `item ${i}`, href: "/x" })),
  };
}

function state(cardKey: string, overrides: Partial<EngagementCardStateLite> = {}): EngagementCardStateLite {
  return { cardKey, outcome: "dismissed", showCount: 0, lastShownAt: null, ...overrides };
}

const states = (...rows: EngagementCardStateLite[]) => new Map(rows.map((row) => [row.cardKey, row]));

describe("deck assembly", () => {
  const discovery = [
    card("new-members", "new-members:u1"),
    card("people", "people:2026-W50"),
    card("unanswered", "unanswered:t1"),
    card("help", "help:h1"),
  ];

  test("[AC:6a458de9:ac_4] a due onboarding card comes first, then help, unanswered, people, new members, at most 4", () => {
    const deck = selectDeck([...discovery, card("onboarding", "onboarding:interests", 0)], states(), NOW);
    assert.equal(deck.length, DECK_MAX_CARDS);
    assert.deepEqual(
      deck.map((c) => c.kind),
      ["onboarding", "help", "unanswered", "people"],
    );
    assert.deepEqual(CONTENT_KIND_ORDER, ["help", "unanswered", "people", "new-members"]);
    assert.deepEqual(
      selectDeck(discovery, states(), NOW).map((c) => c.kind),
      ["help", "unanswered", "people", "new-members"],
    );
  });

  test("[AC:6a458de9:ac_4] a card with nothing to show is never included, and with no cards there is no deck", () => {
    assert.deepEqual(
      selectDeck([card("help", "help:empty", 0), card("people", "people:w", 2)], states(), NOW).map((c) => c.key),
      ["people:w"],
    );
    assert.deepEqual(selectDeck([], states(), NOW), []);
    assert.deepEqual(selectDeck([card("unanswered", "unanswered:none", 0)], states(), NOW), []);
  });

  test("[AC:6a458de9:ac_4] at most one onboarding or launch card per deck", () => {
    const deck = selectDeck(
      [card("onboarding", "onboarding:interests", 0), card("launch", "launch:help-buttons", 0), card("help", "help:h", 1)],
      states(),
      NOW,
    );
    assert.deepEqual(
      deck.map((c) => c.key),
      ["onboarding:interests", "help:h"],
    );
  });

  test("[AC:6a458de9:ac_6] a card once seen is never in a deck again, while new content (a new key) is", () => {
    const seen = states(state("help:h1"), state("people:2026-W50", { outcome: "acted" }));
    assert.deepEqual(
      selectDeck(discovery, seen, NOW).map((c) => c.key),
      ["unanswered:t1", "new-members:u1"],
    );
    // A newer help request, or next week's matches, carry new keys.
    assert.deepEqual(
      selectDeck([card("help", "help:h2"), card("people", "people:2026-W51")], seen, NOW).map((c) => c.key),
      ["help:h2", "people:2026-W51"],
    );
  });

  test("[AC:deced157:ac_6] the launch card waits while a welcome/intro card still has showings left", () => {
    const candidates = [card("onboarding", "onboarding:intro", 0), card("launch", "launch:help-buttons", 0)];
    // The intro was just shown (not due again yet), so nothing from onboarding shows, and the launch card waits.
    const justShown = states(state("onboarding:intro", { showCount: 1, lastShownAt: new Date(NOW.getTime() - DAY) }));
    assert.deepEqual(selectDeck(candidates, justShown, NOW), []);
    // Once the intro is opted out of, the launch card may show.
    const optedOut = states(state("onboarding:intro", { outcome: "opted_out" }));
    assert.deepEqual(
      selectDeck(candidates, optedOut, NOW).map((c) => c.key),
      ["launch:help-buttons"],
    );
  });

  test("[AC:deced157:ac_4] a launch card whose Need help? / Can help? was clicked is gone", () => {
    const clicked = states(state("launch:help-buttons", { outcome: "acted", showCount: 1, lastShownAt: new Date(NOW.getTime() - 30 * DAY) }));
    assert.deepEqual(selectDeck([card("launch", "launch:help-buttons", 0)], clicked, NOW), []);
  });
});

describe("onboarding schedule", () => {
  const at = (days: number) => new Date(NOW.getTime() - days * DAY);

  test("[AC:deced157:ac_1] follows the [0, 3, 7]-day profile schedule and stops after 3 showings", () => {
    assert.equal(isOnboardingDue("onboarding:profile", undefined, NOW), true);
    assert.equal(isOnboardingDue("onboarding:profile", state("onboarding:profile", { showCount: 1, lastShownAt: at(2) }), NOW), false);
    assert.equal(isOnboardingDue("onboarding:profile", state("onboarding:profile", { showCount: 1, lastShownAt: at(3) }), NOW), true);
    assert.equal(isOnboardingDue("onboarding:profile", state("onboarding:profile", { showCount: 2, lastShownAt: at(6) }), NOW), false);
    assert.equal(isOnboardingDue("onboarding:profile", state("onboarding:profile", { showCount: 2, lastShownAt: at(7) }), NOW), true);
    assert.equal(isOnboardingDue("onboarding:profile", state("onboarding:profile", { showCount: 3, lastShownAt: at(30) }), NOW), false);
  });

  test("[AC:deced157:ac_3] interests: 2 showings, 14 days apart", () => {
    assert.equal(isOnboardingDue("onboarding:interests", state("onboarding:interests", { showCount: 1, lastShownAt: at(13) }), NOW), false);
    assert.equal(isOnboardingDue("onboarding:interests", state("onboarding:interests", { showCount: 1, lastShownAt: at(14) }), NOW), true);
    assert.equal(isOnboardingDue("onboarding:interests", state("onboarding:interests", { showCount: 2, lastShownAt: at(60) }), NOW), false);
  });

  test("[AC:deced157:ac_5] Don't remind me stops it for good, even when its next showing is due", () => {
    assert.equal(
      isOnboardingDue("onboarding:profile", state("onboarding:profile", { outcome: "opted_out", showCount: 1, lastShownAt: at(30) }), NOW),
      false,
    );
  });

  test("[AC:deced157:ac_2] clicking an onboarding card's button without finishing counts as one showing, not as done", () => {
    assert.equal(isOnboardingDue("onboarding:intro", state("onboarding:intro", { outcome: "acted", showCount: 1, lastShownAt: at(3) }), NOW), true);
  });
});

describe("deck pacing", () => {
  const today = new Date("2026-12-12T09:00:00");

  test("[AC:6a458de9:ac_3] at most one deck per local day: not again the same day, again the next", () => {
    assert.equal(isDeckDue(null, 0, today), true);
    assert.equal(isDeckDue(new Date("2026-12-12T00:05:00"), 0, new Date("2026-12-12T23:55:00")), false);
    assert.equal(isDeckDue(new Date("2026-12-11T23:55:00"), 0, new Date("2026-12-12T00:05:00")), true);
  });

  test("[AC:6a458de9:ac_3] after 3 ignored decks in a row the gap is 2 days, after 6 it's 4; tapping anything resets it", () => {
    assert.equal(deckGapDays(0), 1);
    assert.equal(deckGapDays(2), 1);
    assert.equal(deckGapDays(3), 2);
    assert.equal(deckGapDays(5), 2);
    assert.equal(deckGapDays(6), 4);
    assert.equal(deckGapDays(40), 4);
    const shown = new Date("2026-12-10T10:00:00");
    assert.equal(isDeckDue(shown, 3, new Date("2026-12-11T10:00:00")), false);
    assert.equal(isDeckDue(shown, 3, new Date("2026-12-12T10:00:00")), true);
    assert.equal(isDeckDue(shown, 6, new Date("2026-12-13T10:00:00")), false);
    assert.equal(isDeckDue(shown, 6, new Date("2026-12-14T10:00:00")), true);
    assert.equal(nextIgnoredStreak(2, false), 3);
    assert.equal(nextIgnoredStreak(5, true), 0);
  });

  test("[AC:6a458de9:ac_10] error case: an unreadable last-shown time doesn't block decks forever", () => {
    assert.equal(isDeckDue("not a date", 0, today), true);
  });
});

describe("trigger", () => {
  test("[AC:6a458de9:ac_2] the deck waits until the 8th feed row has scrolled past the top of the screen", () => {
    assert.equal(TRIGGER_ROWS, 8);
    const tops = (eighth: number) => [...Array.from({ length: 7 }, (_, i) => eighth - (7 - i) * 200), eighth, eighth + 200];
    assert.equal(scrolledPastRows(tops(400)), false);
    assert.equal(scrolledPastRows(tops(-1)), true);
    assert.equal(scrolledPastRows([-500, -300, -100]), false, "fewer than 8 rows never triggers by scroll");
  });

  test("[AC:6a458de9:ac_2] only on the plain browse view (no search, no type filter)", () => {
    assert.equal(spotlightAllowed(undefined, undefined), true);
    assert.equal(spotlightAllowed("knots", undefined), false);
    assert.equal(spotlightAllowed(undefined, "help"), false);
  });
});

describe("swipe", () => {
  const drag = (dx: number, dy: number, elapsedMs = 1000) => deckSwipeOutcome({ dx, dy, width: 400, height: 500, elapsedMs });

  test("[AC:6a458de9:ac_5] sideways moves between cards (left = next, right = previous), down closes", () => {
    assert.equal(drag(-150, 10), "next");
    assert.equal(drag(150, -10), "prev");
    assert.equal(drag(10, 200), "close");
  });

  test("[AC:6a458de9:ac_5] a short slow drag or an upward one springs back; a fast flick counts", () => {
    assert.equal(drag(-40, 0), "spring-back");
    assert.equal(drag(0, -300), "spring-back");
    assert.equal(drag(-60, 0, 60), "next");
    assert.equal(drag(0, 60, 60), "close");
  });
});

describe("loading and analytics", () => {
  test("[INV:your-nasiha-never-breaks-feed] [AC:6a458de9:ac_9] error case: a failing card load yields no deck instead of throwing", async () => {
    const logged: unknown[] = [];
    const data = await loadSpotlightOrNone(
      async () => {
        throw new Error("db down");
      },
      (_message, error) => logged.push(error),
    );
    assert.deepEqual(data.cards, []);
    assert.equal(logged.length, 1);
  });

  test("[INV:analytics-no-personal-data] cardKeyType keeps only the prefix (never ids) for analytics", () => {
    assert.equal(cardKeyType("help:clx123"), "help");
    assert.equal(cardKeyType("people:2026-W50"), "people");
    assert.equal(cardKeyType("onboarding:profile"), "onboarding");
  });
});

describe("Need help? / Can help?", () => {
  test("[AC:abba4bb3:ac_3] experts get Can help? as primary; everyone else (and no stage) Need help?", () => {
    assert.equal(primaryHelpMode("expert"), "can");
    assert.equal(primaryHelpMode("student"), "need");
    assert.equal(primaryHelpMode(null), "need");
  });

  test("[AC:abba4bb3:ac_6] Find a mentor is pre-filtered on the member's interests", () => {
    const mentor = helpChoices("need", ["fishing", "law"]).find((choice) => choice.label === "Find a mentor");
    assert.equal(mentor?.href, `/members?openTo=mentoring&interest=${encodeURIComponent("fishing,law")}`);
    assert.equal(helpChoices("need", []).find((choice) => choice.label === "Find a mentor")?.href, "/members?openTo=mentoring");
  });
});

describe("on demand (the ✨ button)", () => {
  const discovery = [card("help", "help:h1"), card("unanswered", "unanswered:t1"), card("people", "people:2026-W50")];

  test("[AC:a4ae71e6:ac_2] the on-demand deck includes cards already seen; the automatic deck doesn't", () => {
    const seen = states(state("help:h1"), state("unanswered:t1", { outcome: "acted" }));
    assert.deepEqual(
      selectDeck(discovery, seen, NOW).map((c) => c.key),
      ["people:2026-W50"],
    );
    assert.deepEqual(
      selectDeck(discovery, seen, NOW, { includeSeen: true }).map((c) => c.key),
      ["help:h1", "unanswered:t1", "people:2026-W50"],
    );
  });

  test("[AC:a4ae71e6:ac_2] on demand still never shows an opted-out or not-yet-due onboarding card, nor an empty card", () => {
    const candidates = [card("onboarding", "onboarding:interests", 0), card("help", "help:h1", 0), card("unanswered", "unanswered:t1")];
    const deck = selectDeck(candidates, states(state("onboarding:interests", { outcome: "opted_out" })), NOW, { includeSeen: true });
    assert.deepEqual(
      deck.map((c) => c.key),
      ["unanswered:t1"],
    );
  });

  test("[AC:a4ae71e6:ac_3] the button glows while the automatic deck holds a card not viewed this visit, and stops once all are viewed", () => {
    const cards = [card("help", "help:h1"), card("people", "people:2026-W50")];
    assert.equal(hasUnseenCard(cards, new Set()), true);
    assert.equal(hasUnseenCard(cards, new Set(["help:h1"])), true);
    assert.equal(hasUnseenCard(cards, new Set(["help:h1", "people:2026-W50"])), false);
    assert.equal(hasUnseenCard([], new Set()), false, "only seen cards left: no glow");
  });

  test("[AC:a4ae71e6:ac_4] cards viewed on demand are skipped by a later automatic deck in the same visit", () => {
    const cards = [card("help", "help:h1"), card("people", "people:2026-W50")];
    assert.deepEqual(
      autoDeckCards(cards, new Set(["help:h1"])).map((c) => c.key),
      ["people:2026-W50"],
    );
    assert.deepEqual(autoDeckCards(cards, new Set(["help:h1", "people:2026-W50"])), []);
  });

  test("[AC:a4ae71e6:ac_1] there's a button whenever either deck has a card, and none when both are empty", () => {
    assert.equal(hasSpotlight(NO_SPOTLIGHT), false);
    assert.equal(hasSpotlight({ ...NO_SPOTLIGHT, manualCards: [card("help", "help:h1")] }), true, "only seen cards: still a button");
    assert.equal(hasSpotlight({ ...NO_SPOTLIGHT, cards: [card("help", "help:h1")] }), true);
  });

  test("[AC:a4ae71e6:ac_6] error case: a failing card load gives no button", async () => {
    const data = await loadSpotlightOrNone(async () => {
      throw new Error("db down");
    });
    assert.equal(hasSpotlight(data), false);
  });
});

describe("conversation (1.12)", () => {
  const person = (id: string) => ({ id, name: id, avatarUrl: null, profileHref: `/members/${id}`, location: null, sharedInterests: ["Fishing"], sharedExpertise: [], openTo: [] });
  const deck: SpotlightCard[] = [
    card("help", "help:h1"),
    { ...card("people", "people:2026-W50"), people: [person("a"), person("b"), person("c")] },
    card("new-members", "new-members:n1"),
  ];

  test("[AC:1c41e509:ac_3] next and previous move between cards; members are browsed in their own carousel", () => {
    assert.equal(deckStep(deck.length, 0, 1), 1);
    assert.equal(deckStep(deck.length, 1, 1), 2, "a people card is one step, whatever its members");
    assert.equal(deckStep(deck.length, 2, -1), 1);
    assert.equal(deckStep(deck.length, 0, -1), null);
    assert.equal(deckStep(deck.length, 2, 1), "done");
  });

  test("[AC:1c41e509:ac_4] the introduction names the sender and up to three shared interests", () => {
    const message = introductionMessage({ senderName: "Amina Yusuf", recipientName: "Omar Khan", shared: ["Fishing", "Photography", "Music", "Law"] });
    assert.equal(message.subject, "Hello from a fellow NASIHA member");
    assert.equal(
      message.body,
      "Hi Omar, I'm Amina Yusuf and we share an interest in Fishing, Photography and Music. Nice to see you in the community!",
    );
    assert.match(introductionMessage({ senderName: "A", recipientName: "", shared: [] }).body, /^Hi there, I'm A and we have similar interest areas\./);
    assert.equal(listPhrase(["a", "b"]), "a and b");
  });

  test("[AC:1c41e509:ac_8] error case: at most 10 introductions an hour", () => {
    assert.equal(MAX_INTRODUCTIONS_PER_HOUR, 10);
  });
});

describe("Spotlight holds for a live event", () => {
  const at = (iso: string) => Date.parse(iso);
  const session = (startsAt: string, endsAt: string, started = false) => ({
    key: `s-${startsAt}`, kind: "event" as const, title: "Event", detail: null,
    startsAt, endsAt, joinHref: "/meet/x", started,
  });

  test("[AC:1c41e509:ac_10] an event counts as live from its start (or the host starting it early) until it ends, not while only starting soon", () => {
    const evt = session("2026-12-12T18:00:00Z", "2026-12-12T19:00:00Z");
    assert.equal(eventIsLive([], at("2026-12-12T18:30:00Z")), false);
    assert.equal(eventIsLive([evt], at("2026-12-12T17:55:00Z")), false, "starting soon is not live");
    assert.equal(eventIsLive([evt], at("2026-12-12T18:00:00Z")), true);
    assert.equal(eventIsLive([evt], at("2026-12-12T18:59:59Z")), true);
    assert.equal(eventIsLive([evt], at("2026-12-12T19:00:00Z")), false, "over once it ends");
    const early = session("2026-12-12T18:00:00Z", "2026-12-12T19:00:00Z", true);
    assert.equal(eventIsLive([early], at("2026-12-12T17:50:00Z")), true, "host started it early");
  });
});

describe("Spotlight tab (1.13)", () => {
  const card = (kind: SpotlightCard["kind"], count: number, people = false): SpotlightCard => {
    const items = Array.from({ length: count }, (_, i) => ({ id: `${kind}-${i}`, title: `T${i}`, href: `/x/${i}` }));
    return {
      key: `${kind}:1`,
      kind,
      eyebrow: kind,
      title: kind,
      items,
      ...(people
        ? {
            people: items.map((item) => ({
              id: item.id, name: item.title, avatarUrl: null, location: null,
              sharedInterests: [], sharedExpertise: [], openTo: [], profileHref: item.href,
            })),
          }
        : {}),
    };
  };

  test("[AC:7689bd37:ac_1] every member gets All and Spotlight; Following only when they follow someone", () => {
    assert.deepEqual(whatsNewPaneIds(true), ["all", "following", "spotlight"]);
    assert.deepEqual(whatsNewPaneIds(false), ["all", "spotlight"]);
  });

  test("[AC:7689bd37:ac_2] one rail per discovery kind with items, in the order help, unanswered, people, new-members", () => {
    const rails = spotlightRails([
      card("new-members", 2, true),
      card("onboarding", 0),
      card("people", 3, true),
      card("launch", 0),
      card("unanswered", 1),
      card("help", 4),
    ]);
    assert.deepEqual(rails.map((rail) => rail.kind), ["help", "unanswered", "people", "new-members"]);
  });

  test("[AC:7689bd37:ac_2] kinds with no items are left out, and onboarding/launch cards never become rails", () => {
    const rails = spotlightRails([card("help", 0), card("unanswered", 2), card("people", 0, true), card("onboarding", 0), card("launch", 0)]);
    assert.deepEqual(rails.map((rail) => rail.kind), ["unanswered"]);
  });

  test("[AC:7689bd37:ac_8] with nothing to show there are no rails (the pane shows its empty state instead)", () => {
    assert.deepEqual(spotlightRails([]), []);
    assert.deepEqual(spotlightRails([card("onboarding", 0), card("help", 0)]), []);
  });

  test("[AC:7689bd37:ac_6] ?view=spotlight opens the Spotlight pane; anything else opens All", () => {
    assert.equal(whatsNewInitialPane("spotlight", false), "spotlight");
    assert.equal(whatsNewInitialPane("spotlight", true), "spotlight");
    assert.equal(whatsNewInitialPane("following", true), "following");
    assert.equal(whatsNewInitialPane("following", false), "all", "no Following pane for members who follow nobody");
    assert.equal(whatsNewInitialPane(undefined, true), "all");
    assert.equal(whatsNewInitialPane("bogus", true), "all");
  });

  test("[AC:7689bd37:ac_6] #help, #unanswered, #people and #new-members name their rails", () => {
    assert.equal(railFromHash("#help"), "help");
    assert.equal(railFromHash("#unanswered"), "unanswered");
    assert.equal(railFromHash("#people"), "people");
    assert.equal(railFromHash("#new-members"), "new-members");
    assert.equal(railFromHash("#onboarding"), null);
    assert.equal(railFromHash(""), null);
    assert.deepEqual(Object.values(RAIL_ANCHORS), ["help", "unanswered", "people", "new-members"]);
  });

  test("[AC:7689bd37:ac_4] the New here rail says Welcome them; Shared interests says Send a hello", () => {
    assert.equal(helloLabel("new-members"), "Welcome them");
    assert.equal(helloLabel("people"), "Send a hello");
  });
});

describe("New in Spotlight (1.15)", () => {
  function peopleRail(kind: "people" | "new-members", ids: string[], inTouch: string[] = []): SpotlightCard {
    return {
      ...card(kind, `${kind}:x`, 0),
      items: ids.map((id) => ({ id, title: id, href: `/members/${id}` })),
      people: ids.map((id) => ({
        id,
        name: id,
        avatarUrl: null,
        location: null,
        sharedInterests: [],
        sharedExpertise: [],
        openTo: [],
        profileHref: `/members/${id}`,
        ...(inTouch.includes(id) ? { conversationHref: `/inbox?item=t-${id}` } : {}),
      })),
    };
  }
  const rails = [card("help", "help", 3), card("unanswered", "unanswered", 2), peopleRail("people", ["p1", "p2"]), peopleRail("new-members", ["n1"])];

  test("[AC:45603826:ac_3] counts the rail items the member hasn't had on screen, per kind", () => {
    const seen = new Set([seenItemKey("help", "help-0"), seenItemKey("people", "p1"), seenItemKey("unanswered", "unanswered-0"), seenItemKey("unanswered", "unanswered-1")]);
    assert.deepEqual(spotlightNewCounts(rails, seen), { help: 2, unanswered: 0, people: 1, "new-members": 1, total: 4 });
    assert.deepEqual(spotlightNewCounts(rails, new Set()), { help: 3, unanswered: 2, people: 2, "new-members": 1, total: 8 });
    assert.deepEqual(
      spotlightNewItems(rails, seen).map((ref) => `${ref.kind}:${ref.id}`),
      ["help:help-1", "help:help-2", "people:p2", "new-members:n1"],
    );
  });

  test("[AC:45603826:ac_3] a seen id only covers its own kind, and members already in touch never count as new", () => {
    assert.equal(spotlightNewCounts([card("help", "help", 1)], new Set([seenItemKey("unanswered", "help-0")])).help, 1);
    const counts = spotlightNewCounts([peopleRail("people", ["p1", "p2"], ["p2"])], new Set());
    assert.equal(counts.people, 1);
    assert.deepEqual(railItemRefs([peopleRail("people", ["p1", "p2"], ["p2"])]), [{ kind: "people", id: "p1" }]);
  });

  test("[AC:45603826:ac_3] only rail kinds count: onboarding and launch cards never do", () => {
    const counts = spotlightNewCounts([card("onboarding", "onboarding:profile", 1), card("launch", "launch:help-buttons", 1)], new Set());
    assert.equal(counts.total, 0);
  });

  test("[AC:45603826:ac_1] the dot shows when anything is new, and not otherwise", () => {
    assert.equal(showSpotlightDot({ total: 1 }), true);
    assert.equal(showSpotlightDot({ total: 0 }), false);
    const allSeen = new Set(railItemRefs(rails).map((ref) => seenItemKey(ref.kind, ref.id)));
    assert.equal(showSpotlightDot(spotlightNewCounts(rails, allSeen)), false);
  });

  test("[AC:45603826:ac_5] error case: counts that couldn't load mean no dot", () => {
    assert.equal(showSpotlightDot(null), false);
    assert.equal(showSpotlightDot(undefined), false);
  });
});

describe("Spotlight summary row (1.16)", () => {
  const counts = (help: number, unanswered: number, people: number, newMembers: number): SpotlightNewCounts => ({
    help,
    unanswered,
    people,
    "new-members": newMembers,
    total: help + unanswered + people + newMembers,
  });
  const summary = (overrides: Partial<SpotlightSummary> = {}): SpotlightSummary => ({
    counts: counts(1, 0, 0, 0),
    top: { kind: "help", title: "Help me", byline: "Sara is asking for help", href: "/forums/x/1" },
    avatars: [],
    key: "spotlight-summary:1-0-0-0-x",
    dismissed: false,
    ...overrides,
  });
  function railWithAuthors(kind: "help" | "unanswered", ids: string[]): SpotlightCard {
    return {
      ...card(kind, `${kind}:x`, 0),
      items: ids.map((id) => ({ id, title: `Title ${id}`, href: `/forums/f/${id}`, author: { name: `Author ${id}`, avatarUrl: null } })),
    };
  }
  function people(kind: "people" | "new-members", ids: string[]): SpotlightCard {
    return {
      ...card(kind, `${kind}:x`, 0),
      people: ids.map((id) => ({
        id,
        name: `Member ${id}`,
        avatarUrl: `/avatars/${id}`,
        location: null,
        sharedInterests: [],
        sharedExpertise: [],
        openTo: [],
        profileHref: `/members/${id}`,
      })),
    };
  }

  test("[AC:c2a563ab:ac_1] the row names the most relevant new item with its author, a chip per kind with something new, and up to three faces", () => {
    const rails = [railWithAuthors("help", ["h1", "h2"]), railWithAuthors("unanswered", ["u1"]), people("people", ["p1", "p2"]), people("new-members", ["n1"])];
    const seen = new Set([seenItemKey("help", "h1")]);
    const { top, avatars } = summaryContent(rails, spotlightNewItems(rails, seen));
    // h1 was seen, so the newest unseen help request leads, with who asked.
    assert.deepEqual(top, { kind: "help", title: "Title h2", byline: "Author h2 is asking for help", href: "/forums/f/h2" });
    // New members first, then people, capped at three.
    assert.deepEqual(avatars.map((face) => face.name), ["Member n1", "Member p1", "Member p2"]);
    assert.deepEqual(summaryChips(counts(2, 1, 0, 3)), [
      { kind: "help", label: "2 need help", href: "/whats-new?view=spotlight#help" },
      { kind: "unanswered", label: "1 unanswered", href: "/whats-new?view=spotlight#unanswered" },
      { kind: "new-members", label: "3 new", href: "/whats-new?view=spotlight#new-members" },
    ]);
    assert.equal(summaryChips(counts(0, 0, 4, 0))[0].label, "4 share your interests");
  });

  test("[AC:c2a563ab:ac_1] with no new help request the row names a question, then a new member; authors fill the faces", () => {
    const rails = [railWithAuthors("help", ["h1"]), railWithAuthors("unanswered", ["u1"]), people("new-members", ["n1"])];
    const allButQuestion = new Set([seenItemKey("help", "h1"), seenItemKey("new-members", "n1")]);
    const question = summaryContent(rails, spotlightNewItems(rails, allButQuestion));
    assert.deepEqual(question.top, { kind: "unanswered", title: "Title u1", byline: "asked by Author u1", href: "/forums/f/u1" });
    assert.deepEqual(question.avatars, [{ name: "Author u1", avatarUrl: null }]);
    const onlyMember = summaryContent(rails, spotlightNewItems(rails, new Set([seenItemKey("help", "h1"), seenItemKey("unanswered", "u1")])));
    assert.equal(onlyMember.top?.title, "Member n1");
    assert.equal(onlyMember.top?.byline, "just joined and shares your interests");
  });

  test("[AC:c2a563ab:ac_2] the row has one fixed place: after the 5th item, or the last when there are fewer", () => {
    assert.equal(summaryRowIndex(20), 5);
    assert.equal(summaryRowIndex(40), 5, "loading more never moves or repeats it");
    assert.equal(summaryRowIndex(3), 3);
    assert.equal(summaryRowIndex(0), 0);
  });

  test("[AC:c2a563ab:ac_3] no row without something new, during a search or with a type filter", () => {
    assert.equal(summaryRowAllowed(undefined, undefined), true);
    assert.equal(summaryRowAllowed("fishing", undefined), false);
    assert.equal(summaryRowAllowed(undefined, "event"), false);
    assert.equal(summaryRowAllowed(undefined, "help"), false);
    assert.equal(showSpotlightSummary(summary()), true);
    assert.equal(showSpotlightSummary(summary({ counts: counts(0, 0, 0, 0), top: null })), false);
  });

  test("[AC:c2a563ab:ac_5] a dismissal names the counts and the new items, so it holds until either changes", () => {
    const refs = (...ids: string[]) => ids.map((id) => ({ kind: "help" as const, id }));
    const key = summaryKey(counts(2, 0, 0, 0), refs("a", "b"));
    assert.match(key, /^spotlight-summary:2-0-0-0-[0-9a-z]+$/);
    // The same new items in any order make the same key.
    assert.equal(summaryKey(counts(2, 0, 0, 0), refs("b", "a")), key);
    // A count changes: a new key.
    assert.notEqual(summaryKey(counts(3, 0, 0, 0), refs("a", "b", "c")), key);
    // A full rail swaps an item without changing the count: still a new key.
    assert.notEqual(summaryKey(counts(2, 0, 0, 0), refs("b", "c")), key);
    // It passes the card-outcome route's key check.
    assert.match(key, /^[a-z-]+:[A-Za-z0-9_:.\-]+$/);
    assert.equal(showSpotlightSummary(summary({ dismissed: true })), false);
  });

  test("[AC:c2a563ab:ac_7] error case: a summary that couldn't load means no row", () => {
    assert.equal(showSpotlightSummary(null), false);
    assert.equal(showSpotlightSummary(undefined), false);
  });
});
