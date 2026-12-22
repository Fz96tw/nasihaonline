// Sign-in email change (PRD §4.11): the rules, with every outside system
// (Clerk, Redis, the database, email, the search index) passed in, so the
// rules can be tested with in-memory fakes. lib/email-change-server.ts wires
// the real ones. No app imports here on purpose: unit tests load this file
// directly with node --experimental-strip-types.
import { createHash, randomInt, timingSafeEqual } from "node:crypto";

export class EmailChangeError extends Error {}

export class EmailInUseError extends EmailChangeError {
  constructor() {
    super("That email address is already used by another account.");
  }
}

export class WrongPasswordError extends EmailChangeError {
  constructor() {
    super("That password isn't right.");
  }
}

export class EmailChangeRateLimitedError extends EmailChangeError {
  constructor() {
    super("Too many attempts. Please wait an hour and try again.");
  }
}

export const CODE_TTL_SECONDS = 15 * 60;
export const MAX_CODE_ATTEMPTS = 5;
export const MAX_STARTS_PER_HOUR = 5;

export type EmailChangeUser = { id: string; clerkUserId: string; email: string };

export type EmailChangeDeps<U extends EmailChangeUser = EmailChangeUser> = {
  /** Short-lived key/value store (Redis in production). */
  kv: {
    get(key: string): Promise<string | null>;
    set(key: string, value: string, ttlSeconds: number): Promise<void>;
    del(key: string): Promise<void>;
    /** Seconds left before `key` expires; <= 0 if it has none or is gone. */
    ttl(key: string): Promise<number>;
  };
  rateLimit(key: string, limit: number, windowSeconds: number): Promise<{ success: boolean }>;
  users: {
    /** Whether any user other than `exceptUserId` already has this address (case-insensitive). */
    emailTakenByOther(email: string, exceptUserId: string): Promise<boolean>;
    /** Writes the new address; throws EmailInUseError if the unique index rejects it. */
    updateEmail(userId: string, email: string): Promise<U>;
  };
  clerk: {
    setPrimaryEmail(clerkUserId: string, email: string): Promise<void>;
    checkPassword(clerkUserId: string, password: string | undefined): Promise<"ok" | "wrong" | "no_password">;
  };
  mail: {
    sendCode(to: string, code: string): Promise<{ ok: boolean }>;
    sendChangedNotice(oldEmail: string, newEmail: string, changedByAdmin: boolean): Promise<void>;
    sendChangedConfirmation(newEmail: string): Promise<void>;
  };
  indexSync(userId: string): Promise<void>;
  /** Overridable for tests; defaults to a random 6-digit code. */
  generateCode?(): string;
};

type PendingChange = { newEmail: string; codeHash: string; attempts: number };

export function pendingKey(userId: string) {
  return `email-change:${userId}`;
}

function hashCode(userId: string, code: string) {
  // Salted with the user id so the same code for two members never hashes alike.
  return createHash("sha256").update(`${userId}:${code}`).digest("hex");
}

export function normalizeEmail(email: string) {
  return email.trim().toLowerCase();
}

async function assertEmailAvailable(deps: EmailChangeDeps, user: EmailChangeUser, newEmail: string) {
  if (newEmail === normalizeEmail(user.email)) {
    throw new EmailChangeError("That's already your sign-in email.");
  }
  if (await deps.users.emailTakenByOther(newEmail, user.id)) throw new EmailInUseError();
}

/**
 * The actual switch, shared by the member flow (after their code checks
 * out) and the admin override: Clerk first (source of truth for sign-in),
 * then our own row directly rather than waiting on the user.updated
 * webhook, then a notice to the old address (and, for an admin change, a
 * confirmation to the new one). The webhook arriving later just re-writes
 * the same value.
 */
export async function applyEmailChange<U extends EmailChangeUser>(
  deps: EmailChangeDeps<U>,
  user: EmailChangeUser,
  rawNewEmail: string,
  options: { changedByAdmin: boolean },
): Promise<U> {
  const newEmail = normalizeEmail(rawNewEmail);
  await assertEmailAvailable(deps, user, newEmail);
  const oldEmail = user.email;

  await deps.clerk.setPrimaryEmail(user.clerkUserId, newEmail);
  const updated = await deps.users.updateEmail(user.id, newEmail);

  await deps.kv.del(pendingKey(user.id)).catch(() => undefined);
  await deps.indexSync(user.id);
  await deps.mail.sendChangedNotice(oldEmail, newEmail, options.changedByAdmin);
  if (options.changedByAdmin) await deps.mail.sendChangedConfirmation(newEmail);
  return updated;
}

/**
 * Step 1 of the member flow: rate limit, check the current password (when
 * the account has one), then remember the requested address and email it a
 * code. Asking again replaces any earlier code. Returns the address the
 * code went to.
 */
export async function requestEmailChange(
  deps: EmailChangeDeps,
  user: EmailChangeUser,
  input: { newEmail: string; currentPassword?: string },
): Promise<string> {
  const limit = await deps.rateLimit(`email-change-start:${user.id}`, MAX_STARTS_PER_HOUR, 60 * 60);
  if (!limit.success) throw new EmailChangeRateLimitedError();

  if ((await deps.clerk.checkPassword(user.clerkUserId, input.currentPassword)) === "wrong") {
    throw new WrongPasswordError();
  }

  const newEmail = normalizeEmail(input.newEmail);
  await assertEmailAvailable(deps, user, newEmail);

  const code = deps.generateCode?.() ?? randomInt(0, 1_000_000).toString().padStart(6, "0");
  const pending: PendingChange = { newEmail, codeHash: hashCode(user.id, code), attempts: 0 };
  await deps.kv.set(pendingKey(user.id), JSON.stringify(pending), CODE_TTL_SECONDS);

  const sent = await deps.mail.sendCode(newEmail, code);
  if (!sent.ok) {
    await deps.kv.del(pendingKey(user.id));
    throw new EmailChangeError("We couldn't send a code to that address. Check it and try again.");
  }
  return newEmail;
}

/** Step 2: check the code; on a match, make the change. Returns the new address. */
export async function confirmEmailChange(
  deps: EmailChangeDeps,
  user: EmailChangeUser,
  code: string,
): Promise<string> {
  const key = pendingKey(user.id);
  const raw = await deps.kv.get(key);
  if (!raw) {
    throw new EmailChangeError("That code has expired. Start again to get a new one.");
  }
  const pending = JSON.parse(raw) as PendingChange;

  const expected = Buffer.from(pending.codeHash, "hex");
  const actual = Buffer.from(hashCode(user.id, code.trim()), "hex");
  if (!timingSafeEqual(expected, actual)) {
    pending.attempts += 1;
    if (pending.attempts >= MAX_CODE_ATTEMPTS) {
      await deps.kv.del(key);
      throw new EmailChangeError("Too many wrong codes. Start again to get a new one.");
    }
    const ttl = await deps.kv.ttl(key);
    await deps.kv.set(key, JSON.stringify(pending), ttl > 0 ? ttl : CODE_TTL_SECONDS);
    throw new EmailChangeError("That code isn't right. Check the email and try again.");
  }

  await applyEmailChange(deps, user, pending.newEmail, { changedByAdmin: false });
  return pending.newEmail;
}

/** The address a member is part-way through switching to, if any. */
export async function getPendingEmailChange(deps: Pick<EmailChangeDeps, "kv">, userId: string): Promise<string | null> {
  const raw = await deps.kv.get(pendingKey(userId)).catch(() => null);
  if (!raw) return null;
  return (JSON.parse(raw) as PendingChange).newEmail;
}

// --- Clerk side --------------------------------------------------------------

/** The slice of Clerk's backend client the switch uses — a fake in tests. */
export type ClerkEmailClient = {
  users: {
    getUser(userId: string): Promise<{ emailAddresses: Array<{ id: string; emailAddress: string }> }>;
  };
  emailAddresses: {
    createEmailAddress(params: {
      userId: string;
      emailAddress: string;
      verified?: boolean;
      primary?: boolean;
    }): Promise<{ id: string }>;
    updateEmailAddress(id: string, params: { verified?: boolean; primary?: boolean }): Promise<unknown>;
    deleteEmailAddress(id: string): Promise<unknown>;
  };
};

function clerkErrorCodes(error: unknown): string[] {
  const errors = (error as { errors?: Array<{ code?: string }> })?.errors;
  return Array.isArray(errors) ? errors.map((e) => e.code ?? "") : [];
}

/**
 * Makes `newEmail` the Clerk user's verified primary address and removes
 * every other address, so the old one can no longer be used to sign in.
 * Creating it as primary in one call means every user.updated webhook Clerk
 * fires along the way already carries the new primary, so the webhook's
 * upsert never writes the old address back over ours. An address the user
 * already has (e.g. one Clerk refused to delete last time) is promoted
 * instead of re-created.
 */
export async function setClerkPrimaryEmailWith(
  client: ClerkEmailClient,
  clerkUserId: string,
  rawNewEmail: string,
  log: (message: string, error: unknown) => void = (message, error) => console.warn(message, error),
): Promise<void> {
  const newEmail = normalizeEmail(rawNewEmail);
  const user = await client.users.getUser(clerkUserId);
  const existing = user.emailAddresses.find((address) => normalizeEmail(address.emailAddress) === newEmail);

  let primaryId: string;
  if (existing) {
    await client.emailAddresses.updateEmailAddress(existing.id, { verified: true, primary: true });
    primaryId = existing.id;
  } else {
    try {
      const created = await client.emailAddresses.createEmailAddress({
        userId: clerkUserId,
        emailAddress: newEmail,
        verified: true,
        primary: true,
      });
      primaryId = created.id;
    } catch (error) {
      const codes = clerkErrorCodes(error);
      if (codes.includes("form_identifier_exists") || codes.includes("email_address_exists")) {
        throw new EmailInUseError();
      }
      throw error;
    }
  }

  // Best-effort: an address tied to a social login can refuse deletion; the
  // switch has already happened (new primary), so don't fail it over that.
  for (const address of user.emailAddresses) {
    if (address.id === primaryId) continue;
    await client.emailAddresses.deleteEmailAddress(address.id).catch((error: unknown) => {
      log(`[clerk] Could not remove old email address ${address.id}`, error);
    });
  }
}
