import "server-only";
import { db } from "@/lib/db";
import { redis } from "@/lib/redis";
import { rateLimit } from "@/lib/rate-limit";
import { checkClerkPassword, setClerkPrimaryEmail } from "@/lib/clerk-admin";
import {
  sendEmailChangeCodeEmail,
  sendEmailChangedConfirmationEmail,
  sendEmailChangedNoticeEmail,
} from "@/lib/email";
import { enqueueProfileIndexSync } from "@/lib/queues/search-index-queue";
import { recordAdminAction } from "@/lib/audit-server";
import type { UserModel } from "@/lib/generated/prisma/models/User";
import * as rules from "@/lib/email-change";
import { EmailInUseError, type EmailChangeDeps } from "@/lib/email-change";

export {
  EmailChangeError,
  EmailChangeRateLimitedError,
  EmailInUseError,
  WrongPasswordError,
} from "@/lib/email-change";

/** The real systems behind lib/email-change.ts's rules. Tests swap parts of this. */
export const emailChangeDeps: EmailChangeDeps<UserModel> = {
  kv: {
    get: (key) => redis.get(key),
    set: async (key, value, ttlSeconds) => {
      await redis.set(key, value, "EX", ttlSeconds);
    },
    del: async (key) => {
      await redis.del(key);
    },
    ttl: (key) => redis.ttl(key),
  },
  rateLimit: (key, limit, windowSeconds) => rateLimit(key, { limit, windowSeconds }),
  users: {
    emailTakenByOther: async (email, exceptUserId) =>
      (await db.user.count({
        where: { email: { equals: email, mode: "insensitive" }, NOT: { id: exceptUserId } },
      })) > 0,
    updateEmail: async (userId, email) => {
      try {
        return await db.user.update({ where: { id: userId }, data: { email } });
      } catch (error) {
        if ((error as { code?: string })?.code === "P2002") throw new EmailInUseError();
        throw error;
      }
    },
  },
  clerk: { setPrimaryEmail: setClerkPrimaryEmail, checkPassword: checkClerkPassword },
  mail: {
    sendCode: sendEmailChangeCodeEmail,
    sendChangedNotice: sendEmailChangedNoticeEmail,
    sendChangedConfirmation: sendEmailChangedConfirmationEmail,
  },
  indexSync: enqueueProfileIndexSync,
};

export function requestEmailChange(user: UserModel, input: { newEmail: string; currentPassword?: string }) {
  return rules.requestEmailChange(emailChangeDeps, user, input);
}

export function confirmEmailChange(user: UserModel, code: string) {
  return rules.confirmEmailChange(emailChangeDeps, user, code);
}

/** The address a member is part-way through switching to, if any — so /settings can resume at the code step after a reload. */
export function getPendingEmailChange(userId: string) {
  return rules.getPendingEmailChange(emailChangeDeps, userId);
}

/**
 * Admin override from /admin/users/[id]: no code, takes effect at once,
 * and is written to the admin audit log as user.email_changed.
 */
export async function adminChangeMemberEmail(
  admin: { id: string },
  target: UserModel,
  newEmail: string,
  deps: EmailChangeDeps<UserModel> = emailChangeDeps,
): Promise<UserModel> {
  const updated = await rules.applyEmailChange(deps, target, newEmail, { changedByAdmin: true });
  await recordAdminAction({
    actorId: admin.id,
    action: "user.email_changed",
    entityType: "User",
    entityId: target.id,
    metadata: { from: target.email, to: updated.email },
  });
  return updated;
}
