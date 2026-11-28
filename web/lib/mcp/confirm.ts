// Two-step confirmation for MCP write tools (docs/mcp-design.md §6). Pure:
// storage comes in through a tiny key-value interface (Redis in production,
// a Map in unit tests), so the token rules are tested without Redis.
//
// 1. Preview call (no token): the tool validates and describes the write,
//    and we mint a short-lived, single-use token bound to the member, the
//    tool and the exact arguments.
// 2. Commit call (same arguments + token): the token is consumed atomically;
//    any argument change, a different member/tool, expiry or reuse fails.
// A committed result is remembered under the token (and under an optional
// client idempotency key) for 24h, so a retried commit returns the same
// result instead of writing twice.
import { createHash, randomBytes } from "node:crypto";

export const CONFIRMATION_TTL_SECONDS = 10 * 60;
export const DONE_TTL_SECONDS = 24 * 60 * 60;

export type ConfirmStore = {
  /** Set with a TTL. */
  set(key: string, value: string, ttlSeconds: number): Promise<void>;
  get(key: string): Promise<string | null>;
  /** Atomic get-and-delete. */
  take(key: string): Promise<string | null>;
};

export type PendingConfirmation = { userId: string; tool: string; argsHash: string };

/** Stable hash of the write's arguments, ignoring key order and the confirmation fields themselves. */
export function hashArgs(args: Record<string, unknown>): string {
  const canonical = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(canonical);
    if (value && typeof value === "object") {
      return Object.fromEntries(
        Object.keys(value as Record<string, unknown>)
          .filter((key) => key !== "confirmationToken" && key !== "idempotencyKey")
          .sort()
          .filter((key) => (value as Record<string, unknown>)[key] !== undefined)
          .map((key) => [key, canonical((value as Record<string, unknown>)[key])]),
      );
    }
    return value;
  };
  return createHash("sha256").update(JSON.stringify(canonical(args))).digest("hex");
}

const pendingKey = (token: string) => `mcp:confirm:${token}`;
const doneKey = (token: string) => `mcp:confirm-done:${token}`;
const idempotencyKeyFor = (userId: string, tool: string, key: string) => `mcp:idem:${userId}:${tool}:${key}`;

export async function issueConfirmation(
  store: ConfirmStore,
  pending: PendingConfirmation,
  now = Date.now(),
): Promise<{ token: string; expiresAt: string }> {
  const token = randomBytes(24).toString("base64url");
  await store.set(pendingKey(token), JSON.stringify(pending), CONFIRMATION_TTL_SECONDS);
  return { token, expiresAt: new Date(now + CONFIRMATION_TTL_SECONDS * 1000).toISOString() };
}

export type ConsumeResult =
  | { kind: "replay"; result: unknown }
  | { kind: "ok" }
  | { kind: "invalid"; reason: string };

/**
 * Decides whether a commit call may proceed. A replay of an already-committed
 * token or idempotency key returns its stored result; otherwise the token is
 * consumed (single use) and must match this member, tool and arguments.
 */
export async function consumeConfirmation(
  store: ConfirmStore,
  params: { token: string; userId: string; tool: string; argsHash: string; idempotencyKey?: string },
): Promise<ConsumeResult> {
  const replay = await store.get(doneKey(params.token));
  if (replay) return { kind: "replay", result: JSON.parse(replay) };
  if (params.idempotencyKey) {
    const byKey = await store.get(idempotencyKeyFor(params.userId, params.tool, params.idempotencyKey));
    if (byKey) return { kind: "replay", result: JSON.parse(byKey) };
  }

  const raw = await store.take(pendingKey(params.token));
  if (!raw) {
    return { kind: "invalid", reason: "This confirmation has expired or was already used. Call the tool again without a confirmationToken to get a fresh preview." };
  }
  const pending = JSON.parse(raw) as PendingConfirmation;
  if (pending.userId !== params.userId || pending.tool !== params.tool) {
    return { kind: "invalid", reason: "This confirmation token belongs to a different action." };
  }
  if (pending.argsHash !== params.argsHash) {
    return {
      kind: "invalid",
      reason: "The details changed after the preview. Call the tool again without a confirmationToken so the member can confirm the new details.",
    };
  }
  return { kind: "ok" };
}

export async function rememberCommit(
  store: ConfirmStore,
  params: { token: string; userId: string; tool: string; idempotencyKey?: string; result: unknown },
): Promise<void> {
  const value = JSON.stringify(params.result);
  await store.set(doneKey(params.token), value, DONE_TTL_SECONDS);
  if (params.idempotencyKey) {
    await store.set(idempotencyKeyFor(params.userId, params.tool, params.idempotencyKey), value, DONE_TTL_SECONDS);
  }
}

/** In-memory store for tests. */
export function memoryStore(): ConfirmStore & { size: () => number } {
  const map = new Map<string, string>();
  return {
    async set(key, value) {
      map.set(key, value);
    },
    async get(key) {
      return map.get(key) ?? null;
    },
    async take(key) {
      const value = map.get(key) ?? null;
      map.delete(key);
      return value;
    },
    size: () => map.size,
  };
}
