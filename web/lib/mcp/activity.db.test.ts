// DB-backed test for the "what did I miss" tool (objective 5). Run with
//   REFLECTION_TEST_DATABASE_URL=postgresql://…/some_scratch_db npm run test:db
import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";

const url = process.env.REFLECTION_TEST_DATABASE_URL;
const dbName = url ? new URL(url).pathname.slice(1) : "";
const skip = !url
  ? "set REFLECTION_TEST_DATABASE_URL to a scratch database to run"
  : !/scratch|test/i.test(dbName)
    ? `refusing to run against "${dbName}": database name must contain "scratch" or "test"`
    : false;

if (url && !skip) process.env.DATABASE_URL = url;

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const SITE = "https://nasiha.activity.test";

describe("activity_whats_new (DB-backed)", { skip }, () => {
  let db: typeof import("@/lib/db").db;
  let tool: typeof import("@/lib/mcp/tools/activity").whatsNewTool;
  let McpToolError: typeof import("@/lib/mcp/runner").McpToolError;
  type User = Awaited<ReturnType<typeof db.user.create>>;
  let viewer: User;
  let other: User;
  let host: User;
  const suffix = `${Date.now()}`;
  const prefix = `test_mcp_activity_${suffix}`;
  const ids: Record<string, string> = {};

  const run = async (args: object, user: User = viewer) =>
    (
      await tool.handler(args as never, {
        member: { user, permissions: ["member", "self"], clientId: "client_test", scopes: [], token: "", expiresAt: 0 },
        permittedTools: [],
        siteUrl: SITE,
      } as never)
    ).data as {
      since: string;
      sinceSource: string;
      totalItems: number;
      groups: { key: string; total: number; shown: number; truncated: boolean; items: { title: string; url: string; unread?: boolean }[] }[];
    };

  before(async () => {
    ({ db } = await import("@/lib/db"));
    ({ whatsNewTool: tool } = await import("@/lib/mcp/tools/activity"));
    ({ McpToolError } = await import("@/lib/mcp/runner"));
    const make = (key: string) =>
      db.user.create({
        data: {
          clerkUserId: `${prefix}_${key}`,
          email: `${prefix}_${key}@mcp.test`,
          name: `Activity ${key}`,
          role: "member",
          tier: "active",
          profile: { create: { listInDirectory: true } },
        },
      });
    viewer = await make("viewer");
    other = await make("other");
    host = await make("host");

    const event = (title: string, extra: Record<string, unknown> = {}) =>
      db.event.create({
        data: {
          title: `${title} ${suffix}`,
          type: "webinar",
          hostId: host.id,
          startsAt: new Date(Date.now() + 2 * DAY),
          endsAt: new Date(Date.now() + 2 * DAY + HOUR),
          visibility: "community",
          open: true,
          publishedAt: new Date(),
          ...extra,
        },
      });
    ids.visibleEvent = (await event("Visible webinar")).id;
    ids.invitedEvent = (await event("Invited-only webinar", { visibility: "invited", open: false, invitees: { create: [{ userId: other.id }] } })).id;

    await db.notification.createMany({
      data: [
        { recipientId: viewer.id, type: "inbox_message", message: "New message from Activity host", link: "/inbox", createdAt: new Date(Date.now() - 2 * HOUR), readAt: new Date() },
        { recipientId: viewer.id, type: "meeting_request_accepted", message: "Your meeting request was accepted", link: "/inbox", createdAt: new Date(Date.now() - 1 * HOUR) },
        { recipientId: viewer.id, type: "mention", message: "You were mentioned in a thread", link: "/forums", createdAt: new Date(Date.now() - 3 * HOUR) },
        { recipientId: viewer.id, type: "mention", message: "Old mention", link: "/forums", createdAt: new Date(Date.now() - 20 * DAY) },
        { recipientId: other.id, type: "inbox_message", message: "Someone else's private message", link: "/inbox", createdAt: new Date() },
      ],
    });
  });

  after(async () => {
    if (!db) return;
    const userIds = [viewer, other, host].filter(Boolean).map((user) => user.id);
    await db.notification.deleteMany({ where: { recipientId: { in: userIds } } });
    await db.mcpCallLog.deleteMany({ where: { userId: { in: userIds } } });
    await db.event.deleteMany({ where: { hostId: { in: userIds } } });
    await db.user.deleteMany({ where: { id: { in: userIds } } });
    const { redis } = await import("@/lib/redis");
    await redis.quit().catch(() => {});
    await db.$disconnect();
  });

  it("[AC:ce60b87c:ac_1] groups linked activity since the time, limited to what the member can see", async () => {
    const data = await run({ since: new Date(Date.now() - 7 * DAY).toISOString() });
    const forYou = data.groups.find((group) => group.key === "for_you")!;
    assert.equal(forYou.total, 3, "only the viewer's own notifications inside the window");
    assert.ok(forYou.items.every((item) => item.url.startsWith(SITE)));
    assert.doesNotMatch(JSON.stringify(data), /Someone else's private message|Old mention/);

    const events = data.groups.find((group) => group.key === "event");
    const titles = (events?.items ?? []).map((item) => item.title);
    assert.ok(titles.includes(`Visible webinar ${suffix}`));
    assert.ok(!titles.includes(`Invited-only webinar ${suffix}`), "invited-only event must not leak");
    assert.ok(events!.items.every((item) => item.url.startsWith(SITE)));

    const forOther = await run({ since: new Date(Date.now() - 7 * DAY).toISOString(), types: ["event"] }, other);
    assert.ok(forOther.groups[0].items.some((item) => item.title === `Invited-only webinar ${suffix}`));
  });

  it("[AC:ce60b87c:ac_2] default since: 7 days for a first call, then the previous catch-up", async () => {
    const first = await run({ types: ["for_you"] });
    assert.equal(first.sinceSource, "default_7_days");
    assert.ok(Math.abs(new Date(first.since).getTime() - (Date.now() - 7 * DAY)) < 60_000);

    const previous = new Date(Date.now() - 90 * 60_000);
    await db.mcpCallLog.create({
      data: { userId: viewer.id, clientId: "client_test", tool: "activity_whats_new", outcome: "ok", durationMs: 5, createdAt: previous },
    });
    const second = await run({ types: ["for_you"] });
    assert.equal(second.sinceSource, "last_catch_up");
    assert.equal(second.since, previous.toISOString());
    assert.equal(second.groups[0].total, 1, "only the notification newer than the previous catch-up");
  });

  it("[AC:ce60b87c:ac_3] capped per group with totals, unread first then newest", async () => {
    const data = await run({ since: new Date(Date.now() - 7 * DAY).toISOString(), types: ["for_you"], maxPerGroup: 2 });
    const group = data.groups[0];
    assert.deepEqual({ total: group.total, shown: group.shown, truncated: group.truncated }, { total: 3, shown: 2, truncated: true });
    // Unread (accepted 1h ago, mention 3h ago) before the read inbox message (2h ago).
    assert.deepEqual(group.items.map((item) => item.unread), [true, true]);
    assert.deepEqual(group.items.map((item) => item.title), ["meeting request accepted", "mention"]);
    assert.throws(() => tool.inputSchema.parse({ maxPerGroup: 26 }));
  });

  it("rejects a future or malformed 'since' and clamps anything older than 30 days", async () => {
    await assert.rejects(run({ since: "yesterday-ish" }), McpToolError);
    await assert.rejects(run({ since: new Date(Date.now() + DAY).toISOString() }), McpToolError);
    const clamped = await run({ since: "2020-01-01T00:00:00Z", types: ["for_you"] });
    assert.ok(Date.now() - new Date(clamped.since).getTime() <= 30 * DAY + 60_000);
  });
});
