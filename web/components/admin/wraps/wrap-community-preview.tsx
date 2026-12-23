import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import type { WrapCommunityStats } from "@/lib/wrap";
import { COMMUNITY_FIGURES, COMMUNITY_MAX_FIGURES, COMMUNITY_MIN_FIGURES, communitySlide } from "@/lib/wrap-slides";

/**
 * Admin preview of the "Together, we…" slide (PRD §4.21): every community
 * figure with its minimum and whether it will be shown, and whether the
 * slide appears at all. Totals only, the same for every member.
 */
export function WrapCommunityPreview({ community }: { community: WrapCommunityStats | null }) {
  if (!community) {
    return <p className="text-sm text-muted-foreground">The community totals aren&apos;t ready yet. Reload the page to try again.</p>;
  }
  const slide = communitySlide(community);
  const shown = new Set(slide?.stats.map((s) => s.label) ?? []);
  return (
    <div className="flex flex-col gap-3">
      <p className="text-sm font-medium">
        {slide
          ? "Members will see the “Together, we…” slide after their summary card."
          : `The “Together, we…” slide won't appear: it needs at least ${COMMUNITY_MIN_FIGURES} figures at or above their minimums.`}
      </p>
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>Figure</TableHead>
            <TableHead className="text-right">Total</TableHead>
            <TableHead className="text-right">Minimum</TableHead>
            <TableHead className="text-right">On the slide</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {COMMUNITY_FIGURES.map((f) => (
            <TableRow key={f.key}>
              <TableCell>{f.label}</TableCell>
              <TableCell className="text-right tabular-nums">{community[f.key]}</TableCell>
              <TableCell className="text-right tabular-nums">{f.min}</TableCell>
              <TableCell className="text-right">{shown.has(f.label) ? "Yes" : "No"}</TableCell>
            </TableRow>
          ))}
          <TableRow>
            <TableCell>Top topic</TableCell>
            <TableCell className="text-right" colSpan={3}>
              {community.topTopic ?? "None"}
            </TableCell>
          </TableRow>
        </TableBody>
      </Table>
      <p className="text-xs text-muted-foreground">At most {COMMUNITY_MAX_FIGURES} figures show, in this order.</p>
    </div>
  );
}
