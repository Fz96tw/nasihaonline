"use client";

import { useEffect } from "react";
import type { InterestArea, OpenToTag } from "@/lib/generated/prisma/enums";
import { useDirectoryFilters } from "@/lib/stores/directory-filters";

/**
 * Applies /members?openTo=…&interest=… to the Directory's filter store once,
 * on arrival (§4.19 — Your Nasiha's "Find a mentor" / "Members looking for
 * guidance" links). The values are already validated server-side. Renders
 * nothing; after this the filters are the member's own to change.
 */
export function DirectoryLinkFilters({ interestAreas, openTo }: { interestAreas: InterestArea[]; openTo: OpenToTag[] }) {
  const applyLinkFilters = useDirectoryFilters((state) => state.applyLinkFilters);
  const key = `${interestAreas.join(",")}|${openTo.join(",")}`;
  useEffect(() => {
    applyLinkFilters({ interestAreas, openTo });
    // Keyed on the joined values so a re-render with equal arrays doesn't reapply.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, applyLinkFilters]);
  return null;
}
