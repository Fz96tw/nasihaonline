import Link from "next/link";
import { Sparkles } from "lucide-react";
import type { UserModel } from "@/lib/generated/prisma/models/User";
import { getActivityWraps } from "@/lib/wrap-server";
import { wrapHref } from "@/lib/wrap-slides";

/**
 * "Your Nasiha Wraps" on All My Activity (PRD §4.21): every wrap that has
 * opened to the member (live or ended), so it stays reachable after the
 * dashboard card and What's New row are gone. Withdrawn wraps never appear.
 * Rendered in its own <Suspense>; if loading fails the list is simply left out.
 */
export async function ActivityWraps({ user }: { user: UserModel }) {
  let wraps: Awaited<ReturnType<typeof getActivityWraps>>;
  try {
    wraps = await getActivityWraps(user);
  } catch (error) {
    console.error("[wrap] loading All My Activity wraps failed; leaving them out", error);
    return null;
  }
  if (wraps.length === 0) return null;
  return (
    <section aria-labelledby="activity-wraps" className="flex flex-col gap-2">
      <h2 id="activity-wraps" className="text-sm font-semibold uppercase tracking-wide text-muted-foreground">
        Your Nasiha Wraps
      </h2>
      <ul className="flex flex-col gap-2">
        {wraps.map((wrap) => (
          <li key={wrap.id}>
            <Link
              href={wrapHref(wrap.id, "activity")}
              className="flex items-center gap-3 rounded-[10px] border px-4 py-3 font-medium text-primary active:bg-muted"
            >
              <Sparkles className="h-4 w-4 shrink-0" aria-hidden="true" />
              {wrap.title} wrap
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}
