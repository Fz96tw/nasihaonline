// Sign-in email change rules (lib/email-change.ts) against in-memory fakes:
// a Clerk account that keeps its email addresses, a Redis-like store with a
// clock the test moves, a user table, a counting rate limiter and an outbox.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { beforeEach, describe, test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  CODE_TTL_SECONDS,
  EmailChangeError,
  EmailChangeRateLimitedError,
  EmailInUseError,
  WrongPasswordError,
  applyEmailChange,
  confirmEmailChange,
  getPendingEmailChange,
  requestEmailChange,
  setClerkPrimaryEmailWith,
  type ClerkEmailClient,
  type EmailChangeDeps,
  type EmailChangeUser,
} from "./email-change.ts";

const WEB = join(dirname(fileURLToPath(import.meta.url)), "..");

type Sent = { kind: "code" | "notice" | "confirmation"; to: string; code?: string; newEmail?: string; byAdmin?: boolean };

/** A Clerk backend with real address bookkeeping: what's left on the account is what can sign in. */
function fakeClerk(initial: Record<string, string[]>) {
  let nextId = 1;
  const accounts = new Map<string, Array<{ id: string; emailAddress: string; primary: boolean }>>();
  const owner = new Map<string, string>();
  for (const [userId, emails] of Object.entries(initial)) {
    accounts.set(
      userId,
      emails.map((emailAddress, i) => {
        owner.set(emailAddress, userId);
        return { id: `ea_${nextId++}`, emailAddress, primary: i === 0 };
      }),
    );
  }
  const refuseDelete = new Set<string>();
  const client: ClerkEmailClient = {
    users: {
      getUser: async (userId) => ({ emailAddresses: (accounts.get(userId) ?? []).map((a) => ({ ...a })) }),
    },
    emailAddresses: {
      createEmailAddress: async ({ userId, emailAddress, primary }) => {
        if (owner.has(emailAddress)) {
          throw Object.assign(new Error("taken"), { errors: [{ code: "form_identifier_exists" }] });
        }
        const list = accounts.get(userId)!;
        if (primary) list.forEach((a) => (a.primary = false));
        const created = { id: `ea_${nextId++}`, emailAddress, primary: Boolean(primary) };
        list.push(created);
        owner.set(emailAddress, userId);
        return { id: created.id };
      },
      updateEmailAddress: async (id, { primary }) => {
        for (const list of Array.from(accounts.values())) {
          const hit = list.find((a) => a.id === id);
          if (hit && primary) {
            list.forEach((a) => (a.primary = false));
            hit.primary = true;
          }
        }
      },
      deleteEmailAddress: async (id) => {
        if (refuseDelete.has(id)) throw new Error("linked to a social login");
        for (const [userId, list] of Array.from(accounts.entries())) {
          const index = list.findIndex((a) => a.id === id);
          if (index >= 0) {
            owner.delete(list[index].emailAddress);
            list.splice(index, 1);
            accounts.set(userId, list);
          }
        }
      },
    },
  };
  return {
    client,
    refuseDelete,
    addressesOf: (userId: string) => (accounts.get(userId) ?? []).map((a) => a.emailAddress),
    primaryOf: (userId: string) => accounts.get(userId)?.find((a) => a.primary)?.emailAddress,
    idOf: (userId: string, email: string) => accounts.get(userId)!.find((a) => a.emailAddress === email)!.id,
  };
}

function setup() {
  let now = 0;
  const store = new Map<string, { value: string; expiresAt: number }>();
  const live = (key: string) => {
    const hit = store.get(key);
    if (hit && hit.expiresAt <= now) store.delete(key);
    return store.get(key);
  };
  const users = new Map<string, EmailChangeUser>([
    ["u_amy", { id: "u_amy", clerkUserId: "c_amy", email: "amy@old.test" }],
    ["u_bob", { id: "u_bob", clerkUserId: "c_bob", email: "bob@taken.test" }],
  ]);
  const clerk = fakeClerk({ c_amy: ["amy@old.test"], c_bob: ["bob@taken.test"] });
  const outbox: Sent[] = [];
  const starts = new Map<string, number>();
  const indexed: string[] = [];
  let codeEmailWorks = true;
  let nextCode = "123456";

  const deps: EmailChangeDeps = {
    kv: {
      get: async (key) => live(key)?.value ?? null,
      set: async (key, value, ttl) => {
        store.set(key, { value, expiresAt: now + ttl * 1000 });
      },
      del: async (key) => {
        store.delete(key);
      },
      ttl: async (key) => {
        const hit = live(key);
        return hit ? Math.ceil((hit.expiresAt - now) / 1000) : -2;
      },
    },
    rateLimit: async (key, limit) => {
      const count = (starts.get(key) ?? 0) + 1;
      starts.set(key, count);
      return { success: count <= limit };
    },
    users: {
      emailTakenByOther: async (email, exceptUserId) =>
        Array.from(users.values()).some((u) => u.id !== exceptUserId && u.email.toLowerCase() === email),
      updateEmail: async (userId, email) => {
        const updated = { ...users.get(userId)!, email };
        users.set(userId, updated);
        return updated;
      },
    },
    clerk: {
      setPrimaryEmail: (clerkUserId, email) => setClerkPrimaryEmailWith(clerk.client, clerkUserId, email, () => {}),
      checkPassword: async (_id, password) => (password === "right-password" ? "ok" : "wrong"),
    },
    mail: {
      sendCode: async (to, code) => {
        if (!codeEmailWorks) return { ok: false };
        outbox.push({ kind: "code", to, code });
        return { ok: true };
      },
      sendChangedNotice: async (to, newEmail, byAdmin) => {
        outbox.push({ kind: "notice", to, newEmail, byAdmin });
      },
      sendChangedConfirmation: async (to) => {
        outbox.push({ kind: "confirmation", to });
      },
    },
    indexSync: async (userId) => {
      indexed.push(userId);
    },
    generateCode: () => nextCode,
  };

  return {
    deps,
    users,
    clerk,
    outbox,
    indexed,
    amy: () => users.get("u_amy")!,
    advance: (ms: number) => (now += ms),
    breakCodeEmail: () => (codeEmailWorks = false),
    setNextCode: (code: string) => (nextCode = code),
    pending: () => getPendingEmailChange(deps, "u_amy"),
  };
}

let t: ReturnType<typeof setup>;
beforeEach(() => {
  t = setup();
});

describe("member changes their own sign-in email", () => {
  test("[AC:02c4eb54:ac_1] password + the code emailed to the new address switch the account; the old address can no longer sign in", async () => {
    const pendingEmail = await requestEmailChange(t.deps, t.amy(), {
      newEmail: "  Amy@New.test ",
      currentPassword: "right-password",
    });
    assert.equal(pendingEmail, "amy@new.test");
    assert.deepEqual(t.outbox, [{ kind: "code", to: "amy@new.test", code: "123456" }]);
    assert.equal(await t.pending(), "amy@new.test");

    // Nothing changes until the code is entered.
    assert.deepEqual(t.clerk.addressesOf("c_amy"), ["amy@old.test"]);

    assert.equal(await confirmEmailChange(t.deps, t.amy(), "123456"), "amy@new.test");
    assert.deepEqual(t.clerk.addressesOf("c_amy"), ["amy@new.test"]);
    assert.equal(t.clerk.primaryOf("c_amy"), "amy@new.test");
    assert.equal(t.amy().email, "amy@new.test");
    assert.equal(await t.pending(), null);
  });

  test("[AC:02c4eb54:ac_1] the new Clerk address is created verified and primary in one call, then the others are removed", async () => {
    const calls: string[] = [];
    const client: ClerkEmailClient = {
      users: { getUser: async () => ({ emailAddresses: [{ id: "ea_old", emailAddress: "amy@old.test" }] }) },
      emailAddresses: {
        createEmailAddress: async (params) => {
          calls.push(`create ${JSON.stringify(params)}`);
          return { id: "ea_new" };
        },
        updateEmailAddress: async () => calls.push("update"),
        deleteEmailAddress: async (id) => calls.push(`delete ${id}`),
      },
    };
    await setClerkPrimaryEmailWith(client, "c_amy", "amy@new.test");
    assert.deepEqual(calls, [
      `create ${JSON.stringify({ userId: "c_amy", emailAddress: "amy@new.test", verified: true, primary: true })}`,
      "delete ea_old",
    ]);
  });

  test("[AC:02c4eb54:ac_1] an old address Clerk refuses to delete doesn't undo the switch", async () => {
    t.clerk.refuseDelete.add(t.clerk.idOf("c_amy", "amy@old.test"));
    await applyEmailChange(t.deps, t.amy(), "amy@new.test", { changedByAdmin: false });
    assert.equal(t.clerk.primaryOf("c_amy"), "amy@new.test");
    assert.equal(t.amy().email, "amy@new.test");
  });
});

describe("refusals change nothing", () => {
  const unchanged = async () => {
    assert.equal(t.amy().email, "amy@old.test");
    assert.deepEqual(t.clerk.addressesOf("c_amy"), ["amy@old.test"]);
    assert.equal(await t.pending(), null);
    assert.deepEqual(t.outbox, []);
  };

  test("[AC:02c4eb54:ac_2] a wrong current password is refused before any code is sent", async () => {
    await assert.rejects(
      requestEmailChange(t.deps, t.amy(), { newEmail: "amy@new.test", currentPassword: "nope" }),
      (error) => error instanceof WrongPasswordError && /password isn't right/.test(error.message),
    );
    await assert.rejects(
      requestEmailChange(t.deps, t.amy(), { newEmail: "amy@new.test" }),
      WrongPasswordError,
    );
    await unchanged();
  });

  test("[AC:02c4eb54:ac_2] an address another account uses is refused (any letter case)", async () => {
    await assert.rejects(
      requestEmailChange(t.deps, t.amy(), { newEmail: "BOB@taken.test", currentPassword: "right-password" }),
      (error) => error instanceof EmailInUseError && /already used by another account/.test(error.message),
    );
    await assert.rejects(applyEmailChange(t.deps, t.amy(), "bob@taken.test", { changedByAdmin: true }), EmailInUseError);
    await unchanged();
  });

  test("[AC:02c4eb54:ac_2] the member's current address is refused", async () => {
    await assert.rejects(
      requestEmailChange(t.deps, t.amy(), { newEmail: "AMY@old.test", currentPassword: "right-password" }),
      (error) => error instanceof EmailChangeError && /already your sign-in email/.test(error.message),
    );
    await unchanged();
  });

  test("[AC:02c4eb54:ac_2] Clerk reporting the address as taken is refused as in use", async () => {
    const client: ClerkEmailClient = {
      users: { getUser: async () => ({ emailAddresses: [{ id: "ea_old", emailAddress: "amy@old.test" }] }) },
      emailAddresses: {
        createEmailAddress: async () => {
          throw Object.assign(new Error("taken"), { errors: [{ code: "form_identifier_exists" }] });
        },
        updateEmailAddress: async () => undefined,
        deleteEmailAddress: async () => assert.fail("must not delete the old address"),
      },
    };
    await assert.rejects(setClerkPrimaryEmailWith(client, "c_amy", "someone@else.test"), EmailInUseError);
  });
});

describe("codes", () => {
  const start = () => requestEmailChange(t.deps, t.amy(), { newEmail: "amy@new.test", currentPassword: "right-password" });

  test("[AC:02c4eb54:ac_3] five wrong codes drop the pending change and ask the member to start again", async () => {
    await start();
    for (let i = 1; i < 5; i++) {
      await assert.rejects(confirmEmailChange(t.deps, t.amy(), "000000"), /isn't right/);
      assert.equal(await t.pending(), "amy@new.test");
    }
    await assert.rejects(confirmEmailChange(t.deps, t.amy(), "000000"), /Too many wrong codes\. Start again/);
    assert.equal(await t.pending(), null);
    // Even the right code is useless now.
    await assert.rejects(confirmEmailChange(t.deps, t.amy(), "123456"), /Start again/);
    assert.equal(t.amy().email, "amy@old.test");
  });

  test("[AC:02c4eb54:ac_3] a code older than 15 minutes has expired and the member must start again", async () => {
    await start();
    t.advance(CODE_TTL_SECONDS * 1000 - 1000);
    assert.equal(await t.pending(), "amy@new.test");
    t.advance(2000);
    await assert.rejects(confirmEmailChange(t.deps, t.amy(), "123456"), /expired\. Start again/);
    assert.equal(t.amy().email, "amy@old.test");
  });

  test("[AC:02c4eb54:ac_3] a wrong guess doesn't extend the code's 15 minutes", async () => {
    await start();
    t.advance(10 * 60 * 1000);
    await assert.rejects(confirmEmailChange(t.deps, t.amy(), "000000"), /isn't right/);
    t.advance(5 * 60 * 1000 + 1000);
    await assert.rejects(confirmEmailChange(t.deps, t.amy(), "123456"), /expired/);
  });

  test("[AC:02c4eb54:ac_3] a member can request at most 5 codes per hour", async () => {
    for (let i = 0; i < 5; i++) await start();
    await assert.rejects(start(), (error) => error instanceof EmailChangeRateLimitedError && /wait an hour/.test(error.message));
    assert.equal(t.outbox.filter((m) => m.kind === "code").length, 5);
  });

  test("[AC:02c4eb54:ac_3] asking again replaces the earlier code", async () => {
    await start();
    t.setNextCode("654321");
    await start();
    await assert.rejects(confirmEmailChange(t.deps, t.amy(), "123456"), /isn't right/);
    assert.equal(await confirmEmailChange(t.deps, t.amy(), "654321"), "amy@new.test");
  });

  test("[AC:02c4eb54:ac_4] if the code email can't be sent, the member is told and no pending change is kept", async () => {
    t.breakCodeEmail();
    await assert.rejects(start(), (error) => error instanceof EmailChangeError && /couldn't send a code/.test(error.message));
    assert.equal(await t.pending(), null);
    await assert.rejects(confirmEmailChange(t.deps, t.amy(), "123456"), /Start again/);
    assert.equal(t.amy().email, "amy@old.test");
  });
});

describe("admin change and notices", () => {
  test("[AC:02c4eb54:ac_5] an admin change needs no code: it takes effect at once", async () => {
    const updated = await applyEmailChange(t.deps, t.amy(), "Amy@Admin-Set.test", { changedByAdmin: true });
    assert.equal(updated.email, "amy@admin-set.test");
    assert.deepEqual(t.clerk.addressesOf("c_amy"), ["amy@admin-set.test"]);
    assert.equal(t.outbox.some((m) => m.kind === "code"), false);
    assert.equal(await t.pending(), null);
  });

  test("[AC:02c4eb54:ac_6] a member's own change notifies the old address only (they just proved the new inbox)", async () => {
    await requestEmailChange(t.deps, t.amy(), { newEmail: "amy@new.test", currentPassword: "right-password" });
    t.outbox.length = 0;
    await confirmEmailChange(t.deps, t.amy(), "123456");
    assert.deepEqual(t.outbox, [{ kind: "notice", to: "amy@old.test", newEmail: "amy@new.test", byAdmin: false }]);
  });

  test("[AC:02c4eb54:ac_6] an admin change notifies the old address and confirms to the new one", async () => {
    await applyEmailChange(t.deps, t.amy(), "amy@new.test", { changedByAdmin: true });
    assert.deepEqual(t.outbox, [
      { kind: "notice", to: "amy@old.test", newEmail: "amy@new.test", byAdmin: true },
      { kind: "confirmation", to: "amy@new.test" },
    ]);
  });

  test("[AC:02c4eb54:ac_6] the old-address notice says who changed it, and the new-address confirmation links to sign-in", () => {
    const email = readFileSync(join(WEB, "lib/email.ts"), "utf8");
    const notice = email.slice(email.indexOf("export async function sendEmailChangedNoticeEmail"));
    assert.match(notice, /changedByAdmin \? "A NASIHA admin changed" : "You changed"/);
    assert.match(notice, /to: oldEmail/);
    const confirmation = email.slice(email.indexOf("export async function sendEmailChangedConfirmationEmail"));
    assert.match(confirmation, /to: newEmail/);
    assert.match(confirmation, /const signInUrl = `\$\{APP_URL\}\/sign-in`/);
    assert.match(confirmation, /href="\$\{signInUrl\}"/);
  });

  test("[AC:02c4eb54:ac_7] our user row is written right away, in the same call, and the profile index re-synced", async () => {
    const updated = await applyEmailChange(t.deps, t.amy(), "amy@new.test", { changedByAdmin: false });
    assert.equal(updated.id, "u_amy");
    assert.equal(t.amy().email, "amy@new.test");
    assert.deepEqual(t.indexed, ["u_amy"]);
  });
});

describe("switching back", () => {
  test("[AC:02c4eb54:ac_8] a member can switch back to an address they used before", async () => {
    await requestEmailChange(t.deps, t.amy(), { newEmail: "amy@new.test", currentPassword: "right-password" });
    await confirmEmailChange(t.deps, t.amy(), "123456");

    await requestEmailChange(t.deps, t.amy(), { newEmail: "amy@old.test", currentPassword: "right-password" });
    await confirmEmailChange(t.deps, t.amy(), "123456");

    assert.equal(t.amy().email, "amy@old.test");
    assert.deepEqual(t.clerk.addressesOf("c_amy"), ["amy@old.test"]);
  });

  test("[AC:02c4eb54:ac_8] an old address still on the Clerk account is promoted, not re-created", async () => {
    t.clerk.refuseDelete.add(t.clerk.idOf("c_amy", "amy@old.test"));
    await applyEmailChange(t.deps, t.amy(), "amy@new.test", { changedByAdmin: false });
    assert.deepEqual(t.clerk.addressesOf("c_amy"), ["amy@old.test", "amy@new.test"]);

    t.clerk.refuseDelete.clear();
    await applyEmailChange(t.deps, t.amy(), "amy@old.test", { changedByAdmin: true });
    assert.deepEqual(t.clerk.addressesOf("c_amy"), ["amy@old.test"]);
    assert.equal(t.clerk.primaryOf("c_amy"), "amy@old.test");
    assert.equal(t.amy().email, "amy@old.test");
  });
});
