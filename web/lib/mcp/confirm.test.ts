import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { consumeConfirmation, hashArgs, issueConfirmation, memoryStore, rememberCommit } from "./confirm.ts";

const base = { userId: "u1", tool: "inbox_send_message" };
const args = { recipient: "u2", body: "Hello", subject: null };

describe("MCP write confirmation tokens", () => {
  test("[AC:d23488eb:ac_1] a declined confirmation (no commit call) leaves nothing committed, and the token expires unused", async () => {
    const store = memoryStore();
    const { token } = await issueConfirmation(store, { ...base, argsHash: hashArgs(args) });
    // The member says no: the assistant never sends the commit. Nothing is
    // remembered as done, so there's no result to replay.
    assert.deepEqual(await store.get(`mcp:confirm-done:${token}`), null);
    assert.ok(await store.get(`mcp:confirm:${token}`), "only the pending token exists (10-minute TTL)");
  });

  test("[INV:mcp-two-step-writes] [AC:d23488eb:ac_1] commit requires the same member, tool and exact arguments, and is single-use", async () => {
    const store = memoryStore();
    const issue = () => issueConfirmation(store, { ...base, argsHash: hashArgs(args) });

    let { token } = await issue();
    assert.deepEqual(await consumeConfirmation(store, { token, ...base, userId: "u9", argsHash: hashArgs(args) }), {
      kind: "invalid",
      reason: "This confirmation token belongs to a different action.",
    });

    ({ token } = await issue());
    const changed = await consumeConfirmation(store, { token, ...base, argsHash: hashArgs({ ...args, body: "Hello!!" }) });
    assert.equal(changed.kind, "invalid");

    ({ token } = await issue());
    assert.deepEqual(await consumeConfirmation(store, { token, ...base, argsHash: hashArgs(args) }), { kind: "ok" });
    const reused = await consumeConfirmation(store, { token, ...base, argsHash: hashArgs(args) });
    assert.equal(reused.kind, "invalid", "a consumed token can't be used again");

    assert.equal((await consumeConfirmation(store, { token: "never-issued", ...base, argsHash: hashArgs(args) })).kind, "invalid");
  });

  test("[AC:d23488eb:ac_3] a retried commit (same token or same idempotency key) replays the result instead of writing again", async () => {
    const store = memoryStore();
    const { token } = await issueConfirmation(store, { ...base, argsHash: hashArgs(args) });
    assert.equal((await consumeConfirmation(store, { token, ...base, argsHash: hashArgs(args), idempotencyKey: "k1" })).kind, "ok");
    await rememberCommit(store, { token, ...base, idempotencyKey: "k1", result: { messageId: "m1" } });

    assert.deepEqual(await consumeConfirmation(store, { token, ...base, argsHash: hashArgs(args) }), {
      kind: "replay",
      result: { messageId: "m1" },
    });
    // A fresh preview's token, but the same idempotency key → still the first result.
    const second = await issueConfirmation(store, { ...base, argsHash: hashArgs(args) });
    assert.deepEqual(await consumeConfirmation(store, { token: second.token, ...base, argsHash: hashArgs(args), idempotencyKey: "k1" }), {
      kind: "replay",
      result: { messageId: "m1" },
    });
  });

  test("argument hashing ignores key order, undefined values and the confirmation fields", () => {
    assert.equal(
      hashArgs({ b: 1, a: [2, { y: 1, x: 2 }], c: undefined, confirmationToken: "t", idempotencyKey: "k" }),
      hashArgs({ a: [2, { x: 2, y: 1 }], b: 1 }),
    );
    assert.notEqual(hashArgs({ a: 1 }), hashArgs({ a: 2 }));
  });
});
