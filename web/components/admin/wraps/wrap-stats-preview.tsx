"use client";

import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableRow } from "@/components/ui/table";
import { InviteePicker } from "@/components/members/invitee-picker";
import { WRAP_PERSONA_LABELS, type WrapResult, type WrapStats } from "@/lib/wrap";
import { wrapHref } from "@/lib/wrap-slides";

type NumberKey = {
  [K in keyof WrapStats]: WrapStats[K] extends number ? K : never;
}[keyof WrapStats];

const ROWS: [NumberKey, string][] = [
  ["sessionsHosted", "Sessions hosted"],
  ["sessionsAttended", "Sessions attended"],
  ["conferenceMinutes", "Minutes in Nasiha Conference"],
  ["oneOnOnes", "1:1 meetings"],
  ["hoursEarned", "Knowledge Hours earned"],
  ["hoursSpent", "Knowledge Hours spent"],
  ["libraryItems", "Library items shared"],
  ["forumThreads", "Forum threads started"],
  ["forumReplies", "Forum replies"],
  ["peerReviews", "Peer reviews given"],
  ["reviewItemsSubmitted", "Items submitted for peer review"],
  ["opensOfWork", "Opens of their work by others"],
  ["newFollowers", "New followers"],
];

function StatsTable({ result }: { result: WrapResult | "loading" | "error" }) {
  if (result === "loading") return <p className="text-sm text-muted-foreground">Loading stats…</p>;
  if (result === "error") return <p className="text-sm text-destructive">Couldn&apos;t load these stats.</p>;
  if (result.status !== "ready") return <p className="text-sm text-muted-foreground">These stats aren&apos;t ready yet. Try again shortly.</p>;
  const { stats } = result;
  return (
    <Table>
      <TableBody>
        {ROWS.map(([key, label]) => (
          <TableRow key={key}>
            <TableCell>{label}</TableCell>
            <TableCell className="text-right tabular-nums">{stats[key]}</TableCell>
          </TableRow>
        ))}
        <TableRow>
          <TableCell>Top topics</TableCell>
          <TableCell className="text-right">{stats.topTopics.join(", ") || "None"}</TableCell>
        </TableRow>
        <TableRow>
          <TableCell>Top people</TableCell>
          <TableCell className="text-right">{stats.topPeople.map((p) => p.name).join(", ") || "None"}</TableCell>
        </TableRow>
        <TableRow>
          <TableCell>Persona</TableCell>
          <TableCell className="text-right">{WRAP_PERSONA_LABELS[stats.persona]}</TableCell>
        </TableRow>
      </TableBody>
    </Table>
  );
}

/** Opens the member-facing slides (part 2) in a new tab; admins can view any member's, in any state. */
function SlidesLink({ href }: { href: string }) {
  return (
    <a href={href} target="_blank" rel="noopener" className="text-sm font-medium text-primary underline">
      View as slides
    </a>
  );
}

async function fetchStats(wrapId: string, userId: string): Promise<WrapResult> {
  const res = await fetch(`/api/admin/wraps/${wrapId}/stats?userId=${encodeURIComponent(userId)}`);
  if (!res.ok) throw new Error();
  return res.json();
}

/**
 * Admin preview of a wrap's numbers, as a plain table: the admin's own, and
 * any member's by lookup, each with a link to view it as slides. Works in
 * every state, before launch included;
 * looking a member up computes and caches their stats like a real view does.
 */
export function WrapStatsPreview({ wrapId, adminId }: { wrapId: string; adminId: string }) {
  const [own, setOwn] = useState<WrapResult | "loading" | "error">("loading");
  const [lookupIds, setLookupIds] = useState<string[]>([]);
  const [lookup, setLookup] = useState<WrapResult | "loading" | "error" | null>(null);

  useEffect(() => {
    fetchStats(wrapId, adminId).then(setOwn, () => setOwn("error"));
  }, [wrapId, adminId]);

  const memberId = lookupIds[lookupIds.length - 1];

  async function look() {
    if (!memberId) return;
    setLookup("loading");
    try {
      setLookup(await fetchStats(wrapId, memberId));
    } catch {
      setLookup("error");
    }
  }

  return (
    <div className="grid gap-6 md:grid-cols-2">
      <div className="flex flex-col gap-2">
        <h3 className="font-semibold">Your stats</h3>
        <StatsTable result={own} />
        <SlidesLink href={wrapHref(wrapId, "admin")} />
      </div>
      <div className="flex flex-col gap-2">
        <h3 className="font-semibold">Look up a member</h3>
        <InviteePicker
          value={memberId ? [memberId] : []}
          onChange={(ids) => {
            setLookupIds(ids.slice(-1));
            setLookup(null);
          }}
        />
        <div>
          <Button variant="outline" size="sm" onClick={look} disabled={!memberId}>
            Show stats
          </Button>
        </div>
        {lookup && <StatsTable result={lookup} />}
        {lookup && memberId && <SlidesLink href={wrapHref(wrapId, "admin", memberId)} />}
      </div>
    </div>
  );
}
