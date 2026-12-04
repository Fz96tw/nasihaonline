// DB-backed tests for the MCP confirmed write tools (objective 6). Each tool
// is called the way an AI client would: a preview call, then (maybe) a commit
// with the token. Uses the real Redis for tokens/limits (keys are mcp:* and
// expire) and the scratch DB. Run with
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
  delete process.env.RESEND_API_KEY; // the same email paths run, but nothing is actually sent
}

const HOUR = 3_600_000;
const SITE = "https://nasiha.writes.test";

type Data = {
  status: "needs_confirmation" | "done";
  preview?: string;
  details?: Record<string, unknown>;
  confirmationToken?: string;
  result?: Record<string, unknown>;
  replayed?: boolean;
};

describe("MCP confirmed write tools (DB-backed)", { skip }, () => {
  let db: typeof import("@/lib/db").db;
  let inbox: typeof import("@/lib/mcp/tools/inbox");
  let writes: typeof import("@/lib/mcp/tools/writes");
  let runner: typeof import("@/lib/mcp/runner");
  let server: typeof import("@/lib/mcp/server");
  type User = Awaited<ReturnType<typeof db.user.create>>;
  const users: Record<string, User> = {};
  const createdRuleKeys: string[] = [];
  const suffix = `${Date.now()}`;
  const prefix = `test_mcp_writes_${suffix}`;
  let eventId: string;

  const ctxFor = (user: User) =>
    ({
      member: { user, permissions: ["member", "self"], clientId: "client_writes_test", scopes: [], token: "", expiresAt: 0 },
      permittedTools: [],
      siteUrl: SITE,
    }) as never;

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const call = async (tool: { handler: (args: any, ctx: any) => Promise<{ data: unknown }> }, args: object, user: User) =>
    (await tool.handler(args, ctxFor(user))).data as Data;

  /** Preview, then commit with the token (what an assistant does after the member says yes). */
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const confirmAndCommit = async (tool: { handler: (args: any, ctx: any) => Promise<{ data: unknown }> }, args: object, user: User) => {
    const preview = await call(tool, args, user);
    assert.equal(preview.status, "needs_confirmation");
    return call(tool, { ...args, confirmationToken: preview.confirmationToken }, user);
  };

  const rejectsWith = (promise: Promise<unknown>, pattern: RegExp) =>
    assert.rejects(promise, (error: Error) => error instanceof runner.McpToolError && pattern.test(error.message));

  before(async () => {
    ({ db } = await import("@/lib/db"));
    inbox = await import("@/lib/mcp/tools/inbox");
    writes = await import("@/lib/mcp/tools/writes");
    runner = await import("@/lib/mcp/runner");
    server = await import("@/lib/mcp/server");

    const make = (key: string, name: string, profile: Record<string, unknown> = {}, extra: Record<string, unknown> = {}) =>
      db.user.create({
        data: {
          clerkUserId: `${prefix}_${key}`,
          email: `${prefix}_${key}@mcp.test`,
          name,
          role: "member",
          tier: "active",
          profile: { create: { listInDirectory: true, ...profile } },
          ...extra,
        },
      });
    users.me = await make("me", `Writer Me ${suffix}`);
    users.amal = await make("amal", `Amal Unique ${suffix}`);
    users.sara1 = await make("sara1", `Sara Twin ${suffix} Alpha`);
    users.sara2 = await make("sara2", `Sara Twin ${suffix} Beta`);
    users.hidden = await make("hidden", `Hidden Person ${suffix}`, { listInDirectory: false });
    users.suspended = await make("suspended", `Suspended Person ${suffix}`, {}, { suspended: true });
    users.friend = await make("friend", `Friend Tier ${suffix}`, {}, { tier: "friend" });
    users.other = await make("other", `Other Member ${suffix}`);
    for (let index = 0; index < 11; index += 1) users[`cold${index}`] = await make(`cold${index}`, `Cold Contact ${suffix} ${index}`);

    for (const rule of [
      { activityKey: "expert_consultation", label: "Expert consultation", type: "spent" as const, hours: -2 },
      { activityKey: "knowledge_discussion", label: "Knowledge discussion", type: "earned" as const, hours: 1 },
    ]) {
      const existing = await db.contributionRule.findUnique({ where: { activityKey: rule.activityKey } });
      if (!existing) {
        await db.contributionRule.create({ data: rule });
        createdRuleKeys.push(rule.activityKey);
      }
    }

    eventId = (
      await db.event.create({
        data: {
          title: `Writes event ${suffix}`,
          type: "workshop",
          hostId: users.amal.id,
          startsAt: new Date(Date.now() + 48 * HOUR),
          endsAt: new Date(Date.now() + 49 * HOUR),
          visibility: "community",
          open: true,
          publishedAt: new Date(),
        },
      })
    ).id;
  });

  after(async () => {
    if (!db) return;
    const ids = Object.values(users).map((user) => user.id);
    await db.notification.deleteMany({ where: { recipientId: { in: ids } } });
    await db.inboxMessage.deleteMany({ where: { OR: [{ senderId: { in: ids } }, { recipientId: { in: ids } }] } });
    await db.meetingRequestMessage.deleteMany({ where: { senderId: { in: ids } } });
    await db.meetingRequest.deleteMany({ where: { senderId: { in: ids } } });
    await db.contributionLedger.deleteMany({ where: { userId: { in: ids } } });
    await db.contributionEvent.deleteMany({ where: { actorId: { in: ids } } });
    await db.rSVP.deleteMany({ where: { userId: { in: ids } } });
    await db.event.deleteMany({ where: { hostId: { in: ids } } });
    await db.knowledgeItem.deleteMany({ where: { contributorId: { in: ids } } });
    await db.mcpCallLog.deleteMany({ where: { userId: { in: ids } } });
    await db.user.deleteMany({ where: { id: { in: ids } } });
    if (createdRuleKeys.length) await db.contributionRule.deleteMany({ where: { activityKey: { in: createdRuleKeys } } });
    const { redis } = await import("@/lib/redis");
    await redis.quit().catch(() => {});
    await db.$disconnect();
  });

  it("[INV:mcp-two-step-writes] [AC:d23488eb:ac_1] a preview writes nothing; a declined confirmation (never committed) sends nothing", async () => {
    const before = { messages: await db.inboxMessage.count({ where: { senderId: users.me.id } }), notes: await db.notification.count({ where: { recipientId: users.amal.id } }) };
    const preview = await call(inbox.sendMessageTool, { recipient: `Amal Unique ${suffix}`, body: "Hello from my assistant" }, users.me);
    assert.equal(preview.status, "needs_confirmation");
    assert.match(preview.preview!, new RegExp(`Send a NASIHA message to Amal Unique ${suffix}`));
    assert.ok(preview.confirmationToken);
    // The member declines: the assistant never calls back with the token.
    assert.equal(await db.inboxMessage.count({ where: { senderId: users.me.id } }), before.messages);
    assert.equal(await db.notification.count({ where: { recipientId: users.amal.id } }), before.notes);

    // Changing the message after the preview invalidates the confirmation.
    await rejectsWith(
      call(inbox.sendMessageTool, { recipient: `Amal Unique ${suffix}`, body: "Something else", confirmationToken: preview.confirmationToken }, users.me),
      /details changed after the preview/,
    );
    assert.equal(await db.inboxMessage.count({ where: { senderId: users.me.id } }), before.messages);
  });

  it("[AC:d23488eb:ac_7] resolves one recipient by name, asks when the name is ambiguous, never messages more than one", async () => {
    await rejectsWith(call(inbox.sendMessageTool, { recipient: `Sara Twin ${suffix}`, body: "Hi" }, users.me), /2 members match/);
    const message = await rejectsWith(call(inbox.sendMessageTool, { recipient: `Sara Twin ${suffix}`, body: "Hi" }, users.me), new RegExp(users.sara1.id));
    void message;
    const byId = await call(inbox.sendMessageTool, { recipient: users.sara2.id, body: "Hi" }, users.me);
    assert.equal(byId.details!.recipientId, users.sara2.id);
    // The schema takes a single recipient string — no list.
    assert.equal(inbox.sendMessageTool.inputSchema.shape.recipient.safeParse([users.sara1.id, users.sara2.id]).success, false);
  });

  it("[AC:d23488eb:ac_4] [AC:d23488eb:ac_3] a confirmed send creates the same message + notification as the web Inbox, and a retry doesn't duplicate", async () => {
    const args = { recipient: users.amal.id, subject: "Question", body: "Could we talk about case reviews?" };
    const preview = await call(inbox.sendMessageTool, args, users.me);
    const committed = await call(inbox.sendMessageTool, { ...args, confirmationToken: preview.confirmationToken, idempotencyKey: `k-${suffix}` }, users.me);
    assert.equal(committed.status, "done");
    const retried = await call(inbox.sendMessageTool, { ...args, confirmationToken: preview.confirmationToken, idempotencyKey: `k-${suffix}` }, users.me);
    assert.equal(retried.replayed, true);
    assert.equal(retried.result!.messageId, committed.result!.messageId);

    const messages = await db.inboxMessage.findMany({ where: { senderId: users.me.id, recipientId: users.amal.id } });
    assert.equal(messages.length, 1);
    assert.deepEqual({ subject: messages[0].subject, body: messages[0].body, parentId: messages[0].parentId }, { subject: "Question", body: args.body, parentId: null });
    const notification = await db.notification.findFirstOrThrow({ where: { recipientId: users.amal.id, type: "inbox_message" } });
    assert.equal(notification.message, `Writer Me ${suffix} sent you a message: "Question"`);
    assert.equal(notification.link, `/inbox?item=${messages[0].id}`);
  });

  it("[AC:d23488eb:ac_8] refuses hidden (no prior contact), suspended and no-Inbox members; only your own conversations are readable", async () => {
    await rejectsWith(call(inbox.sendMessageTool, { recipient: `Hidden Person ${suffix}`, body: "Hi" }, users.me), /No member you can message/);
    // Suspended members and Friend tier are outside the Directory and have no Inbox — refused either way.
    await rejectsWith(call(inbox.sendMessageTool, { recipient: `Suspended Person ${suffix}`, body: "Hi" }, users.me), /No member you can message|can't receive messages/);
    await rejectsWith(call(inbox.sendMessageTool, { recipient: `Friend Tier ${suffix}`, body: "Hi" }, users.me), /No member you can message|can't receive messages/);
    await rejectsWith(call(inbox.sendMessageTool, { recipient: users.suspended.id, body: "Hi" }, users.me), /No member you can message|can't receive messages/);

    const thread = await db.inboxMessage.findFirstOrThrow({ where: { senderId: users.me.id, recipientId: users.amal.id } });
    await rejectsWith(call(inbox.getConversationTool, { conversationId: thread.id }, users.other), /Not found or not visible/);
    await rejectsWith(call(inbox.replyTool, { conversationId: thread.id, body: "Butting in" }, users.other), /Not found or not visible/);
    const mine = await call(inbox.getConversationTool, { conversationId: thread.id }, users.amal);
    assert.equal((mine as unknown as { conversation: { messages: unknown[] } }).conversation.messages.length, 1);
    const list = (await call(inbox.listConversationsTool, {}, users.other)) as unknown as { conversations: unknown[] };
    assert.equal(list.conversations.length, 0);
  });

  it("[AC:d23488eb:ac_9] new conversations hit a daily cold-outreach limit; replies are limited separately", async () => {
    // A fresh member so the counters start at zero.
    const sender = users.cold10;
    for (let index = 0; index < 10; index += 1) {
      const result = await confirmAndCommit(inbox.sendMessageTool, { recipient: users[`cold${index}`].id, body: `Hello ${index}` }, sender);
      assert.equal(result.status, "done");
    }
    await rejectsWith(
      confirmAndCommit(inbox.sendMessageTool, { recipient: users.amal.id, body: "One too many" }, sender),
      /today's limit for contacting new members/,
    );
    // Replying in an existing conversation still works.
    const thread = await db.inboxMessage.findFirstOrThrow({ where: { senderId: sender.id, recipientId: users.cold0.id } });
    const reply = await confirmAndCommit(inbox.replyTool, { conversationId: thread.id, body: "Following up" }, sender);
    assert.equal(reply.status, "done");
    // So does a new message to someone they've already talked to (not cold).
    const warm = await confirmAndCommit(inbox.sendMessageTool, { recipient: users.cold1.id, body: "New topic" }, sender);
    assert.equal(warm.status, "done");
  });

  it("[AC:d23488eb:ac_6] a meeting request shows its Knowledge Hours cost before confirmation, and charges nothing on send", async () => {
    const args = { recipient: users.amal.id, topic: "Grant writing", proposedTimes: [new Date(Date.now() + 72 * HOUR).toISOString()] };
    const preview = await call(writes.requestMeetingTool, args, users.me);
    assert.equal(preview.details!.hoursCostIfAccepted, 2);
    assert.match(preview.preview!, /2 Knowledge Hours will be spent from your balance/);
    const done = await call(writes.requestMeetingTool, { ...args, confirmationToken: preview.confirmationToken }, users.me);
    assert.equal(done.status, "done");
    const request = await db.meetingRequest.findUniqueOrThrow({ where: { id: done.result!.meetingRequestId as string } });
    assert.equal(request.status, "pending");
    assert.equal(await db.contributionLedger.count({ where: { userId: users.me.id } }), 0, "no hours move until the recipient accepts");
    assert.ok(await db.notification.findFirst({ where: { recipientId: users.amal.id, type: "meeting_request_received" } }));
  });

  it("[INV:mcp-contributions-pending] [INV:mcp-forbidden-actions] [AC:d23488eb:ac_2] logging a contribution only ever creates a PENDING entry; no MCP tool confirms, approves or posts hours", async () => {
    const preview = await call(writes.logContributionTool, { activityKey: "knowledge_discussion", counterpart: users.amal.id }, users.me);
    assert.match(preview.preview!, /pending entry and ask Amal Unique/);
    const done = await call(writes.logContributionTool, { activityKey: "knowledge_discussion", counterpart: users.amal.id, confirmationToken: preview.confirmationToken }, users.me);
    const entry = await db.contributionLedger.findUniqueOrThrow({ where: { id: done.result!.ledgerEntryId as string } });
    assert.equal(entry.status, "pending");
    assert.ok(await db.notification.findFirst({ where: { recipientId: users.amal.id, type: "contribution_confirmation_requested" } }));

    const names = (await import("@/lib/mcp/tools")).MCP_TOOLS.map((tool) => tool.name);
    for (const name of names) assert.doesNotMatch(name, /confirm|approve|publish|adjust|award|accept/);
    await rejectsWith(call(writes.logContributionTool, {}, users.me), /Pick an activityKey: knowledge_discussion/);
  });

  it("[INV:mcp-forbidden-actions] RSVP and cancel through confirmation; Library drafts are saved as drafts, never submitted", async () => {
    const going = await confirmAndCommit(writes.rsvpTool, { eventId, going: true }, users.me);
    assert.equal(going.result!.going, true);
    const cancelled = await confirmAndCommit(writes.rsvpTool, { eventId, going: false }, users.me);
    assert.equal(cancelled.result!.going, false);
    await rejectsWith(call(writes.rsvpTool, { eventId, going: false }, users.me), /haven't RSVP'd/);

    const draft = await confirmAndCommit(writes.libraryDraftTool, { title: `Draft ${suffix}`, contentType: "blog_post", body: "First para\n\nSecond <b>para</b>" }, users.me);
    const item = await db.knowledgeItem.findUniqueOrThrow({ where: { id: draft.result!.itemId as string } });
    assert.equal(item.status, "draft");
    assert.match(item.body ?? "", /<p>First para<\/p><p>Second (&lt;b&gt;)?para/);
  });

  it("events_create_draft saves a private draft through createEvent and notifies nobody", async () => {
    const community = await db.community.create({ data: { name: `MCP Event Community ${suffix}`, slug: `mcp-event-community-${suffix}` } });
    try {
      const startsAt = new Date(Date.now() + 72 * HOUR);
      startsAt.setUTCMinutes(0, 0, 0);
      const args = {
        title: `AI drafted event ${suffix}`,
        type: "workshop",
        startsAt: startsAt.toISOString(),
        endsAt: new Date(startsAt.getTime() + HOUR).toISOString(),
        timezone: "America/Chicago",
        description: "Plain text description.",
        communities: [community.name.toUpperCase()],
        recurrence: { frequency: "weekly" },
      };
      const notesBefore = await db.notification.count({ where: { recipientId: { in: [users.amal.id, users.other.id] } } });

      const preview = await call(writes.createEventDraftTool, args, users.me);
      assert.equal(preview.status, "needs_confirmation");
      assert.match(preview.preview!, /Save a draft Workshop/);
      assert.match(preview.preview!, /nobody is notified/);
      assert.match(preview.preview!, /repeating every week on/);
      assert.equal(preview.details!.values, undefined, "internal createEvent input isn't shown to the assistant");
      assert.equal(await db.event.count({ where: { hostId: users.me.id, title: args.title } }), 0);

      const done = await call(writes.createEventDraftTool, { ...args, confirmationToken: preview.confirmationToken }, users.me);
      assert.equal(done.status, "done");
      assert.match(done.result!.editUrl as string, new RegExp(`^${SITE}/calendar/.+/edit$`));
      const event = await db.event.findUniqueOrThrow({
        where: { id: done.result!.eventId as string },
        include: { communities: true, recurrence: true },
      });
      assert.equal(event.hostId, users.me.id);
      assert.equal(event.publishedAt, null, "it's a draft");
      assert.equal(event.visibility, "community");
      assert.equal(event.open, false);
      assert.equal(event.timezone, "America/Chicago");
      assert.deepEqual(event.communities.map((row) => row.communityId), [community.id]);
      assert.equal(event.recurrence?.frequency, "weekly");
      assert.equal(await db.notification.count({ where: { recipientId: { in: [users.amal.id, users.other.id] } } }), notesBefore);

      await rejectsWith(call(writes.createEventDraftTool, { ...args, communities: ["No Such Community"] }, users.me), /no community called/);
      await rejectsWith(call(writes.createEventDraftTool, { ...args, communities: ["all"] }, users.me), /Only admins and moderators/);
      await rejectsWith(call(writes.createEventDraftTool, { ...args, startsAt: new Date(Date.now() - HOUR).toISOString() }, users.me), /in the past/);
      await rejectsWith(call(writes.createEventDraftTool, { ...args, endsAt: args.startsAt }, users.me), /end time must be after/);
      await rejectsWith(call(writes.createEventDraftTool, { ...args, timezone: "Mars/Olympus" }, users.me), /time zone/);
      await rejectsWith(call(writes.createEventDraftTool, args, users.friend), /Active, Associate and Student/);
    } finally {
      await db.event.deleteMany({ where: { hostId: users.me.id, title: `AI drafted event ${suffix}` } });
      await db.community.delete({ where: { id: community.id } });
    }
  });

  it("[AC:d23488eb:ac_5] each write is logged in McpCallLog tagged with the MCP client, preview and commit alike", async () => {
    const ctx = { userId: users.me.id, clientId: "client_writes_test", permissions: ["member", "self"] as ("member" | "self")[] };
    const args = { eventId, going: true };
    const preview = await runner.runTool(writes.rsvpTool, ctx, () => writes.rsvpTool.handler(args as never, ctxFor(users.me)), server.runnerDeps);
    const token = (preview.structuredContent as Data).confirmationToken;
    await runner.runTool(writes.rsvpTool, ctx, () => writes.rsvpTool.handler({ ...args, confirmationToken: token } as never, ctxFor(users.me)), server.runnerDeps);
    const rows = await db.mcpCallLog.findMany({ where: { userId: users.me.id, tool: "events_rsvp" }, orderBy: { createdAt: "asc" } });
    assert.deepEqual(rows.map((row) => [row.outcome, row.clientId, row.targetType, row.targetId]), [
      ["needs_confirmation", "client_writes_test", "Event", eventId],
      ["ok", "client_writes_test", "Event", eventId],
    ]);
  });
});
