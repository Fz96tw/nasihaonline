// Nasiha Wrap discovery (PRD §4.21): which wrap the dashboard card and What's
// New row point at, what All My Activity lists, failure handling and the
// analytics payload. Pure: loads lib/wrap.ts and lib/analytics.ts directly.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import {
  assertCardResettable,
  isDismissalActive,
  loadWrapPromptOrNone,
  selectWrapPrompt,
  personalizeCard,
  personalizeCardText,
  wrapCardText,
  wrapCardKey,
  wrapsForActivity,
  type WrapPromptCandidate,
  type WrapStatusValue,
} from "./wrap.ts";
import { WRAP_EVENTS, trackWrap } from "./analytics.ts";
import { engagementCardActionSchema } from "./validation/engagement-cards.ts";
import { wrapActionSchema, wrapFieldsSchema } from "./validation/wrap.ts";

const FIELDS = { title: "Your 2026 on NASIHA", activityStart: "2026-01-01", activityEnd: "2026-12-31", showStart: "2026-12-26", showEnd: "2027-01-31" };

const NOW = new Date("2026-12-28T12:00:00Z");
const day = (iso: string) => new Date(`${iso}T00:00:00Z`);
const member = { id: "m1", role: "member", suspended: false };
const admin = { id: "a1", role: "admin", suspended: false };
const none = new Set<string>();

function wrap(id: string, status: WrapStatusValue, overrides: Partial<WrapPromptCandidate> = {}): WrapPromptCandidate {
  return { id, title: `Wrap ${id}`, status, showStart: day("2026-12-26"), showEnd: day("2027-02-01"), isPilotMember: false, ...overrides };
}

describe("Nasiha Wrap: which wrap the card shows", () => {
  test("[AC:cd2f6f71:ac_1] a Live wrap inside its show window is shown to every member, linking to it", () => {
    assert.deepEqual(selectWrapPrompt(member, [wrap("w1", "live")], none, NOW), { wrapId: "w1", title: "Wrap w1", card: { greeting: "Hello {name}!", body: "{title} is ready.", signoff: null }, phase: "live" });
    assert.equal(selectWrapPrompt(member, [wrap("w1", "live", { showStart: day("2027-01-05") })], none, NOW), null, "not before the window opens");
    assert.equal(selectWrapPrompt(member, [wrap("w1", "draft")], none, NOW), null);
    assert.equal(selectWrapPrompt(null, [wrap("w1", "live")], none, NOW), null);
  });

  test("[AC:cd2f6f71:ac_2] a Pilot's card is shown only to its pilot members (admins only if they're on the list); a live wrap comes first", () => {
    assert.equal(selectWrapPrompt(member, [wrap("p1", "pilot", { isPilotMember: true })], none, NOW)?.phase, "pilot");
    assert.equal(selectWrapPrompt(member, [wrap("p1", "pilot")], none, NOW), null);
    assert.equal(selectWrapPrompt(admin, [wrap("p1", "pilot")], none, NOW), null, "an admin not on the pilot list gets no card");
    assert.equal(selectWrapPrompt(admin, [wrap("p1", "pilot", { isPilotMember: true })], none, NOW)?.wrapId, "p1", "an admin on the list does");
    assert.equal(selectWrapPrompt(admin, [wrap("p1", "pilot"), wrap("w1", "live")], none, NOW)?.wrapId, "w1");
    assert.equal(selectWrapPrompt(admin, [wrap("d1", "draft")], none, NOW), null, "admins don't get a card for drafts");
  });

  test("[AC:cd2f6f71:ac_4] a dismissal is stored per wrap, holds after a pilot launches, and leaves the next wrap fresh", () => {
    const key = wrapCardKey("w1");
    assert.equal(key, "wrap:w1");
    assert.ok(engagementCardActionSchema.safeParse({ cardKey: wrapCardKey("cmj1abc2d0000xyz"), action: "opted_out" }).success, "accepted by /api/me/engagement-cards");
    const dismissed = new Set([key]);
    assert.equal(selectWrapPrompt(member, [wrap("w1", "pilot", { isPilotMember: true })], dismissed, NOW), null);
    assert.equal(selectWrapPrompt(member, [wrap("w1", "live")], dismissed, NOW), null, "the pilot dismissal holds after launch");
    assert.equal(selectWrapPrompt(member, [wrap("w2", "live")], dismissed, NOW)?.wrapId, "w2", "a later wrap gets a fresh card");
  });

  test("[AC:cd2f6f71:ac_5] once a wrap ends the card is gone, and the wrap is listed in All My Activity", () => {
    const passed = wrap("w1", "live", { showEnd: day("2026-12-27") });
    const endedNow = wrap("w2", "ended", { showEnd: day("2026-12-28") });
    assert.equal(selectWrapPrompt(member, [passed, endedNow], none, NOW), null);
    assert.deepEqual(
      wrapsForActivity(member, [passed, endedNow, wrap("w3", "live")], NOW).map((w) => w.id),
      ["w1", "w2", "w3"],
    );
    assert.deepEqual(wrapsForActivity(member, [wrap("s1", "live", { showStart: day("2027-01-05") }), wrap("p1", "pilot", { isPilotMember: true })], NOW), [], "not scheduled or pilot wraps");
  });

  test("[AC:cd2f6f71:ac_6] a withdrawn wrap shows nowhere, not even for admins", () => {
    for (const viewer of [member, admin]) {
      assert.equal(selectWrapPrompt(viewer, [wrap("w1", "withdrawn", { isPilotMember: true })], none, NOW), null);
      assert.deepEqual(wrapsForActivity(viewer, [wrap("w1", "withdrawn")], NOW), []);
    }
  });

  test("[AC:cd2f6f71:ac_7] if loading the card fails there's simply no card", async () => {
    const logged: string[] = [];
    const result = await loadWrapPromptOrNone(
      () => Promise.reject(new Error("db down")),
      (message) => logged.push(message),
    );
    assert.equal(result, null);
    assert.equal(logged.length, 1);
    const ok = { wrapId: "w1", title: "T", card: { greeting: "Hi", body: "T is ready.", signoff: null }, phase: "live" as const };
    assert.deepEqual(await loadWrapPromptOrNone(async () => ok), ok);
  });
});

describe("Nasiha Wrap: card text", () => {
  test("[AC:cd2f6f71:ac_1] the card has a greeting, a body and an optional sign-off, with defaults and {name} / {title} filled per member", () => {
    assert.deepEqual(wrapCardText({}), { greeting: "Hello {name}!", body: "{title} is ready.", signoff: null });
    assert.deepEqual(wrapCardText({ cardGreeting: "  ", cardBody: "", cardSignoff: "  " }), { greeting: "Hello {name}!", body: "{title} is ready.", signoff: null }, "blank means the default, and no sign-off");
    const custom = wrapCardText({
      cardGreeting: "Hello {name}!",
      cardBody: "What a year it has been. From shared knowledge to meaningful connections, you've been part of something bigger.",
      cardSignoff: "— The NASIHA team",
    });
    assert.deepEqual(personalizeCard(custom, "Nadeem Haider", "Your 2026 on NASIHA"), {
      greeting: "Hello Nadeem!",
      body: "What a year it has been. From shared knowledge to meaningful connections, you've been part of something bigger.",
      signoff: "— The NASIHA team",
    });
    assert.deepEqual(personalizeCard(wrapCardText({}), null, "Your 2026 on NASIHA"), {
      greeting: "Hello there!",
      body: "Your 2026 on NASIHA is ready.",
      signoff: null,
    });
    assert.equal(personalizeCardText("{name}, {name}! {title}", "Sara", "T"), "Sara, Sara! T");
    assert.equal(selectWrapPrompt(member, [wrap("w1", "live", { cardGreeting: "Hi {name}" })], none, NOW)?.card.greeting, "Hi {name}");

    const parsed = wrapFieldsSchema.parse({ ...FIELDS, cardGreeting: "  Hello  ", cardBody: "", cardSignoff: "Bye" });
    assert.equal(parsed.cardGreeting, "Hello");
    assert.equal(parsed.cardBody, null);
    assert.equal(parsed.cardSignoff, "Bye");
    assert.equal(wrapFieldsSchema.safeParse({ ...FIELDS, cardGreeting: "x".repeat(61) }).success, false);
    assert.equal(wrapFieldsSchema.safeParse({ ...FIELDS, cardBody: "x".repeat(280) }).success, true);
    assert.equal(wrapFieldsSchema.safeParse({ ...FIELDS, cardBody: "x".repeat(281) }).success, false);
    assert.equal(wrapFieldsSchema.safeParse({ ...FIELDS, cardSignoff: "x".repeat(61) }).success, false);
  });
});

describe("Nasiha Wrap: show the card again", () => {
  test("[AC:cd2f6f71:ac_4] an admin reset brings back dismissed cards; a dismissal after the reset still hides it", () => {
    const reset = new Date("2026-12-28T10:00:00Z");
    assert.equal(isDismissalActive(new Date("2026-12-27T10:00:00Z"), null), true, "no reset: dismissals hold");
    assert.equal(isDismissalActive(new Date("2026-12-27T10:00:00Z"), reset), false, "dismissed before the reset: shown again");
    assert.equal(isDismissalActive(new Date("2026-12-28T11:00:00Z"), reset), true, "dismissed again after: stays hidden");

    assertCardResettable(wrap("p1", "pilot"), NOW);
    assertCardResettable(wrap("w1", "live"), NOW);
    assertCardResettable(wrap("s1", "live", { showStart: day("2027-01-05") }), NOW);
    for (const status of ["draft", "ended", "withdrawn"] as const) {
      assert.throws(() => assertCardResettable(wrap("x", status), NOW), /no card to show again/);
    }
    assert.throws(() => assertCardResettable(wrap("w1", "live", { showEnd: day("2026-12-27") }), NOW), /no card to show again/);
    assert.ok(wrapActionSchema.safeParse({ action: "reshow" }).success);
  });
});

describe("Nasiha Wrap: analytics", () => {
  test("[INV:analytics-no-personal-data] [AC:cd2f6f71:ac_8] card viewed, opened and dismissed send only the surface and phase", () => {
    const calls: { name: string; data?: Record<string, unknown> }[] = [];
    const g = globalThis as unknown as { window?: unknown };
    const previous = g.window;
    g.window = { umami: { track: (name: string, data?: Record<string, unknown>) => calls.push({ name, data }) } };
    try {
      trackWrap("card-viewed", { surface: "dashboard", phase: "live" });
      trackWrap("card-opened", { surface: "feed", phase: "pilot" });
      trackWrap("card-dismissed", { surface: "feed", phase: "live" });
    } finally {
      g.window = previous;
    }
    assert.deepEqual(calls.map((c) => c.name), ["wrap-card-viewed", "wrap-card-opened", "wrap-card-dismissed"]);
    for (const call of calls) assert.deepEqual(Object.keys(call.data ?? {}).sort(), ["phase", "surface"]);
    assert.deepEqual(WRAP_EVENTS.map((e) => e.event), ["card-viewed", "card-opened", "card-dismissed"]);
    // Without Umami loaded (dev), tracking is a no-op rather than an error.
    trackWrap("card-viewed", { surface: "dashboard", phase: "live" });
  });
});
