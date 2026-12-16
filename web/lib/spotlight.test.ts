// Spotlight (PRD §4.19): the All feed's onboarding/launch card and its repeat
// schedule, the Spotlight tab's rails, new counts and summary row, plus the
// Need help? / Can help? choices. Pure functions only; the card queries are
// covered by spotlight.db.test.ts.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import {
  CONTENT_KIND_ORDER,
  DISCOVERY_MIN_ITEMS,
  fieldFirst,
  helpRailTitle,
  unansweredRailTitle,
  withinDiscoveryWindow,
  MAX_INTRODUCTIONS_PER_HOUR,
  NO_NUDGE,
  cardKeyType,
  introductionMessage,
  listPhrase,
  isOnboardingDue,
  loadNudgeOrNone,
  selectNudge,
  RAIL_ANCHORS,
  helloLabel,
  railFromHash,
  railFromLocation,
  activeRailFilter,
  visibleRails,
  railFilterPills,
  spotlightHref,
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

describe("the All feed's onboarding card (1.14)", () => {
  const discovery = [
    card("new-members", "new-members:u1"),
    card("people", "people:2026-W50"),
    card("unanswered", "unanswered:t1"),
    card("help", "help:h1"),
  ];

  test("[AC:abe24c0c:ac_2] one card at most: the first due onboarding card, in order, and never a discovery card", () => {
    const all = [
      ...discovery,
      card("onboarding", "onboarding:interests", 0),
      card("launch", "launch:help-buttons", 0),
      card("onboarding", "onboarding:profile", 0),
    ];
    assert.equal(selectNudge(all, states(), NOW)?.key, "onboarding:profile");
    // Profile not due yet (shown yesterday): the next one due takes its place, never two at once.
    const profileShown = states(state("onboarding:profile", { outcome: "opted_out" }));
    assert.equal(selectNudge(all, profileShown, NOW)?.key, "onboarding:interests");
    // Only discovery cards: no nudge.
    assert.equal(selectNudge(discovery, states(), NOW), null);
    assert.equal(selectNudge([], states(), NOW), null);
    assert.deepEqual(CONTENT_KIND_ORDER, ["help", "unanswered", "people", "new-members"]);
  });

  test("[AC:abe24c0c:ac_2] [AC:abe24c0c:ac_3] it follows the same repeat schedule: after a showing it waits for the next one", () => {
    const interests = [card("onboarding", "onboarding:interests", 0)];
    const at = (days: number) => new Date(NOW.getTime() - days * DAY);
    // × (later) records a showing: not again for 14 days, then once more, then never.
    assert.equal(selectNudge(interests, states(state("onboarding:interests", { showCount: 1, lastShownAt: at(13) })), NOW), null);
    assert.equal(selectNudge(interests, states(state("onboarding:interests", { showCount: 1, lastShownAt: at(14) })), NOW)?.key, "onboarding:interests");
    assert.equal(selectNudge(interests, states(state("onboarding:interests", { showCount: 2, lastShownAt: at(90) })), NOW), null);
    // Don't remind me: never again.
    assert.equal(selectNudge(interests, states(state("onboarding:interests", { outcome: "opted_out" })), NOW), null);
  });

  test("[AC:deced157:ac_6] the launch card waits while a welcome/intro card still has showings left", () => {
    const candidates = [card("onboarding", "onboarding:intro", 0), card("launch", "launch:help-buttons", 0)];
    // The intro was just shown (not due again yet), so nothing from onboarding shows, and the launch card waits.
    const justShown = states(state("onboarding:intro", { showCount: 1, lastShownAt: new Date(NOW.getTime() - DAY) }));
    assert.equal(selectNudge(candidates, justShown, NOW), null);
    // Once the intro is opted out of, the launch card may show.
    const optedOut = states(state("onboarding:intro", { outcome: "opted_out" }));
    assert.equal(selectNudge(candidates, optedOut, NOW)?.key, "launch:help-buttons");
  });

  test("[AC:deced157:ac_4] a launch card whose Need help? / Can help? was clicked is gone", () => {
    const clicked = states(state("launch:help-buttons", { outcome: "acted", showCount: 1, lastShownAt: new Date(NOW.getTime() - 30 * DAY) }));
    assert.equal(selectNudge([card("launch", "launch:help-buttons", 0)], clicked, NOW), null);
  });

  test("[AC:abe24c0c:ac_4] the launch card ends once Need help? or Can help? is clicked, but × only puts it off", () => {
    const launch = [card("launch", "launch:help-buttons", 0)];
    assert.equal(selectNudge(launch, states(state("launch:help-buttons", { outcome: "acted" })), NOW), null);
    const later = states(state("launch:help-buttons", { showCount: 1, lastShownAt: new Date(NOW.getTime() - 7 * DAY) }));
    assert.equal(selectNudge(launch, later, NOW)?.key, "launch:help-buttons", "back after its 7-day gap");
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

describe("loading and analytics", () => {
  test("[INV:your-nasiha-never-breaks-feed] [INV:spotlight-never-breaks-feed] [AC:abe24c0c:ac_7] error case: a failing onboarding-card load yields no card instead of throwing", async () => {
    const logged: unknown[] = [];
    const data = await loadNudgeOrNone(
      async () => {
        throw new Error("db down");
      },
      (_message, error) => logged.push(error),
    );
    assert.deepEqual(data, NO_NUDGE);
    assert.equal(data.card, null);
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

describe("conversation (1.12)", () => {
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

  test("[AC:7689bd37:ac_4] the New here rail says Welcome them; Start a conversation says Send a hello", () => {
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
      { kind: "help", label: "2 need help", href: "/whats-new?view=spotlight&rail=help" },
      { kind: "unanswered", label: "1 unanswered", href: "/whats-new?view=spotlight&rail=unanswered" },
      { kind: "new-members", label: "3 new", href: "/whats-new?view=spotlight&rail=new-members" },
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
    assert.equal(onlyMember.top?.byline, "just joined");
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

describe("discovery window (1.17)", () => {
  const now = Date.UTC(2026, 11, 14);
  const day = 24 * 60 * 60 * 1000;
  const aged = (...days: number[]) => days.map((d, i) => ({ id: `i${i}`, at: now - d * day }));

  test("[AC:97d75ab4:ac_1] fewer than 10 inside 14 days: older items fill up to 10, newest first", () => {
    const items = aged(1, 3, 20, 40, 60, 90, 120, 150, 200, 250, 300, 400);
    assert.deepEqual(withinDiscoveryWindow(items, now).map((i) => i.id), items.slice(0, DISCOVERY_MIN_ITEMS).map((i) => i.id));
    assert.deepEqual(withinDiscoveryWindow(aged(100), now).length, 1, "a single old item still shows");
    assert.deepEqual(withinDiscoveryWindow([], now), []);
  });

  test("[AC:97d75ab4:ac_2] 10 or more inside 14 days: all of them and nothing older", () => {
    const recent = aged(0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 13.9);
    const items = [...recent, ...aged(15, 30)];
    assert.equal(withinDiscoveryWindow(items, now).length, recent.length);
    assert.equal(withinDiscoveryWindow(aged(0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 15), now).length, 10);
  });
});

describe("your field first (1.18)", () => {
  const now = Date.UTC(2026, 11, 14);
  const day = 24 * 60 * 60 * 1000;
  const item = (id: string, days: number, inField: boolean) => ({ id, at: now - days * day, inField });

  test("[AC:c582f42e:ac_1] in-field items come first, then the rest, each newest first", () => {
    const items = [item("o-old", 5, false), item("f-old", 9, true), item("o-new", 1, false), item("f-new", 2, true)];
    assert.deepEqual(fieldFirst(items, now).map((i) => i.id), ["f-new", "f-old", "o-new", "o-old"]);
  });

  test("[AC:c582f42e:ac_2] with nothing in the member's field, everything else still shows", () => {
    const items = [item("a", 1, false), item("b", 30, false)];
    assert.deepEqual(fieldFirst(items, now).map((i) => i.id), ["a", "b"]);
    assert.equal(helpRailTitle(2, 0), "2 members could use a hand. Can you help one of them?");
    assert.equal(unansweredRailTitle(1, 0), "This question hasn't had a reply yet.");
  });

  test("[AC:c582f42e:ac_3] each group keeps its own 14-day window, topped up to 10", () => {
    // 10 recent in-field items: the old in-field one drops; the others group has 1 recent so its old ones fill in.
    const inField = [...Array.from({ length: 10 }, (_, i) => item(`f${i}`, i, true)), item("f-old", 40, true)];
    const others = [item("o-recent", 1, false), item("o-old1", 50, false), item("o-old2", 90, false)];
    const ids = fieldFirst([...others, ...inField], now).map((i) => i.id);
    assert.ok(!ids.includes("f-old"), "a busy group keeps to 14 days");
    assert.deepEqual(ids.slice(10), ["o-recent", "o-old1", "o-old2"], "a quiet group fills in with older items");
  });

  test("[AC:c582f42e:ac_1] rail titles only say 'in your field' about items that are", () => {
    assert.equal(helpRailTitle(3, 3), "3 members in your field could use a hand. Can you help one of them?");
    assert.equal(helpRailTitle(5, 2), "5 members could use a hand, 2 in your field. Can you help one of them?");
    assert.equal(helpRailTitle(1, 1), "Someone in your field could use a hand. Do you know the answer?");
    assert.equal(unansweredRailTitle(4, 1), "4 questions haven't had a reply yet, 1 in your field.");
    assert.equal(unansweredRailTitle(2, 2), "2 questions in your field haven't had a reply yet.");
  });
});

describe("Spotlight filter pills (1.19)", () => {
  const headed = (kind: SpotlightCardKind, eyebrow: string): SpotlightCard => ({ ...card(kind, `${kind}:k`), eyebrow });
  const allFour = [
    headed("help", "Can you help?"),
    headed("unanswered", "Waiting to hear from you"),
    headed("people", "Start a conversation"),
    headed("new-members", "New here"),
  ];
  const newCounts = (help: number, unanswered: number, people: number, newMembers: number): SpotlightNewCounts => ({
    help,
    unanswered,
    people,
    "new-members": newMembers,
    total: help + unanswered + people + newMembers,
  });

  test("[AC:db89a296:ac_1] All, then one pill per rail on screen, in rail order, labelled with its heading", () => {
    assert.deepEqual(
      railFilterPills(allFour, null).map((pill) => [pill.kind, pill.label]),
      [
        [null, "All"],
        ["help", "Can you help?"],
        ["unanswered", "Waiting to hear from you"],
        ["people", "Start a conversation"],
        ["new-members", "New here"],
      ],
    );
    // Only kinds with a rail get a pill.
    assert.deepEqual(
      railFilterPills([allFour[0], allFour[3]], null).map((pill) => pill.kind),
      [null, "help", "new-members"],
    );
  });

  test("[AC:db89a296:ac_2] a kind's pill shows only that rail; All shows every rail", () => {
    assert.deepEqual(visibleRails(allFour, "people").map((rail) => rail.kind), ["people"]);
    assert.deepEqual(visibleRails(allFour, null).map((rail) => rail.kind), ["help", "unanswered", "people", "new-members"]);
    assert.equal(activeRailFilter("unanswered", allFour), "unanswered");
  });

  test("[AC:db89a296:ac_2] [AC:db89a296:ac_3] ?rail= and older #help-style links name a kind; summary chips link to the filtered pane", () => {
    assert.equal(railFromLocation("?view=spotlight&rail=help", ""), "help");
    assert.equal(railFromLocation("?view=spotlight&rail=new-members", ""), "new-members");
    assert.equal(railFromLocation("?view=spotlight", "#people"), "people");
    assert.equal(railFromLocation("?view=spotlight", "#unanswered"), "unanswered");
    // ?rail= wins over a hash.
    assert.equal(railFromLocation("?rail=people", "#help"), "people");
    assert.equal(railFromLocation("?view=spotlight", ""), null);
    assert.equal(spotlightHref("help"), "/whats-new?view=spotlight&rail=help");
    assert.equal(spotlightHref(null), "/whats-new?view=spotlight");
    assert.deepEqual(summaryChips(newCounts(0, 2, 0, 1)).map((chip) => chip.href), [
      "/whats-new?view=spotlight&rail=unanswered",
      "/whats-new?view=spotlight&rail=new-members",
    ]);
  });

  test("[AC:db89a296:ac_4] a pill has a dot when its kind had new items, until the member chooses it", () => {
    const dots = (cleared?: Set<string>) =>
      railFilterPills(allFour, newCounts(2, 0, 1, 0), cleared).map((pill) => [pill.kind, pill.hasNew]);
    assert.deepEqual(dots(), [
      [null, false],
      ["help", true],
      ["unanswered", false],
      ["people", true],
      ["new-members", false],
    ]);
    assert.deepEqual(dots(new Set(["help"])), [
      [null, false],
      ["help", false],
      ["unanswered", false],
      ["people", true],
      ["new-members", false],
    ]);
    // No summary (it failed or hasn't loaded): pills, no dots.
    assert.ok(railFilterPills(allFour, null).every((pill) => !pill.hasNew));
  });

  test("[AC:db89a296:ac_5] fewer than two rails: no pill row, and nothing to filter", () => {
    assert.deepEqual(railFilterPills([], null), []);
    assert.deepEqual(railFilterPills([allFour[2]], newCounts(0, 0, 3, 0)), []);
    assert.equal(activeRailFilter("people", [allFour[2]]), null);
  });

  test("[AC:db89a296:ac_6] an unknown kind, a non-rail kind or a kind with no rail falls back to All", () => {
    assert.equal(railFromLocation("?rail=bogus", ""), null);
    assert.equal(railFromLocation("?rail=onboarding", ""), null);
    assert.equal(railFromLocation("?rail=", "#help"), null, "an empty ?rail= means All, not the hash");
    assert.equal(railFromLocation("", "#launch"), null);
    // help is asked for but has no rail on screen.
    const noHelp = allFour.slice(1);
    assert.equal(activeRailFilter("help", noHelp), null);
    assert.deepEqual(visibleRails(noHelp, activeRailFilter("help", noHelp)).length, 3);
    assert.equal(activeRailFilter(null, allFour), null);
  });
});
