// The wrapper every NASIHA MCP tool call goes through (docs/mcp-design.md §4
// conventions, §7.2, §7.3): permission check → rate limits → handler →
// audit log. Pure: db/redis access comes in through `deps`, so the whole
// pipeline is unit-tested without either.
import type { McpPermission } from "./access.ts";
import { limitRulesForCall, type LimitRule, type ToolKind } from "./limits.ts";

export type McpCallOutcome = "ok" | "denied" | "invalid" | "rate_limited" | "needs_confirmation" | "error";

/** A tool's answer: structured data for the client plus a short human summary. */
export type ToolOutput<T = unknown> = {
  data: T;
  text: string;
  /** The entity this call targeted, for the audit log (never its content). */
  target?: { type: string; id: string };
  /** For the confirmed-write preview step (§6). */
  outcome?: "ok" | "needs_confirmation";
};

/**
 * Thrown by a tool to refuse with a clear, member-facing message. Use
 * `notFound()` for anything the member can't see, so a restricted item's
 * existence never leaks.
 */
export class McpToolError extends Error {
  readonly outcome: Exclude<McpCallOutcome, "ok" | "needs_confirmation">;

  constructor(message: string, outcome: Exclude<McpCallOutcome, "ok" | "needs_confirmation"> = "invalid") {
    super(message);
    this.outcome = outcome;
  }
}

export const NOT_VISIBLE_MESSAGE = "Not found or not visible to you.";

export function notFound(): McpToolError {
  return new McpToolError(NOT_VISIBLE_MESSAGE, "denied");
}

export type ToolCallContext = {
  userId: string;
  clientId: string;
  permissions: McpPermission[];
};

export type RunnerDeps = {
  /** Increments `rule.key` and reports whether it is still within the limit. */
  rateLimit: (rule: LimitRule) => Promise<{ success: boolean; reset: number }>;
  /** Writes one McpCallLog row. Must never throw into the call. */
  log: (entry: {
    userId: string;
    clientId: string;
    tool: string;
    outcome: McpCallOutcome;
    targetType?: string;
    targetId?: string;
    durationMs: number;
  }) => Promise<void>;
  now?: () => number;
};

export type ToolSpec = {
  name: string;
  kind: ToolKind;
  permission: McpPermission;
};

export type CallToolResultShape = {
  content: { type: "text"; text: string }[];
  structuredContent?: Record<string, unknown>;
  isError?: boolean;
};

export const PERMISSION_LABELS: Record<McpPermission, string> = {
  member: "NASIHA members",
  self: "NASIHA members",
  steward: "Library Stewards and admins",
  admin: "NASIHA admins",
};

function errorResult(message: string): CallToolResultShape {
  return { content: [{ type: "text", text: message }], isError: true };
}

export async function runTool<T>(
  spec: ToolSpec,
  ctx: ToolCallContext,
  handler: () => Promise<ToolOutput<T>>,
  deps: RunnerDeps,
): Promise<CallToolResultShape> {
  const now = deps.now ?? Date.now;
  const started = now();
  let outcome: McpCallOutcome = "error";
  let target: ToolOutput["target"];

  try {
    if (!ctx.permissions.includes(spec.permission)) {
      outcome = "denied";
      return errorResult(
        `You don't have permission to use ${spec.name}: it's only available to ${PERMISSION_LABELS[spec.permission]}.`,
      );
    }

    for (const rule of limitRulesForCall({ userId: ctx.userId, clientId: ctx.clientId, kind: spec.kind })) {
      const result = await deps.rateLimit(rule);
      if (!result.success) {
        outcome = "rate_limited";
        const retryIn = Math.max(1, result.reset - Math.floor(now() / 1000));
        return errorResult(`Rate limit reached for NASIHA tools. Try again in ${retryIn} seconds.`);
      }
    }

    const output = await handler();
    outcome = output.outcome ?? "ok";
    target = output.target;
    return {
      content: [{ type: "text", text: output.text }],
      structuredContent: output.data as Record<string, unknown>,
    };
  } catch (error) {
    if (error instanceof McpToolError) {
      outcome = error.outcome;
      return errorResult(error.message);
    }
    outcome = "error";
    console.error(`[mcp] ${spec.name} failed`, error);
    return errorResult("Something went wrong on NASIHA's side. Please try again later.");
  } finally {
    try {
      await deps.log({
        userId: ctx.userId,
        clientId: ctx.clientId,
        tool: spec.name,
        outcome,
        targetType: target?.type,
        targetId: target?.id,
        durationMs: Math.max(0, Math.round(now() - started)),
      });
    } catch (error) {
      console.error("[mcp] failed to write McpCallLog", error);
    }
  }
}
