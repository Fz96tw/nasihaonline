// Spotlight (PRD §4.19): the All feed's onboarding/launch card and its repeat
// schedule, the Spotlight tab's rails, new counts and summary row, plus the
// Need help? / Can help? choices. Pure functions only; the card queries are
// covered by spotlight.db.test.ts.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import {
  personBubbleLine,
  personalHeading,
  firstNameOf,
  CONTENT_KIND_ORDER,
  DISCOVERY_MIN_ITEMS,
  fieldFirst,
  helpRailTitle,
  unansweredRailTitle,
  withinDiscoveryWindow,
  waitingFirst,
  MAX_OTHER_PARTICIPANTS,
  DISCOVERY_WINDOW_DAYS,
  RAIL_MAX_ITEMS,
  RAIL_UNANSWERED_MAX_ITEMS,
  ASK_QUESTION_HREF,
  railOnScreen,
  railFooter,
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
  summaryOpenKind,
  summaryContent,
  summaryDismissed,
  summaryKey,
  summaryRowAllowed,
  nextSlideIndex,
  slidePass,
  slidePick,
  slideStartOffsets,
  carouselRotates,
  ADD_INTERESTS_HREF,
  SUMMARY_DISMISS_DAYS,
  SUMMARY_SLIDE_MS,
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
    assert.deepEqual(CONTENT_KIND_ORDER, ["help", "unanswered", "people", "mentors", "new-members"]);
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
    // A new member with nothing shared gets a plain welcome; with something shared, the usual line.
    assert.deepEqual(introductionMessage({ senderName: "Amina Yusuf", recipientName: "Hamza Javed", shared: [], newMember: true }), {
      subject: "Welcome to NASIHA",
      body: "Hi Hamza, I'm Amina Yusuf. Welcome to NASIHA! Nice to see you in the community.",
    });
    assert.match(introductionMessage({ senderName: "A", recipientName: "B", shared: ["Law"], newMember: true }).body, /we share an interest in Law\./);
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

  test("[AC:7689bd37:ac_2] one rail per discovery kind with items, in the order help, unanswered, people, mentors, new-members", () => {
    const rails = spotlightRails([
      card("new-members", 2, true),
      card("onboarding", 0),
      card("mentors", 2, true),
      card("people", 3, true),
      card("launch", 0),
      card("unanswered", 1),
      card("help", 4),
    ]);
    assert.deepEqual(rails.map((rail) => rail.kind), ["help", "unanswered", "people", "mentors", "new-members"]);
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
    assert.equal(railFromHash("#mentors"), "mentors");
    assert.equal(railFromHash("#onboarding"), null);
    assert.equal(railFromHash(""), null);
    assert.deepEqual(Object.values(RAIL_ANCHORS), ["help", "unanswered", "people", "mentors", "new-members"]);
  });

  test("[AC:7689bd37:ac_4] the Greet new members rail says Welcome them; Start a conversation says Send a hello", () => {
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

describe("Spotlight summary row (1.16, carousel since 1.20)", () => {
  const counts = (help: number, unanswered: number, people: number, newMembers: number): SpotlightNewCounts => ({
    help,
    unanswered,
    people,
    mentors: 0,
    "new-members": newMembers,
    total: help + unanswered + people + newMembers,
  });
  const summary = (overrides: Partial<SpotlightSummary> = {}): SpotlightSummary => ({
    counts: counts(1, 0, 0, 0),
    totals: { help: 1, unanswered: 0, people: 0, mentors: 0, "new-members": 0 },
    slides: [
      { kind: "help", eyebrow: "Can you help?", name: "Sara", avatarUrl: null, title: "Help me", href: "/forums/x/1", isNew: true, more: [] },
    ],
    empty: false,
    key: "spotlight-summary:1-0-0-0-x",
    dismissed: false,
    firstName: null,
    ...overrides,
  });
  function railWithAuthors(kind: "help" | "unanswered", ids: string[], eyebrow: string = kind): SpotlightCard {
    return {
      ...card(kind, `${kind}:x`, 0),
      eyebrow,
      items: ids.map((id) => ({ id, title: `Title ${id}`, href: `/forums/f/${id}`, author: { name: `Author ${id}`, avatarUrl: `/avatars/a-${id}` } })),
    };
  }
  function people(kind: "people" | "new-members", ids: string[], eyebrow: string = kind): SpotlightCard {
    return {
      ...card(kind, `${kind}:x`, 0),
      eyebrow,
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
  const allRails = () => [
    railWithAuthors("help", ["h1", "h2"], "Can you help?"),
    railWithAuthors("unanswered", ["u1"], "Waiting to hear from you"),
    people("people", ["p1", "p2"], "Start a conversation"),
    people("new-members", ["n1"], "Greet new members"),
  ];
  const everythingSeen = (rails: SpotlightCard[]) => new Set(railItemRefs(rails).map((ref) => seenItemKey(ref.kind, ref.id)));

  test("[AC:3c6da9e8:ac_1] [AC:c2a563ab:ac_2] the row shows whenever Spotlight has anything, new or not, at one fixed place after the 5th item", () => {
    const rails = allRails();
    const seen = everythingSeen(rails);
    const nothingNew = summary({ counts: counts(0, 0, 0, 0), ...summaryContent(rails, spotlightNewItems(rails, seen)) });
    assert.equal(nothingNew.slides.length, 4);
    assert.equal(showSpotlightSummary(nothingNew), true, "shown with nothing new");
    assert.equal(showSpotlightSummary(summary()), true, "shown with something new");
    assert.equal(summaryRowIndex(20), 5);
    assert.equal(summaryRowIndex(40), 5, "loading more never moves or repeats it");
    assert.equal(summaryRowIndex(3), 3);
    assert.equal(summaryRowIndex(0), 0);
  });

  test("[AC:3c6da9e8:ac_12] one slide per category in pane order, each a person with the category's heading; the top new item, else the top item", () => {
    const rails = allRails();
    const { slides } = summaryContent(rails, spotlightNewItems(rails, everythingSeen(rails)));
    assert.deepEqual(
      slides.map((slide) => [slide.kind, slide.eyebrow]),
      [
        ["help", "Can you help?"],
        ["unanswered", "Waiting to hear from you"],
        ["people", "Start a conversation"],
        ["new-members", "Greet new members"],
      ],
    );
    // Nothing new: each category's top item, with who asked and the question's title.
    assert.deepEqual(slides[0], {
      kind: "help",
      eyebrow: "Can you help?",
      name: "Author h1",
      avatarUrl: "/avatars/a-h1",
      title: "Title h1",
      href: "/forums/f/h1",
      isNew: false,
      more: [{ name: "Author h2", avatarUrl: "/avatars/a-h2", title: "Title h2", href: "/forums/f/h2", isNew: false }],
    });
    // People: the member, no title, their profile.
    assert.deepEqual(slides[2], {
      kind: "people",
      eyebrow: "Start a conversation",
      name: "Member p1",
      avatarUrl: "/avatars/p1",
      title: null,
      href: "/members/p1",
      isNew: false,
      more: [{ name: "Member p2", avatarUrl: "/avatars/p2", title: null, href: "/members/p2", isNew: false }],
    });
    // h1 seen, h2 new: the help slide shows h2.
    const seen = new Set([seenItemKey("help", "h1")]);
    const withNew = summaryContent(rails, spotlightNewItems(rails, seen)).slides;
    assert.equal(withNew.find((slide) => slide.kind === "help")?.title, "Title h2");
    // Empty rails get no slide.
    const sparse = [railWithAuthors("help", []), people("people", ["p1"])];
    assert.deepEqual(summaryContent(sparse, []).slides.map((slide) => slide.kind), ["people"]);
  });

  test("[AC:3c6da9e8:ac_13] categories with something new lead the rotation and their chips carry the new dot; with nothing new, no dots", () => {
    const rails = allRails();
    const seen = everythingSeen(rails);
    seen.delete(seenItemKey("new-members", "n1"));
    seen.delete(seenItemKey("unanswered", "u1"));
    const newRefs = spotlightNewItems(rails, seen);
    const content = summaryContent(rails, newRefs);
    assert.deepEqual(content.slides.map((slide) => slide.kind), ["unanswered", "new-members", "help", "people"]);
    const chips = summaryChips({ ...content, counts: spotlightNewCounts(rails, seen) });
    assert.deepEqual(chips.map((chip) => [chip.kind, chip.hasNew]), [
      ["unanswered", true],
      ["new-members", true],
      ["help", false],
      ["people", false],
    ]);
    const quiet = summaryContent(rails, []);
    assert.ok(summaryChips({ ...quiet, counts: counts(0, 0, 0, 0) }).every((chip) => !chip.hasNew));
  });

  test("[AC:3c6da9e8:ac_3] the carousel steps to the next slide, looping", () => {
    assert.equal(SUMMARY_SLIDE_MS, 3000);
    assert.equal(nextSlideIndex(0, 4), 1);
    assert.equal(nextSlideIndex(3, 4), 0, "loops back to the first");
    assert.equal(carouselRotates({ slideCount: 2, reducedMotion: false, hovered: false, focused: false, onScreen: true }), true);
  });

  test("each time the carousel comes back to a category it shows that category's next person, new ones first", () => {
    const rails = [railWithAuthors("help", ["h1", "h2", "h3"], "Can you help?"), people("people", ["p1"], "Start a conversation")];
    // h3 is new, so it leads; then h1, h2 in rail order.
    const [help, solo] = summaryContent(rails, [{ kind: "help", id: "h3" }]).slides;
    assert.deepEqual([0, 1, 2, 3].map((pass) => slidePick(help, pass).title), ["Title h3", "Title h1", "Title h2", "Title h3"]);
    assert.equal(slidePick(help, 1).isNew, false);
    // A category with one item always shows it.
    assert.deepEqual([0, 1, 2].map((pass) => slidePick(solo, pass).name), ["Member p1", "Member p1", "Member p1"]);
    // Slides already reached this loop show this loop's pick; those still to come keep last loop's until they fade in.
    assert.equal(slidePass(0, 1, 2), 2);
    assert.equal(slidePass(1, 1, 2), 2);
    assert.equal(slidePass(2, 1, 2), 1);
    assert.equal(slidePass(3, 0, 0), 0, "never below the first loop");
    // Every item in the rail takes a turn, however many.
    const many = Array.from({ length: 12 }, (_, i) => `h${i}`);
    const [all] = summaryContent([railWithAuthors("help", many)], []).slides;
    assert.equal(all.more.length, 11);
    assert.deepEqual(Array.from({ length: 12 }, (_, pass) => slidePick(all, pass).title), many.map((id) => `Title ${id}`));
  });

  test("each page view starts a category with nothing new at a random person; one with something new starts at its new item", () => {
    const rails = [railWithAuthors("help", ["h1", "h2", "h3", "h4"], "Can you help?"), people("people", ["p1", "p2"], "Start a conversation")];
    const [help, ppl] = summaryContent(rails, [{ kind: "help", id: "h3" }]).slides;
    // random() = 0.99 picks the last position; the help slide has something new, so it still starts at 0.
    assert.deepEqual(slideStartOffsets([help, ppl], () => 0.99), { help: 0, people: 1 });
    assert.deepEqual(slideStartOffsets([help, ppl], () => 0), { help: 0, people: 0 });
    // The offset shifts where the rotation starts; it still goes through everyone.
    assert.deepEqual([0, 1, 2].map((pass) => slidePick(ppl, pass + 1).name), ["Member p2", "Member p1", "Member p2"]);
  });

  test("[AC:3c6da9e8:ac_4] rotation pauses while hovered, focused or off screen", () => {
    const base = { slideCount: 3, reducedMotion: false, hovered: false, focused: false, onScreen: true };
    assert.equal(carouselRotates(base), true);
    assert.equal(carouselRotates({ ...base, hovered: true }), false);
    assert.equal(carouselRotates({ ...base, focused: true }), false);
    assert.equal(carouselRotates({ ...base, onScreen: false }), false);
  });

  test("[AC:3c6da9e8:ac_5] reduced motion or a single category: one static slide", () => {
    const base = { slideCount: 3, reducedMotion: false, hovered: false, focused: false, onScreen: true };
    assert.equal(carouselRotates({ ...base, reducedMotion: true }), false);
    assert.equal(carouselRotates({ ...base, slideCount: 1 }), false);
    assert.equal(nextSlideIndex(0, 1), 0);
    assert.equal(nextSlideIndex(0, 0), 0);
  });

  test("[AC:3c6da9e8:ac_6] one chip per slide, in slide order; new kinds count new items, others count everything", () => {
    const rails = allRails();
    const seen = everythingSeen(rails);
    seen.delete(seenItemKey("help", "h2"));
    const content = summaryContent(rails, spotlightNewItems(rails, seen));
    const chips = summaryChips({ ...content, counts: spotlightNewCounts(rails, seen) });
    assert.deepEqual(chips.map((chip) => chip.kind), content.slides.map((slide) => slide.kind));
    assert.deepEqual(chips.map((chip) => chip.label), ["1 need help", "1 waiting", "2 share your interests", "1 new"]);
  });

  test("a slide or chip opens the Spotlight pane unfiltered (All), so the member explores from the top", () => {
    const chips = summaryChips({ ...summaryContent(allRails(), []), counts: counts(0, 0, 0, 0) });
    assert.equal(chips.length, 4);
    assert.ok(chips.every((chip) => chip.href === "/whats-new?view=spotlight"));
  });

  test("except Mentors available: its slide and chip open the pane on the Mentors section", () => {
    assert.equal(summaryOpenKind("mentors"), "mentors");
    for (const kind of ["help", "unanswered", "people", "new-members"] as const) assert.equal(summaryOpenKind(kind), undefined);
    const [chip] = summaryChips({
      slides: [{ kind: "mentors", eyebrow: "Mentors available", name: "A", avatarUrl: null, title: null, href: "#", isNew: false, more: [] }],
      counts: { help: 0, unanswered: 0, people: 0, mentors: 0, "new-members": 0, total: 0 },
      totals: { help: 0, unanswered: 0, people: 0, mentors: 3, "new-members": 0 },
    });
    assert.equal(chip.href, "/whats-new?view=spotlight&rail=mentors");
  });

  test("[AC:3c6da9e8:ac_14] the × hides the row for 3 days, or until something new arrives", () => {
    const now = new Date("2026-12-16T12:00:00Z");
    const daysAgo = (days: number) => new Date(now.getTime() - days * 24 * 60 * 60 * 1000);
    const key = "spotlight-summary:1-0-0-0-abc";
    const quietKey = "spotlight-summary:0-0-0-0-zzz";
    // Dismissed these exact new items 2 days ago: still hidden.
    assert.equal(summaryDismissed(key, 1, [{ cardKey: key, updatedAt: daysAgo(2) }], now), true);
    // 4 days ago: back.
    assert.equal(summaryDismissed(key, 1, [{ cardKey: key, updatedAt: daysAgo(4) }], now), false);
    assert.equal(SUMMARY_DISMISS_DAYS, 3);
    // Something new since (a different key): back at once.
    assert.equal(summaryDismissed("spotlight-summary:2-0-0-0-def", 2, [{ cardKey: key, updatedAt: daysAgo(1) }], now), false);
    // Nothing new now (e.g. the pane was opened after dismissing): any recent dismissal holds.
    assert.equal(summaryDismissed(quietKey, 0, [{ cardKey: key, updatedAt: daysAgo(1) }], now), true);
    assert.equal(summaryDismissed(quietKey, 0, [{ cardKey: key, updatedAt: daysAgo(5) }], now), false);
    // Other cards' states never count.
    assert.equal(summaryDismissed(quietKey, 0, [{ cardKey: "launch:help-buttons", updatedAt: daysAgo(1) }], now), false);
    assert.equal(showSpotlightSummary(summary({ dismissed: true })), false);
  });

  test("[AC:3c6da9e8:ac_15] with nothing in any category, the summary is empty and the row still shows (the add-interests slide)", () => {
    const content = summaryContent([], []);
    assert.deepEqual(content, { slides: [], totals: { help: 0, unanswered: 0, people: 0, mentors: 0, "new-members": 0 }, empty: true });
    assert.equal(showSpotlightSummary(summary({ counts: counts(0, 0, 0, 0), ...content })), true);
    assert.equal(ADD_INTERESTS_HREF, "/profile#interest-areas");
  });

  test("[AC:3c6da9e8:ac_16] no row during a search or with a type filter", () => {
    assert.equal(summaryRowAllowed(undefined, undefined), true);
    assert.equal(summaryRowAllowed("fishing", undefined), false);
    assert.equal(summaryRowAllowed(undefined, "event"), false);
    assert.equal(summaryRowAllowed(undefined, "help"), false);
  });

  test("[AC:3c6da9e8:ac_18] error case: an item with no author shows as \"A member\" with no photo, and keeps its slide", () => {
    const rail: SpotlightCard = { ...card("help", "help:x", 0), eyebrow: "Can you help?", items: [{ id: "h9", title: "Orphan question", href: "/forums/f/h9" }] };
    const [slide] = summaryContent([rail], []).slides;
    assert.equal(slide.name, "A member");
    assert.equal(slide.avatarUrl, null);
    assert.equal(slide.title, "Orphan question");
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
  });

  test("[AC:3c6da9e8:ac_17] [AC:c2a563ab:ac_7] error case: a summary that couldn't load means no row", () => {
    assert.equal(showSpotlightSummary(null), false);
    assert.equal(showSpotlightSummary(undefined), false);
  });
});

describe("discovery window (1.17; 60 days since 1.21)", () => {
  const now = Date.UTC(2026, 11, 14);
  const day = 24 * 60 * 60 * 1000;
  const aged = (...days: number[]) => days.map((d, i) => ({ id: `i${i}`, at: now - d * day }));

  test("[AC:97d75ab4:ac_1] [AC:3757c5db:ac_1] fewer than 10 inside 60 days: older items fill up to 10, newest first", () => {
    assert.equal(DISCOVERY_WINDOW_DAYS, 60);
    const items = aged(1, 3, 20, 40, 61, 90, 120, 150, 200, 250, 300, 400);
    assert.deepEqual(withinDiscoveryWindow(items, now).map((i) => i.id), items.slice(0, DISCOVERY_MIN_ITEMS).map((i) => i.id));
    assert.deepEqual(withinDiscoveryWindow(aged(100), now).length, 1, "a single old item still shows");
    assert.deepEqual(withinDiscoveryWindow([], now), []);
  });

  test("[AC:3757c5db:ac_1] 10 or more inside 60 days: all of them and nothing older", () => {
    const recent = aged(0, 1, 2, 3, 4, 5, 10, 20, 30, 40, 50, 59.9);
    const items = [...recent, ...aged(61, 90)];
    assert.equal(withinDiscoveryWindow(items, now).length, recent.length);
    // What 1.17's 14 days dropped now stays.
    assert.equal(withinDiscoveryWindow(aged(0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 15, 30), now).length, 12);
    assert.equal(withinDiscoveryWindow(aged(0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 61), now).length, 10);
  });
});

describe("Spotlight questions: Show more in place (1.21)", () => {
  const questions = (count: number): SpotlightCard => ({
    key: "unanswered:q0",
    kind: "unanswered",
    eyebrow: "Waiting to hear from you",
    title: `${count} questions haven't had a reply yet.`,
    items: Array.from({ length: count }, (_, i) => ({ id: `q${i}`, title: `Q${i}`, href: `/forums/f/q${i}` })),
  });

  test("[AC:3757c5db:ac_4] the first 12 show; with more, the last row offers the rest in place, up to 50", () => {
    assert.equal(RAIL_MAX_ITEMS, 12);
    assert.equal(RAIL_UNANSWERED_MAX_ITEMS, 50);
    const card = questions(23);
    assert.deepEqual(railOnScreen(card).items.map((item) => item.id), card.items.slice(0, 12).map((item) => item.id));
    assert.deepEqual(railFooter(card), { kind: "more", label: "Show 11 more questions", count: 11 });
    assert.equal(railOnScreen(card, true).items.length, 23, "Show more reveals every question sent");
    assert.equal(railFooter(questions(13))?.label, "Show 1 more question");
  });

  test("[AC:3757c5db:ac_5] with every question on screen the last row says so and offers to ask one; never Browse forums", () => {
    const done = { kind: "done", label: "That's all for now", actionLabel: "Ask your own question", href: "/post/new" };
    assert.deepEqual(railFooter(questions(12)), done);
    assert.deepEqual(railFooter(questions(3)), done);
    assert.deepEqual(railFooter(questions(23), true), done, "after Show more");
    assert.equal(ASK_QUESTION_HREF, "/post/new");
    // The help rail keeps its See all link.
    const help: SpotlightCard = { ...card("help", "help:x", 3), seeAll: { label: "See all help requests", href: "/whats-new?type=help" } };
    assert.deepEqual(railFooter(help), { kind: "link", label: "See all help requests", href: "/whats-new?type=help" });
  });

  test("[AC:3757c5db:ac_6] only each rail's first 12 count as new; the rest count once Show more puts them on screen", () => {
    const rails = [questions(20)];
    const counts = spotlightNewCounts(rails, new Set());
    assert.equal(counts.unanswered, 12);
    // Seen the first 12: nothing new, though 8 more exist past Show more.
    const firstTwelve = new Set(railItemRefs([railOnScreen(rails[0])]).map((ref) => seenItemKey(ref.kind, ref.id)));
    assert.equal(spotlightNewCounts(rails, firstTwelve).total, 0);
    // What Show more records: exactly the revealed 8.
    assert.deepEqual(
      railItemRefs(rails).slice(RAIL_MAX_ITEMS).map((ref) => ref.id),
      ["q12", "q13", "q14", "q15", "q16", "q17", "q18", "q19"],
    );
  });

  test("[AC:3757c5db:ac_7] error case: with nothing unanswered there is no section and no pill", () => {
    const rails = spotlightRails([card("help", "help:x", 2), { ...questions(0) }, card("people", "people:x", 0)]);
    assert.deepEqual(rails.map((rail) => rail.kind), ["help"]);
    assert.deepEqual(railFilterPills(rails, null), [], "one section left: no pill row");
    assert.deepEqual(
      railFilterPills(spotlightRails([card("help", "help:x", 2), card("new-members", "new-members:x", 1), questions(0)]), null).map((pill) => pill.kind),
      [null, "help", "new-members"],
    );
  });
});

describe("Waiting to hear from you: up to 2 other people (1.22)", () => {
  const now = Date.UTC(2026, 11, 14);
  const day = 24 * 60 * 60 * 1000;
  const item = (id: string, days: number, inField: boolean, others: number) => ({ id, at: now - days * day, inField, others });

  test("[AC:cc00e2e2:ac_4] threads nobody else has posted in come first, then 1–2 other people; each group field first, newest first", () => {
    assert.equal(MAX_OTHER_PARTICIPANTS, 2);
    const ordered = waitingFirst(
      [item("two-field", 1, true, 2), item("none-other", 3, false, 0), item("one-other", 2, false, 1), item("none-field", 5, true, 0), item("none-field-new", 1, true, 0)],
      now,
    ).map((i) => i.id);
    assert.deepEqual(ordered, ["none-field-new", "none-field", "none-other", "two-field", "one-other"]);
    // Each group keeps its own 60-day window, topped up to 10.
    const busy = [...Array.from({ length: 10 }, (_, i) => item(`n${i}`, i, false, 0)), item("n-old", 70, false, 0), item("r-old", 70, false, 1)];
    const ids = waitingFirst(busy, now).map((i) => i.id);
    assert.ok(!ids.includes("n-old"), "a busy group keeps to its window");
    assert.equal(ids.at(-1), "r-old", "a quiet group fills in with older threads");
  });

  test("[AC:cc00e2e2:ac_5] the line says conversations are waiting for a reply, and the summary chip says waiting", () => {
    assert.equal(unansweredRailTitle(1, 1), "This conversation in your field is waiting for a reply.");
    assert.equal(unansweredRailTitle(1, 0), "This conversation is waiting for a reply.");
    assert.equal(unansweredRailTitle(5, 5), "5 conversations in your field are waiting for a reply.");
    assert.equal(unansweredRailTitle(5, 0), "5 conversations are waiting for a reply.");
    assert.equal(unansweredRailTitle(5, 2), "5 conversations are waiting for a reply, 2 in your field.");
    const chips = summaryChips({
      slides: [{ kind: "unanswered", eyebrow: "Waiting to hear from you", name: "A", avatarUrl: null, title: "Q", href: "#", isNew: true, more: [] }],
      counts: { help: 0, unanswered: 3, people: 0, mentors: 0, "new-members": 0, total: 3 },
      totals: { help: 0, unanswered: 7, people: 0, mentors: 0, "new-members": 0 },
    });
    assert.equal(chips[0].label, "3 waiting");
  });

  test("[AC:cc00e2e2:ac_8] error case: with nothing waiting there is no section and no pill", () => {
    const rails = spotlightRails([card("help", "help:x", 2), card("unanswered", "unanswered:x", 0)]);
    assert.deepEqual(rails.map((rail) => rail.kind), ["help"]);
    assert.deepEqual(railFilterPills(rails, null), []);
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
    assert.equal(unansweredRailTitle(1, 0), "This conversation is waiting for a reply.");
  });

  test("[AC:c582f42e:ac_3] each group keeps its own window (60 days since 1.21), topped up to 10", () => {
    // 10 recent in-field items: the old in-field one drops; the others group has 1 recent so its old ones fill in.
    const inField = [...Array.from({ length: 10 }, (_, i) => item(`f${i}`, i, true)), item("f-old", 70, true)];
    const others = [item("o-recent", 1, false), item("o-old1", 80, false), item("o-old2", 90, false)];
    const ids = fieldFirst([...others, ...inField], now).map((i) => i.id);
    assert.ok(!ids.includes("f-old"), "a busy group keeps to its window");
    assert.deepEqual(ids.slice(10), ["o-recent", "o-old1", "o-old2"], "a quiet group fills in with older items");
  });

  test("[AC:c582f42e:ac_1] rail titles only say 'in your field' about items that are", () => {
    assert.equal(helpRailTitle(3, 3), "3 members in your field could use a hand. Can you help one of them?");
    assert.equal(helpRailTitle(5, 2), "5 members could use a hand, 2 in your field. Can you help one of them?");
    assert.equal(helpRailTitle(1, 1), "Someone in your field could use a hand. Do you know the answer?");
    assert.equal(unansweredRailTitle(4, 1), "4 conversations are waiting for a reply, 1 in your field.");
    assert.equal(unansweredRailTitle(2, 2), "2 conversations in your field are waiting for a reply.");
  });
});

describe("Spotlight filter pills (1.19)", () => {
  const headed = (kind: SpotlightCardKind, eyebrow: string): SpotlightCard => ({ ...card(kind, `${kind}:k`), eyebrow });
  const allFour = [
    headed("help", "Can you help?"),
    headed("unanswered", "Waiting to hear from you"),
    headed("people", "Start a conversation"),
    headed("new-members", "Greet new members"),
  ];
  const newCounts = (help: number, unanswered: number, people: number, newMembers: number): SpotlightNewCounts => ({
    help,
    unanswered,
    people,
    mentors: 0,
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
        ["new-members", "Greet new members"],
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
    assert.equal(spotlightHref("unanswered"), "/whats-new?view=spotlight&rail=unanswered");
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

describe("Spotlight: addressed to the member reading it", () => {
  test("section headings carry the reader's first name; help is reworded so it doesn't echo its bubbles", () => {
    assert.equal(personalHeading("help", "Can you help?", "Sara"), "Sara, members need your help", "not an echo of the bubbles' \"Can you help?\"");
    assert.equal(personalHeading("unanswered", "Waiting to hear from you", "Sara"), "Waiting to hear from you, Sara");
    assert.equal(personalHeading("people", "Start a conversation", "Sara"), "Start a conversation, Sara");
    assert.equal(personalHeading("new-members", "Greet new members", "Sara"), "Greet new members, Sara");
    assert.equal(personalHeading("people", "Anyone here?", "Sara"), "Anyone here, Sara?", "a heading's own question mark stays at the end");
    assert.equal(personalHeading("help", "Can you help?", null), "Can you help?", "no name: the plain heading");
    assert.equal(firstNameOf("  Sara Ahmed "), "Sara");
    assert.equal(firstNameOf("   "), null);
    assert.equal(firstNameOf(null), null);
  });

  test("a people bubble names one or two shared things, counts three or more, and says 'like' only for interests", () => {
    const p = (sharedInterests: string[], sharedExpertise: string[] = []) => ({ sharedInterests, sharedExpertise });
    assert.equal(personBubbleLine("people", p(["Healthcare"])), "We both like Healthcare!");
    assert.equal(personBubbleLine("people", p(["Healthcare", "Law"])), "We both like Healthcare and Law!");
    assert.equal(personBubbleLine("people", p([], ["Surgery"])), "We're both into Surgery!");
    assert.equal(personBubbleLine("people", p(["Healthcare"], ["Surgery"])), "We're both into Healthcare and Surgery!", "interests first, as the pills are ordered");
    assert.equal(personBubbleLine("people", p(["Healthcare", "Law"], ["Surgery", "Research"])), "We have 4 things in common!");
    assert.equal(personBubbleLine("people", p([])), "We like the same things!", "nothing shared: the plain line");
    assert.equal(personBubbleLine("new-members", p(["Healthcare"])), "Hi, I just joined! We both like Healthcare.");
    assert.equal(personBubbleLine("new-members", p([])), "Hi, I just joined!");
  });

  test("the feed row's people slides carry each person's own line; question slides keep the section's", () => {
    const rail: SpotlightCard = {
      ...card("people", "people:x", 0),
      eyebrow: "Start a conversation",
      people: [
        { id: "p1", name: "One", avatarUrl: null, location: null, sharedInterests: ["Law"], sharedExpertise: [], openTo: [], profileHref: "/members/p1" },
        { id: "p2", name: "Two", avatarUrl: null, location: null, sharedInterests: ["Law", "Art", "Tech"], sharedExpertise: [], openTo: [], profileHref: "/members/p2" },
      ],
    };
    const [slide] = summaryContent([rail], []).slides;
    assert.deepEqual([0, 1].map((pass) => slidePick(slide, pass).line), ["We both like Law!", "We have 3 things in common!"]);
    const [help] = summaryContent([{ ...card("help", "help:x", 0), eyebrow: "Can you help?", items: [{ id: "h1", title: "Q", href: "/f/h1" }] }], []).slides;
    assert.equal(slidePick(help, 0).line, undefined);
  });
});

describe("Spotlight: Mentors available", () => {
  test("mentors say they're happy to mentor, then what they share", () => {
    const p = (sharedInterests: string[], sharedExpertise: string[] = []) => ({ sharedInterests, sharedExpertise });
    assert.equal(personBubbleLine("mentors", p([])), "I'm happy to mentor!");
    assert.equal(personBubbleLine("mentors", p(["Healthcare"])), "I'm happy to mentor! We both like Healthcare.");
    assert.equal(personBubbleLine("mentors", p(["Law", "Art", "Tech"])), "I'm happy to mentor! We have 3 things in common.");
  });

  test("the action is Ask about mentoring, and it sends the mentoring template", () => {
    assert.equal(helloLabel("mentors"), "Ask about mentoring");
    assert.equal(helloLabel("people"), "Send a hello");
    assert.deepEqual(introductionMessage({ senderName: "Sara Ahmed", recipientName: "Omar Khan", shared: [], mentoring: true }), {
      subject: "Mentoring",
      body: "Hi Omar, I'm Sara Ahmed. I saw you're open to mentoring. Would you be up for a chat about it?",
    });
    assert.match(
      introductionMessage({ senderName: "Sara", recipientName: "Omar", shared: ["Law", "Healthcare"], mentoring: true }).body,
      /open to mentoring and that we share an interest in Law and Healthcare\./,
    );
  });

  test("the feed row's chip counts mentors, and the dismiss key only changes shape when mentors are new", () => {
    const chips = summaryChips({
      slides: [{ kind: "mentors", eyebrow: "Mentors available", name: "A", avatarUrl: null, title: null, href: "#", isNew: false, more: [] }],
      counts: { help: 0, unanswered: 0, people: 0, mentors: 0, "new-members": 0, total: 0 },
      totals: { help: 0, unanswered: 0, people: 0, mentors: 1, "new-members": 0 },
    });
    assert.equal(chips[0].label, "1 mentor");
    const zero = { help: 1, unanswered: 0, people: 0, mentors: 0, "new-members": 0, total: 1 };
    assert.match(summaryKey(zero, []), /^spotlight-summary:1-0-0-0-[0-9a-z]+$/, "same shape as before the mentors rail");
    assert.match(summaryKey({ ...zero, mentors: 2, total: 3 }, []), /^spotlight-summary:1-0-0-0-m2-[0-9a-z]+$/);
  });

  test("#mentors and ?rail=mentors open the pane at Mentors available", () => {
    assert.equal(railFromHash("#mentors"), "mentors");
    assert.equal(spotlightHref("mentors"), "/whats-new?view=spotlight&rail=mentors");
  });
});

