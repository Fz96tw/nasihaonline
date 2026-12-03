// DB-backed integration test for What's New's events strip query
// (getWeekStripEvents). Run with
//   REFLECTION_TEST_DATABASE_URL=postgresql://…/some_scratch_db npm run test:db
// against a migrated, otherwise-disposable database (same variable and
// "scratch"/"test" name guard as the other *.db.test.ts suites).
import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";

const url = process.env.REFLECTION_TEST_DATABASE_URL;
const dbName = url ? new URL(url).pathname.slice(1) : "";
const skip = !url
  ? "set REFLECTION_TEST_DATABASE_URL to a scratch database to run"
  : !/scratch|test/i.test(dbName)
    ? `refusing to run against "${dbName}": database name must contain "scratch" or "test"`
    : false;

if (url && !skip) {
  process.env.DATABASE_URL = url;
  delete process.env.RESEND_API_KEY;
}

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const PREFIX = "Week strip test";

describe("This week events strip (DB-backed)", { skip }, () => {
  let db: typeof import("@/lib/db").db;
  let events: typeof import("@/lib/events-server");
  type User = Awaited<ReturnType<typeof db.user.create>>;
  let host: User;
  let viewer: User;
  let invitee: User;
  let coHost: User;
  let suspendedHost: User;
  let joinedCommunityId: string;
  let otherCommunityId: string;

  const member = (key: string, name: string, extra: Record<string, unknown> = {}) =>
    db.user.create({
      data: {
        clerkUserId: `test_weekstrip_${key}`,
        email: `${key}@weekstrip.test`,
        name,
        role: "member",
        tier: "active",
        profile: { create: { listInDirectory: true } },
        ...extra,
      },
    });

  const event = (title: string, data: Record<string, unknown> = {}) =>
    db.event.create({
      data: {
        title: `${PREFIX} ${title}`,
        type: "roundtable",
        hostId: host.id,
        startsAt: new Date(Date.now() + DAY),
        endsAt: new Date(Date.now() + DAY + HOUR),
        visibility: "community",
        open: true,
        publishedAt: new Date(),
        ...data,
      },
    });

  const titlesFor = async (userId: string, communityIds?: string[]) =>
    (await events.getWeekStripEvents(userId, communityIds)).map((e) => e.title.slice(PREFIX.length + 1));

  const cleanup = async () => {
    await db.event.deleteMany({ where: { title: { startsWith: PREFIX } } });
    await db.user.deleteMany({ where: { clerkUserId: { startsWith: "test_weekstrip_" } } });
    await db.community.deleteMany({ where: { slug: { startsWith: "weekstrip-test-" } } });
  };

  before(async () => {
    ({ db } = await import("@/lib/db"));
    events = await import("@/lib/events-server");
    await cleanup();

    joinedCommunityId = (await db.community.create({ data: { name: "Weekstrip Joined", slug: "weekstrip-test-joined" } })).id;
    otherCommunityId = (await db.community.create({ data: { name: "Weekstrip Other", slug: "weekstrip-test-other" } })).id;

    host = await member("host", "Hana Host");
    viewer = await member("viewer", "Vera Viewer");
    invitee = await member("invitee", "Ian Invitee");
    coHost = await member("cohost", "Cora Cohost");
    suspendedHost = await member("suspended", "Sam Suspended", { suspended: true });
    await db.profileCommunity.create({
      data: { profile: { connect: { userId: viewer.id } }, community: { connect: { id: joinedCommunityId } } },
    });

    await event("upcoming public", { heroImageUrl: "events/hero/week-strip-test.jpg" });
    await event("earlier public, already over", {
      startsAt: new Date(Date.now() - 2 * DAY),
      endsAt: new Date(Date.now() - 2 * DAY + HOUR),
    });
    await event("later this season", { startsAt: new Date(Date.now() + 20 * DAY), endsAt: null });
    await event("in about four months", { startsAt: new Date(Date.now() + 120 * DAY), endsAt: null });
    await event("too far ahead", { startsAt: new Date(Date.now() + 200 * DAY), endsAt: null });
    await event("draft", { publishedAt: null });
    await event("cancelled", { cancelledAt: new Date() });
    await event("by suspended host", { hostId: suspendedHost.id });
    await event("restricted", {
      visibility: "invited",
      open: false,
      invitees: { create: [{ userId: invitee.id }] },
      coHosts: { create: [{ userId: coHost.id }] },
    });
    await event("tagged joined community", { communities: { create: [{ communityId: joinedCommunityId }] } });
    await event("tagged other community", { communities: { create: [{ communityId: otherCommunityId }] } });
    await event("daily series", {
      startsAt: new Date(Date.now() - 30 * DAY),
      endsAt: new Date(Date.now() - 30 * DAY + HOUR),
      recurrence: { create: { frequency: "daily", interval: 1 } },
    });
  });

  after(async () => {
    await cleanup();
  });

  it("[AC:9870a852:ac_1] returns visible occurrences near now in start-time order, with event links", async () => {
    const strip = await events.getWeekStripEvents(viewer.id);
    const starts = strip.map((e) => new Date(e.startsAt).getTime());
    assert.deepEqual(starts, [...starts].sort((a, b) => a - b));
    const upcoming = strip.find((e) => e.title === `${PREFIX} upcoming public`);
    assert.ok(upcoming);
    assert.equal(upcoming.href, `/calendar/${upcoming.id}`);
    // [AC:077cd202:ac_1] the banner is passed through as the chip's background image.
    assert.equal(upcoming.imageUrl, "/api/events/hero/events/hero/week-strip-test.jpg");
    // [AC:077cd202:ac_3] events without a banner get no fallback image.
    assert.equal(strip.find((e) => e.title === `${PREFIX} earlier public, already over`)?.imageUrl, null);
    assert.ok(!(await titlesFor(viewer.id)).includes("too far ahead"));
  });

  it("includes upcoming events after this week, up to the strip's horizon", async () => {
    const titles = await titlesFor(viewer.id);
    assert.ok(titles.includes("later this season"));
    assert.ok(titles.includes("in about four months"));
    assert.ok(!titles.includes("too far ahead"));
  });

  it("[AC:9870a852:ac_2] keeps events from earlier in the window that are already over", async () => {
    const titles = await titlesFor(viewer.id);
    assert.ok(titles.includes("earlier public, already over"));
  });

  it("[AC:9870a852:ac_3] hides drafts, cancelled, suspended-host, restricted and other-community events", async () => {
    const titles = await titlesFor(viewer.id);
    for (const hidden of ["draft", "cancelled", "by suspended host", "restricted", "tagged other community"]) {
      assert.ok(!titles.includes(hidden), `${hidden} should be hidden`);
    }
    assert.ok(titles.includes("tagged joined community"));
    // Restricted: visible to its host, co-host and invitee.
    for (const user of [host, coHost, invitee]) {
      assert.ok((await titlesFor(user.id)).includes("restricted"), `restricted should show for ${user.name}`);
    }
    // "Show only my communities" narrows to the member's tagged communities.
    const narrowed = await titlesFor(viewer.id, [joinedCommunityId]);
    assert.deepEqual(narrowed.filter((t) => t !== "daily series"), ["tagged joined community"]);
  });

  it("[AC:9870a852:ac_4] expands a recurring series into each occurrence in the window", async () => {
    const strip = await events.getWeekStripEvents(viewer.id);
    const daily = strip.filter((e) => e.title === `${PREFIX} daily series`);
    // ±8 days around now: 16 or 17 daily occurrences depending on time of
    // day, plus the one next occurrence past that window for the Upcoming tail.
    assert.ok(daily.length >= 17 && daily.length <= 18, `got ${daily.length}`);
    assert.ok(daily.every((e) => e.seriesId === daily[0].seriesId));
    assert.equal(new Set(daily.map((e) => e.id)).size, daily.length);
    assert.ok(daily.every((e) => e.href.includes("?occurrence=")));
  });
});
