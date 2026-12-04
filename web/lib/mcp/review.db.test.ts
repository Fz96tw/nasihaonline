// DB-backed tests for the MCP peer review tools (objective 8). Run with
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

if (url && !skip) {
  process.env.DATABASE_URL = url;
  delete process.env.RESEND_API_KEY;
}

const SITE = "https://nasiha.review.test";

describe("MCP peer review tools (DB-backed)", { skip }, () => {
  let db: typeof import("@/lib/db").db;
  let review: typeof import("@/lib/mcp/tools/review");
  let runner: typeof import("@/lib/mcp/runner");
  type User = Awaited<ReturnType<typeof db.user.create>>;
  const users: Record<string, User> = {};
  const ids: Record<string, string> = {};
  const suffix = `${Date.now()}`;
  const prefix = `test_mcp_review_${suffix}`;

  const ctxFor = (user: User) =>
    ({ member: { user, permissions: ["member", "self"], clientId: "client_review_test", scopes: [], token: "", expiresAt: 0 }, permittedTools: [], siteUrl: SITE }) as never;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  type AnyTool = { handler: (args: any, ctx: any) => Promise<{ data: unknown }> };
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const call = async (tool: AnyTool, args: object, user: User) => (await tool.handler(args, ctxFor(user))).data as any;
  const hidden = (promise: Promise<unknown>) =>
    assert.rejects(promise, (error: Error) => error instanceof runner.McpToolError && /Not found or not visible/.test(error.message));

  before(async () => {
    ({ db } = await import("@/lib/db"));
    review = await import("@/lib/mcp/tools/review");
    runner = await import("@/lib/mcp/runner");
    const make = (key: string, extra: Record<string, unknown> = {}) =>
      db.user.create({
        data: {
          clerkUserId: `${prefix}_${key}`,
          email: `${prefix}_${key}@mcp.test`,
          name: `Review ${key} ${suffix}`,
          role: "member",
          tier: "active",
          profile: { create: { listInDirectory: true } },
          ...extra,
        },
      });
    users.submitter = await make("submitter");
    users.reviewer = await make("reviewer");
    users.outsider = await make("outsider");
    users.moderator = await make("moderator", { role: "moderator" });

    const item = (title: string, extra: Record<string, unknown> = {}) =>
      db.reviewItem.create({
        data: {
          title: `${title} ${suffix}`,
          description: `About ${title}`,
          contentType: "case_study",
          level: "advanced",
          submitterId: users.submitter.id,
          externalUrl: "https://docs.example.test/draft",
          deidentificationConfirmed: true,
          ...extra,
        },
      });
    ids.private = (await item("Private review", { invitees: { create: [{ userId: users.reviewer.id }] } })).id;
    ids.openCall = (await item("Open call", { seekingReviewers: true })).id;
    await db.reviewComment.create({ data: { reviewItemId: ids.private, authorId: users.reviewer.id, body: "Existing feedback on methods" } });
  });

  after(async () => {
    if (!db) return;
    const userIds = Object.values(users).map((user) => user.id);
    await db.notification.deleteMany({ where: { recipientId: { in: userIds } } });
    await db.contributionLedger.deleteMany({ where: { userId: { in: userIds } } });
    await db.contributionEvent.deleteMany({ where: { actorId: { in: userIds } } });
    await db.reviewComment.deleteMany({ where: { reviewItemId: { in: Object.values(ids) } } });
    await db.reviewItem.deleteMany({ where: { id: { in: Object.values(ids) } } });
    await db.user.deleteMany({ where: { id: { in: userIds } } });
    const { redis } = await import("@/lib/redis");
    await redis.quit().catch(() => {});
    await (await import("@/lib/queues/search-index-queue")).closeSearchIndexQueue();
    await db.$disconnect();
  });

  it("[INV:mcp-web-parity] [AC:3a69a7e5:ac_1] only the submitter, invited reviewers and Stewards read an item; others get nothing (or an open call's summary only)", async () => {
    for (const [key, role] of [["submitter", "submitter"], ["reviewer", "reviewer"], ["moderator", "steward"]] as const) {
      const data = await call(review.getReviewItemTool, { itemId: ids.private }, users[key]);
      assert.equal(data.item.fullAccess, true, key);
      assert.equal(data.item.youRole, role);
      assert.equal(data.feedback[0].body, "Existing feedback on methods");
      assert.equal(data.item.externalUrl, "https://docs.example.test/draft");
    }
    await hidden(call(review.getReviewItemTool, { itemId: ids.private }, users.outsider));

    const preview = await call(review.getReviewItemTool, { itemId: ids.openCall }, users.outsider);
    assert.equal(preview.item.fullAccess, false);
    assert.deepEqual(preview.feedback, []);
    assert.equal(preview.item.externalUrl, null);
    assert.equal(preview.item.attachment, null);

    const lists = await call(review.listMyReviewsTool, {}, users.outsider);
    const roles = lists.items.map((row: { id: string; role: string }) => [row.id, row.role]);
    assert.ok(roles.some(([id, role]: string[]) => id === ids.openCall && role === "open_call"));
    assert.ok(!roles.some(([id]: string[]) => id === ids.private));
    const mine = await call(review.listMyReviewsTool, { role: "reviewer" }, users.reviewer);
    assert.ok(mine.items.some((row: { id: string }) => row.id === ids.private));
  });

  it("[AC:3a69a7e5:ac_2] feedback needs confirmation and fires the web's notifications; outsiders can't post", async () => {
    const args = { itemId: ids.private, body: "Consider a larger sample." };
    const preview = await call(review.addReviewFeedbackTool, args, users.reviewer);
    assert.equal(preview.status, "needs_confirmation");
    assert.equal(await db.reviewComment.count({ where: { reviewItemId: ids.private } }), 1, "preview writes nothing");

    const done = await call(review.addReviewFeedbackTool, { ...args, confirmationToken: preview.confirmationToken }, users.reviewer);
    assert.equal(done.status, "done");
    const comment = await db.reviewComment.findUniqueOrThrow({ where: { id: done.result.commentId } });
    assert.equal(comment.body, "Consider a larger sample.");
    const notification = await db.notification.findFirst({ where: { recipientId: users.submitter.id, type: "peer_review_comment" } });
    assert.match(notification!.message, new RegExp(`commented on "Private review ${suffix}"`));

    await hidden(call(review.addReviewFeedbackTool, { itemId: ids.private, body: "Let me in" }, users.outsider));
    await hidden(call(review.addReviewFeedbackTool, { itemId: ids.openCall, body: "Drive-by" }, users.outsider));
  });
});
