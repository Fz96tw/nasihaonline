import "server-only";
import { createHash, randomInt, timingSafeEqual } from "node:crypto";
import { db } from "@/lib/db";
import { redis } from "@/lib/redis";
import { EmailInUseError, setClerkPrimaryEmail } from "@/lib/clerk-admin";
import {
  sendEmailChangeCodeEmail,
  sendEmailChangedConfirmationEmail,
  sendEmailChangedNoticeEmail,
} from "@/lib/email";
import { enqueueProfileIndexSync } from "@/lib/queues/search-index-queue";
import type { UserModel } from "@/lib/generated/prisma/models/User";

export { EmailInUseError };

export class EmailChangeError extends Error {}

const CODE_TTL_SECONDS = 15 * 60;
const MAX_CODE_ATTEMPTS = 5;

type PendingChange = { newEmail: string; codeHash: string; attempts: number };

function pendingKey(userId: string) {
  return `email-change:${userId}`;
}

function hashCode(userId: string, code: string) {
  // Salted with the user id so the same code for two members never hashes alike.
  return createHash("sha256").update(`${userId}:${code}`).digest("hex");
}

async function assertEmailAvailable(user: UserModel, newEmail: string) {
  if (newEmail === user.email.toLowerCase()) {
    throw new EmailChangeError("That's already your sign-in email.");
  }
  const taken = await db.user.findFirst({
    where: { email: { equals: newEmail, mode: "insensitive" }, NOT: { id: user.id } },
    select: { id: true },
  });
  if (taken) throw new EmailInUseError();
}

/**
 * The actual switch, shared by the member flow (after their code checks
 * out) and the admin override: Clerk first (source of truth for sign-in,
 * same convention as role/tier sync), then our own row directly rather
 * than waiting on the user.updated webhook, then a heads-up to the old
 * address (and, for an admin change, a confirmation to the new one).
 * The webhook arriving later just re-writes the same value.
 */
export async function applyEmailChange(
  user: UserModel,
  newEmail: string,
  options: { changedByAdmin: boolean },
): Promise<UserModel> {
  await assertEmailAvailable(user, newEmail);
  const oldEmail = user.email;

  await setClerkPrimaryEmail(user.clerkUserId, newEmail);

  let updated: UserModel;
  try {
    updated = await db.user.update({ where: { id: user.id }, data: { email: newEmail } });
  } catch (error) {
    if ((error as { code?: string })?.code === "P2002") throw new EmailInUseError();
    throw error;
  }

  await redis.del(pendingKey(user.id)).catch(() => undefined);
  await enqueueProfileIndexSync(user.id);
  await sendEmailChangedNoticeEmail(oldEmail, newEmail, options.changedByAdmin);
  if (options.changedByAdmin) await sendEmailChangedConfirmationEmail(newEmail);
  return updated;
}

/** Step 1 of the member flow: remember the requested address and email it a code. Asking again replaces any earlier code. */
export async function startEmailChange(user: UserModel, newEmail: string): Promise<void> {
  await assertEmailAvailable(user, newEmail);

  const code = randomInt(0, 1_000_000).toString().padStart(6, "0");
  const pending: PendingChange = { newEmail, codeHash: hashCode(user.id, code), attempts: 0 };
  await redis.set(pendingKey(user.id), JSON.stringify(pending), "EX", CODE_TTL_SECONDS);

  const sent = await sendEmailChangeCodeEmail(newEmail, code);
  if (!sent.ok) {
    await redis.del(pendingKey(user.id));
    throw new EmailChangeError("We couldn't send a code to that address. Check it and try again.");
  }
}

/** Step 2: check the code; on a match, make the change. Returns the new address. */
export async function confirmEmailChange(user: UserModel, code: string): Promise<string> {
  const key = pendingKey(user.id);
  const raw = await redis.get(key);
  if (!raw) {
    throw new EmailChangeError("That code has expired. Start again to get a new one.");
  }
  const pending = JSON.parse(raw) as PendingChange;

  const expected = Buffer.from(pending.codeHash, "hex");
  const actual = Buffer.from(hashCode(user.id, code), "hex");
  if (!timingSafeEqual(expected, actual)) {
    pending.attempts += 1;
    if (pending.attempts >= MAX_CODE_ATTEMPTS) {
      await redis.del(key);
      throw new EmailChangeError("Too many wrong codes. Start again to get a new one.");
    }
    const ttl = await redis.ttl(key);
    await redis.set(key, JSON.stringify(pending), "EX", ttl > 0 ? ttl : CODE_TTL_SECONDS);
    throw new EmailChangeError("That code isn't right. Check the email and try again.");
  }

  await applyEmailChange(user, pending.newEmail, { changedByAdmin: false });
  return pending.newEmail;
}

/** The address a member is part-way through switching to, if any — so /settings can resume at the code step after a reload. */
export async function getPendingEmailChange(userId: string): Promise<string | null> {
  const raw = await redis.get(pendingKey(userId)).catch(() => null);
  if (!raw) return null;
  return (JSON.parse(raw) as PendingChange).newEmail;
}
