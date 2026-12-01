import "server-only";
import { z } from "zod";
import { getContributionHistory, getContributionSummary } from "@/lib/contributions-server";
import { defineTool } from "@/lib/mcp/tool";
import { page, pageInput, pageOutput } from "@/lib/mcp/tools/common";

// Knowledge Hours tools (docs/mcp-design.md §4.1): the acting member's own
// balance and ledger only (`self`) — there's no member-id input, so no one
// else's hours can be asked for. Read-only: confirming, adjusting or
// earning hours is never possible through MCP (§4.6).

export const hoursBalanceTool = defineTool({
  name: "hours_get_balance",
  kind: "read",
  permission: "self",
  title: "My NASIHA Knowledge Hours balance",
  description: "Your Knowledge Hours balance, lifetime earned and spent, and how many entries are waiting for confirmation.",
  inputSchema: z.object({}),
  outputSchema: z.object({
    balance: z.number(),
    lifetimeEarned: z.number(),
    lifetimeSpent: z.number(),
    pendingEntries: z.number().int(),
    tier: z.string().nullable(),
    url: z.string(),
  }),
  annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
  async handler(_args, ctx) {
    const { user } = ctx.member;
    const [summary, history] = await Promise.all([getContributionSummary(user.id), getContributionHistory(user.id)]);
    const pendingEntries = history.filter((entry) => entry.status === "pending").length;
    return {
      data: { ...summary, pendingEntries, tier: user.tier, url: `${ctx.siteUrl}/contributions` },
      text: `Balance: ${summary.balance} Knowledge Hours (earned ${summary.lifetimeEarned}, spent ${summary.lifetimeSpent})${
        pendingEntries ? `; ${pendingEntries} ${pendingEntries === 1 ? "entry" : "entries"} pending confirmation` : ""
      }.`,
    };
  },
});

export const hoursLedgerTool = defineTool({
  name: "hours_get_ledger",
  kind: "read",
  permission: "self",
  title: "My NASIHA Knowledge Hours ledger",
  description: "Your Knowledge Hours transactions, newest first: what each was for, hours (+earned / −spent) and status.",
  inputSchema: z.object({
    status: z.enum(["pending", "confirmed", "rejected"]).optional(),
    ...pageInput,
  }),
  outputSchema: z.object({
    entries: z.array(
      z.object({
        id: z.string(),
        date: z.string(),
        activity: z.string(),
        type: z.string(),
        hours: z.number(),
        status: z.string(),
        counterpart: z.string().nullable(),
        relatedTo: z.string().nullable(),
        rejectionReason: z.string().nullable(),
      }),
    ),
    ...pageOutput,
  }),
  annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
  async handler(args, ctx) {
    const history = await getContributionHistory(ctx.member.user.id);
    const filtered = args.status ? history.filter((entry) => entry.status === args.status) : history;
    const result = page(filtered, args);
    const entries = result.items.map((entry) => ({
      id: entry.id,
      date: entry.date,
      activity: entry.activity,
      type: entry.type,
      hours: entry.hours,
      status: entry.status,
      counterpart: entry.counterpartName,
      relatedTo: entry.event?.title ?? entry.libraryItem?.title ?? entry.meetingRequest?.topic ?? null,
      rejectionReason: entry.reason,
    }));
    return {
      data: { entries, nextCursor: result.nextCursor, total: result.total },
      text:
        entries.length === 0
          ? "No ledger entries."
          : entries.map((entry) => `${entry.date.slice(0, 10)} ${entry.hours > 0 ? "+" : ""}${entry.hours}h ${entry.activity} (${entry.status})`).join("\n"),
    };
  },
});
