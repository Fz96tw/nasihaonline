import { db } from "@/lib/db";
import type { UserModel } from "@/lib/generated/prisma/models/User";

/**
 * Stamps lastActiveAt (shown as "Last seen" on /admin/users) — throttled
 * to once per LAST_ACTIVE_THROTTLE_MS since getSessionUser (web) and
 * authenticateMcpRequest (AI assistants, lib/mcp/authenticate-server.ts) run on every
 * authenticated request and per-request precision isn't needed. Best-effort,
 * same as maybeSendWelcomeAnnouncement: must never break sign-in. Fired
 * without awaiting (unlike maybeSendWelcomeAnnouncement) — its own try/catch
 * already prevents an unhandled rejection, and this app runs as a long-lived
 * Node process (docker-compose's app/worker services, not serverless/edge),
 * so the write still completes in the background after the response is sent.
 */
const LAST_ACTIVE_THROTTLE_MS = 5 * 60 * 1000;

export async function touchLastActive(user: UserModel): Promise<void> {
  if (user.lastActiveAt && Date.now() - user.lastActiveAt.getTime() < LAST_ACTIVE_THROTTLE_MS) return;
  try {
    await db.user.update({ where: { id: user.id }, data: { lastActiveAt: new Date() } });
  } catch (error) {
    console.error("Failed to update lastActiveAt", error);
  }
}
