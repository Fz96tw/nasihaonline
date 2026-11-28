import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { McpSwitchForm } from "@/components/admin/mcp-switch-form";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { getSessionUser } from "@/lib/auth";
import { isMcpEnabledSiteWide } from "@/lib/mcp/authenticate-server";
import { getMcpUsage } from "@/lib/mcp/usage-server";

export const metadata: Metadata = { title: "AI Assistants" };

function percent(value: number) {
  return `${(value * 100).toFixed(value > 0 && value < 0.01 ? 2 : 1)}%`;
}

/**
 * /admin/ai-assistants — the site-wide switch for members' AI assistant
 * (MCP) access plus basic usage (objective 10): connected members, calls per
 * tool, error and refusal rates over the last 30 days. Data comes from
 * McpClientGrant and McpCallLog (no content is stored there).
 */
export default async function AdminAiAssistantsPage() {
  const user = await getSessionUser();
  if (!user) redirect("/sign-in");
  if (user.role !== "admin") {
    return (
      <main className="flex min-h-screen flex-col items-center justify-center gap-2 p-8">
        <h1 className="text-3xl font-bold tracking-tight">Forbidden</h1>
        <p className="text-muted-foreground">You don&apos;t have access to this page.</p>
      </main>
    );
  }

  const [enabled, usage] = await Promise.all([isMcpEnabledSiteWide(), getMcpUsage(30)]);
  const stats = [
    { label: "Members with a connected assistant", value: usage.connectedMembers.toLocaleString() },
    { label: "Members active (30 days)", value: usage.activeMembers.toLocaleString() },
    { label: "Tool calls (30 days)", value: usage.totalCalls.toLocaleString() },
    { label: "Error rate", value: percent(usage.errorRate) },
  ];

  return (
    <main className="mx-auto flex min-h-screen w-full max-w-4xl flex-col gap-6 p-8">
      <div>
        <Link href="/admin" className="text-sm text-muted-foreground hover:underline">
          ← Back to Admin
        </Link>
        <h1 className="mt-2 text-3xl font-bold tracking-tight">AI Assistants</h1>
        <p className="text-muted-foreground">
          Members can connect their own AI assistant (Claude, ChatGPT, …) to NASIHA. It sees only what they can see,
          and every action is confirmed by the member. <Link href="/ai-assistants" className="underline">Member guide</Link>
          {" · "}
          <Link href="/admin/activity?domain=ai" className="underline">
            Activity log
          </Link>
        </p>
      </div>

      <Card>
        <CardHeader>
          <CardTitle>Access</CardTitle>
          <CardDescription>Turning this off refuses every AI assistant request at once. Members&apos; connections stay in place.</CardDescription>
        </CardHeader>
        <CardContent>
          <McpSwitchForm initialEnabled={enabled} />
        </CardContent>
      </Card>

      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        {stats.map((stat) => (
          <Card key={stat.label}>
            <CardContent className="flex flex-col gap-1 p-4">
              <span className="text-2xl font-bold">{stat.value}</span>
              <span className="text-xs text-muted-foreground">{stat.label}</span>
            </CardContent>
          </Card>
        ))}
      </div>

      <Card>
        <CardHeader>
          <CardTitle>Calls per tool (last 30 days)</CardTitle>
          <CardDescription>
            Refused = not permitted, not visible or invalid input ({percent(usage.refusedRate)} of calls). Rate-limited:{" "}
            {percent(usage.rateLimitedRate)}. &ldquo;Previews&rdquo; are write previews waiting for the member&apos;s confirmation.
          </CardDescription>
        </CardHeader>
        <CardContent className="overflow-x-auto">
          {usage.tools.length === 0 ? (
            <p className="text-sm text-muted-foreground">No AI assistant activity yet.</p>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Tool</TableHead>
                  <TableHead className="text-right">Calls</TableHead>
                  <TableHead className="text-right">Previews</TableHead>
                  <TableHead className="text-right">Refused</TableHead>
                  <TableHead className="text-right">Rate-limited</TableHead>
                  <TableHead className="text-right">Errors</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {usage.tools.map((tool) => (
                  <TableRow key={tool.tool}>
                    <TableCell className="font-mono text-xs">{tool.tool}</TableCell>
                    <TableCell className="text-right">{tool.calls}</TableCell>
                    <TableCell className="text-right">{tool.pendingConfirmation}</TableCell>
                    <TableCell className="text-right">{tool.refused}</TableCell>
                    <TableCell className="text-right">{tool.rateLimited}</TableCell>
                    <TableCell className="text-right">{tool.errors}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>
    </main>
  );
}
