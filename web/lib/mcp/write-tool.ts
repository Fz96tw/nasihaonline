import "server-only";
import { z } from "zod";
import { redis } from "@/lib/redis";
import { rateLimit } from "@/lib/rate-limit";
import {
  consumeConfirmation,
  hashArgs,
  issueConfirmation,
  rememberCommit,
  type ConfirmStore,
} from "@/lib/mcp/confirm";
import { coldOutreachRule, writeCommitRule, type LimitRule } from "@/lib/mcp/limits";
import { McpToolError, type ToolOutput } from "@/lib/mcp/runner";
import { defineTool, type McpToolContext, type McpToolDefinition, type ToolAnnotations } from "@/lib/mcp/tool";
import type { McpPermission } from "@/lib/mcp/access";

// Write tools (objective 6, docs/mcp-design.md §6): every write is two calls.
// The first (no confirmationToken) validates exactly as the commit will,
// writes nothing, and returns a plain-language preview + token. The second
// (same arguments + token) re-validates and performs the write through the
// same lib/*-server.ts function the web app's route uses, so DB state,
// notifications and emails are identical.

export const redisConfirmStore: ConfirmStore = {
  async set(key, value, ttlSeconds) {
    await redis.set(key, value, "EX", ttlSeconds);
  },
  get: (key) => redis.get(key),
  take: (key) => redis.getdel(key),
};

export const confirmationInput = {
  confirmationToken: z
    .string()
    .max(200)
    .optional()
    .describe("Leave empty on the first call to get a preview. Only after the member explicitly agrees, call again with exactly the same arguments plus this token."),
  idempotencyKey: z.string().max(100).optional().describe("Optional client key; retrying a commit with the same key never writes twice."),
};

export const writeOutputSchema = z.object({
  status: z.enum(["needs_confirmation", "done"]),
  preview: z.string().optional(),
  details: z.record(z.string(), z.unknown()).optional(),
  confirmationToken: z.string().optional(),
  expiresAt: z.string().optional(),
  result: z.record(z.string(), z.unknown()).optional(),
  replayed: z.boolean().optional(),
});

export type WritePreview = {
  /** One or two plain sentences the member must agree to. */
  preview: string;
  /** Structured facts behind the preview (recipient, cost, …). */
  details: Record<string, unknown>;
  /** True when this write starts contact with a member the caller has never talked to (cold-outreach limit). */
  coldOutreach?: boolean;
  target?: { type: string; id: string };
};

export type WriteCommit = {
  result: Record<string, unknown>;
  text: string;
  target?: { type: string; id: string };
};

type Deps = { store: ConfirmStore; rateLimit: (rule: LimitRule) => Promise<{ success: boolean; reset: number }> };

const defaultDeps: Deps = {
  store: redisConfirmStore,
  rateLimit: (rule) => rateLimit(rule.key, { limit: rule.limit, windowSeconds: rule.windowSeconds }),
};

async function enforce(rule: LimitRule, deps: Deps, message: string) {
  const result = await deps.rateLimit(rule);
  if (!result.success) {
    const retryIn = Math.max(1, result.reset - Math.floor(Date.now() / 1000));
    throw new McpToolError(`${message} Try again in about ${Math.ceil(retryIn / 60)} minutes.`, "rate_limited");
  }
}

export function defineWriteTool<Input extends z.ZodObject>(spec: {
  name: string;
  permission: McpPermission;
  title: string;
  description: string;
  inputSchema: Input;
  annotations?: ToolAnnotations;
  /** Validate + describe. Must not write anything. Runs on both calls. */
  prepare: (args: Omit<z.infer<Input>, "confirmationToken" | "idempotencyKey">, ctx: McpToolContext) => Promise<WritePreview>;
  /** Perform the write. Only ever reached with a valid, unused token. */
  commit: (
    args: Omit<z.infer<Input>, "confirmationToken" | "idempotencyKey">,
    ctx: McpToolContext,
    prepared: WritePreview,
  ) => Promise<WriteCommit>;
  deps?: Deps;
}): McpToolDefinition<Input> {
  const deps = spec.deps ?? defaultDeps;
  return defineTool({
    name: spec.name,
    kind: "write",
    permission: spec.permission,
    title: spec.title,
    description: `${spec.description} Two steps: call once to get a preview, show it to the member, and only call again with the confirmationToken after they explicitly agree.`,
    inputSchema: spec.inputSchema,
    outputSchema: writeOutputSchema,
    annotations: { readOnlyHint: false, openWorldHint: false, ...spec.annotations },
    async handler(rawArgs, ctx): Promise<ToolOutput> {
      const { confirmationToken, idempotencyKey, ...args } = rawArgs as Record<string, unknown> & {
        confirmationToken?: string;
        idempotencyKey?: string;
      };
      const typedArgs = args as Omit<z.infer<Input>, "confirmationToken" | "idempotencyKey">;
      const userId = ctx.member.user.id;
      const argsHash = hashArgs(args);

      if (!confirmationToken) {
        const prepared = await spec.prepare(typedArgs, ctx);
        const { token, expiresAt } = await issueConfirmation(deps.store, { userId, tool: spec.name, argsHash });
        return {
          outcome: "needs_confirmation",
          data: { status: "needs_confirmation", preview: prepared.preview, details: prepared.details, confirmationToken: token, expiresAt },
          text: `${prepared.preview}\n\nNothing has been sent or saved yet. Ask the member to confirm; only if they agree, call ${spec.name} again with the same arguments and confirmationToken.`,
          target: prepared.target,
        };
      }

      const consumed = await consumeConfirmation(deps.store, { token: confirmationToken, userId, tool: spec.name, argsHash, idempotencyKey });
      if (consumed.kind === "replay") {
        const stored = consumed.result as { result: Record<string, unknown>; text: string; target?: { type: string; id: string } };
        return {
          data: { status: "done", result: stored.result, replayed: true },
          text: `${stored.text} (Already done earlier — nothing was sent again.)`,
          target: stored.target,
        };
      }
      if (consumed.kind === "invalid") throw new McpToolError(consumed.reason);

      // Re-validate at commit time: permissions or the target may have changed.
      const prepared = await spec.prepare(typedArgs, ctx);
      await enforce(writeCommitRule(userId), deps, "You've reached the hourly limit for actions through AI assistants.");
      if (prepared.coldOutreach) {
        await enforce(coldOutreachRule(userId), deps, "You've reached today's limit for contacting new members through AI assistants.");
      }

      const committed = await spec.commit(typedArgs, ctx, prepared);
      await rememberCommit(deps.store, { token: confirmationToken, userId, tool: spec.name, idempotencyKey, result: committed });
      return { data: { status: "done", result: committed.result }, text: committed.text, target: committed.target };
    },
  });
}
