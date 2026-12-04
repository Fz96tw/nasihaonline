// DB-backed visibility tests for the NASIHA MCP read tools (objective 4):
// a member never sees, through MCP, a profile field, Library item or event
// they couldn't see on the web, and hours tools only ever show the caller's
// own ledger. Calls each tool's handler directly with an acting member. Run with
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
const SITE = "https://nasiha.read-tools.test";

describe("MCP read tools respect web visibility (DB-backed)", { skip }, () => {
  let db: typeof import("@/lib/db").db;
  let tools: typeof import("@/lib/mcp/tools/directory") &
    typeof import("@/lib/mcp/tools/library") &
    typeof import("@/lib/mcp/tools/events") &
    typeof import("@/lib/mcp/tools/hours");
  let runner: typeof import("@/lib/mcp/runner");
  type User = Awaited<ReturnType<typeof db.user.create>>;
  const users: Record<string, User> = {};
  const ids: Record<string, string> = {};
  const suffix = `${Date.now()}`;
  const prefix = `test_mcp_read_${suffix}`;

  const ctxFor = (user: User) => ({
    member: {
      user,
      permissions: user.role === "admin" ? ["member", "self", "steward", "admin"] : ["member", "self"],
      clientId: "client_test",
      scopes: ["profile"],
      token: "t",
      expiresAt: 0,
    },
    permittedTools: [],
    siteUrl: SITE,
  }) as never;

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const run = async (tool: { handler: (args: any, ctx: any) => Promise<{ data: any }> }, args: object, user: User) =>
    (await tool.handler(args, ctxFor(user))).data;

  const rejectsHidden = (promise: Promise<unknown>) =>
    assert.rejects(promise, (error: Error) => error instanceof runner.McpToolError && error.message === runner.NOT_VISIBLE_MESSAGE);

  before(async () => {
    ({ db } = await import("@/lib/db"));
    runner = await import("@/lib/mcp/runner");
    tools = {
      ...(await import("@/lib/mcp/tools/directory")),
      ...(await import("@/lib/mcp/tools/library")),
      ...(await import("@/lib/mcp/tools/events")),
      ...(await import("@/lib/mcp/tools/hours")),
    };

    const make = (key: string, profile: Record<string, unknown> = {}, extra: Record<string, unknown> = {}) =>
      db.user.create({
        data: {
          clerkUserId: `${prefix}_${key}`,
          email: `${prefix}_${key}@mcp.test`,
          name: `Read ${key} ${suffix}`,
          role: "member",
          tier: "active",
          profile: { create: { listInDirectory: true, titleSpecialty: `Specialty ${key}`, countryRegion: "Testland", ...profile } },
          ...extra,
        },
      });
    users.viewer = await make("viewer");
    users.author = await make("author");
    users.invitee = await make("invitee");
    users.hidden = await make("hidden", { listInDirectory: false });
    users.private = await make("private", { showSpecialtyLocation: false });
    users.admin = await make("admin", {}, { role: "admin" });

    const community = await db.community.create({ data: { name: `Read community ${suffix}`, slug: `read-community-${suffix}` } });
    const category = await db.knowledgeCategory.create({
      data: { name: `Read category ${suffix}`, slug: `read-category-${suffix}`, communityId: community.id },
    });
    const item = (title: string, visibility: "public" | "restricted", status: "published" | "pending_review" = "published") =>
      db.knowledgeItem.create({
        data: {
          title: `${title} ${suffix}`,
          description: "About it",
          body: "<p>Body <strong>text</strong></p>",
          contentType: "article",
          level: "all_levels",
          contributorId: users.author.id,
          visibility,
          status,
          licenseConsented: true,
          publishedAt: status === "published" ? new Date() : null,
          categories: { create: [{ categoryId: category.id }] },
          communities: { create: [{ communityId: community.id }] },
          invitees: visibility === "restricted" ? { create: [{ userId: users.invitee.id }] } : undefined,
        },
      });
    ids.publicItem = (await item("Public item", "public")).id;
    ids.restrictedItem = (await item("Restricted item", "restricted")).id;
    ids.pendingItem = (await item("Pending item", "public", "pending_review")).id;

    const event = (title: string, extra: Record<string, unknown> = {}) =>
      db.event.create({
        data: {
          title: `${title} ${suffix}`,
          type: "roundtable",
          hostId: users.author.id,
          startsAt: new Date(Date.now() + 24 * HOUR),
          endsAt: new Date(Date.now() + 25 * HOUR),
          visibility: "community",
          open: true,
          publishedAt: new Date(),
          meetingUrl: "https://meet.example.test/secret-link",
          ...extra,
        },
      });
    ids.communityEvent = (await event("Community event")).id;
    ids.invitedEvent = (await event("Invited event", { visibility: "invited", open: false, invitees: { create: [{ userId: users.invitee.id }] } })).id;
    ids.draftEvent = (await event("Draft event", { publishedAt: null })).id;

    await db.contributionLedger.createMany({
      data: [
        { userId: users.viewer.id, type: "earned", status: "confirmed", hours: 2 },
        { userId: users.viewer.id, type: "spent", status: "confirmed", hours: -1 },
        { userId: users.viewer.id, type: "earned", status: "pending", hours: 1 },
        { userId: users.author.id, type: "earned", status: "confirmed", hours: 40 },
      ],
    });
  });

  after(async () => {
    if (!db) return;
    const userIds = Object.values(users).map((user) => user.id);
    await db.contributionLedger.deleteMany({ where: { userId: { in: userIds } } });
    await db.event.deleteMany({ where: { hostId: { in: userIds } } });
    await db.knowledgeItem.deleteMany({ where: { contributorId: { in: userIds } } });
    await db.knowledgeCategory.deleteMany({ where: { slug: `read-category-${suffix}` } });
    await db.community.deleteMany({ where: { slug: `read-community-${suffix}` } });
    await db.user.deleteMany({ where: { id: { in: userIds } } });
    const { redis } = await import("@/lib/redis");
    await redis.quit().catch(() => {});
    await db.$disconnect();
  });

  it("[INV:mcp-web-parity] [INV:mcp-no-sensitive-fields] [AC:2b187d51:ac_2] Directory: hidden members never appear; hidden specialty/location fields stay hidden", async () => {
    const all: { members: { id: string; titleSpecialty: string | null; countryRegion: string | null; url: string }[] }[] = [];
    let cursor: string | undefined;
    do {
      const pageData = await run(tools.searchMembersTool, { limit: 50, cursor }, users.viewer);
      all.push(pageData);
      cursor = pageData.nextCursor ?? undefined;
    } while (cursor);
    const members = all.flatMap((pageData) => pageData.members);
    const byId = new Map(members.map((member) => [member.id, member]));

    assert.ok(byId.has(users.author.id));
    assert.ok(!byId.has(users.hidden.id), "listInDirectory=false member must not be returned");
    assert.ok(!byId.has(users.viewer.id), "the caller isn't returned to themselves");
    assert.equal(byId.get(users.private.id)?.titleSpecialty, null);
    assert.equal(byId.get(users.private.id)?.countryRegion, null);
    assert.equal(byId.get(users.author.id)?.url, `${SITE}/members/${users.author.id}`);
    for (const member of members) assert.ok(!("email" in member) && !("avatarUrl" in member));

    await rejectsHidden(run(tools.getMemberTool, { memberId: users.hidden.id }, users.viewer));
    const privateCard = await run(tools.getMemberTool, { memberId: users.private.id }, users.viewer);
    assert.equal(privateCard.member.countryRegion, null);
  });

  it("[INV:mcp-web-parity] [INV:mcp-no-existence-leak] [AC:2b187d51:ac_2] Library: restricted items only for invitees/contributor/Stewards; pending items for nobody", async () => {
    const titles = async (user: User) =>
      new Set((await run(tools.searchLibraryTool, { limit: 50 }, user)).items.map((item: { id: string }) => item.id));

    const viewerSees = await titles(users.viewer);
    assert.ok(viewerSees.has(ids.publicItem));
    assert.ok(!viewerSees.has(ids.restrictedItem));
    assert.ok(!viewerSees.has(ids.pendingItem));
    assert.ok((await titles(users.invitee)).has(ids.restrictedItem));
    assert.ok((await titles(users.admin)).has(ids.restrictedItem));

    await rejectsHidden(run(tools.getLibraryItemTool, { itemId: ids.restrictedItem }, users.viewer));
    await rejectsHidden(run(tools.getLibraryItemTool, { itemId: ids.pendingItem }, users.author));
    const got = await run(tools.getLibraryItemTool, { itemId: ids.restrictedItem }, users.invitee);
    assert.equal(got.item.body, "Body text");
    assert.equal(got.item.url, `${SITE}/library/${ids.restrictedItem}`);
    assert.match(got.disclaimer, /educational purposes/);
  });

  it("[INV:mcp-web-parity] [INV:mcp-no-sensitive-fields] [INV:mcp-no-existence-leak] [AC:2b187d51:ac_2] Events: invited-only events only for invitees; drafts for nobody; meeting links never returned", async () => {
    const eventIds = async (user: User) => {
      const data = await run(tools.listEventsTool, { limit: 50 }, user);
      return { ids: new Set(data.events.map((event: { seriesId: string }) => event.seriesId)), raw: JSON.stringify(data) };
    };

    const viewer = await eventIds(users.viewer);
    assert.ok(viewer.ids.has(ids.communityEvent));
    assert.ok(!viewer.ids.has(ids.invitedEvent));
    assert.ok(!viewer.ids.has(ids.draftEvent));
    assert.doesNotMatch(viewer.raw, /secret-link/);
    assert.ok((await eventIds(users.invitee)).ids.has(ids.invitedEvent));

    await rejectsHidden(run(tools.getEventTool, { eventId: ids.invitedEvent }, users.viewer));
    const got = await run(tools.getEventTool, { eventId: ids.invitedEvent }, users.invitee);
    assert.equal(got.event.url, `${SITE}/calendar/${ids.invitedEvent}`);
    assert.doesNotMatch(JSON.stringify(got), /secret-link/);
  });

  it("[INV:hours-balance-is-sum] [AC:2b187d51:ac_3] hours tools only ever return the caller's own balance and ledger", async () => {
    const balance = await run(tools.hoursBalanceTool, {}, users.viewer);
    assert.equal(balance.balance, 1);
    assert.equal(balance.lifetimeEarned, 2);
    assert.equal(balance.pendingEntries, 1);

    const ledger = await run(tools.hoursLedgerTool, { limit: 50 }, users.viewer);
    assert.equal(ledger.total, 3);
    assert.ok(ledger.entries.every((entry: { hours: number }) => entry.hours !== 40));

    // There is no input that names another member.
    assert.deepEqual(Object.keys(tools.hoursLedgerTool.inputSchema.shape).sort(), ["cursor", "limit", "status"]);
    assert.deepEqual(Object.keys(tools.hoursBalanceTool.inputSchema.shape), []);
  });

  it("[AC:2b187d51:ac_4] list results are paginated and capped at 50", async () => {
    const first = await run(tools.searchMembersTool, { limit: 1 }, users.viewer);
    assert.equal(first.members.length, 1);
    assert.ok(first.nextCursor);
    assert.throws(() => tools.searchMembersTool.inputSchema.parse({ limit: 51 }));
  });
});
