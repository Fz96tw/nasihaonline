"use client";

import { useEffect, useState } from "react";
import { Plus } from "lucide-react";
import { Avatar } from "@/components/ui/avatar";
import { Button } from "@/components/ui/button";
import type { SuggestedReviewer } from "@/lib/review";

/**
 * "Suggested reviewers" under the invite picker: Directory members whose
 * profile skills match the expertise picked on the Basics step, best match
 * first. Re-fetched whenever the requested skills change; members already
 * invited are left out server-side so the list refills as you add people.
 */
export function SuggestedReviewers({
  skillIds,
  invitedUserIds,
  onAdd,
  onEditSkills,
}: {
  skillIds: string[];
  invitedUserIds: string[];
  onAdd: (reviewer: SuggestedReviewer) => void;
  /** Jump back to the Basics step, where the expertise is chosen. */
  onEditSkills: () => void;
}) {
  const [reviewers, setReviewers] = useState<SuggestedReviewer[] | null>(null);
  const skillKey = skillIds.join(",");
  const excludeKey = invitedUserIds.join(",");

  useEffect(() => {
    if (!skillKey) {
      setReviewers(null);
      return;
    }
    let cancelled = false;
    const params = new URLSearchParams();
    skillKey.split(",").forEach((id) => params.append("skillIds", id));
    if (excludeKey) excludeKey.split(",").forEach((id) => params.append("exclude", id));
    const timeout = setTimeout(async () => {
      try {
        const res = await fetch(`/api/review-feedback/suggested-reviewers?${params}`);
        if (!res.ok || cancelled) return;
        const payload = await res.json();
        if (!cancelled) setReviewers(Array.isArray(payload?.reviewers) ? payload.reviewers : []);
      } catch {
        if (!cancelled) setReviewers([]);
      }
    }, 150);
    return () => {
      cancelled = true;
      clearTimeout(timeout);
    };
  }, [skillKey, excludeKey]);

  if (!skillKey) {
    return (
      <p className="text-sm text-muted-foreground">
        Want suggestions?{" "}
        <button type="button" className="font-medium text-primary underline-offset-4 hover:underline" onClick={onEditSkills}>
          Add the expertise you&apos;re looking for
        </button>{" "}
        and we&apos;ll list members who have it.
      </p>
    );
  }

  if (reviewers === null) return <p className="text-sm text-muted-foreground">Finding members with matching skills…</p>;

  if (reviewers.length === 0) {
    return (
      <p className="text-sm text-muted-foreground">
        {invitedUserIds.length > 0
          ? "No other members with those skills — search by name above to invite anyone else."
          : "No members list those skills on their profile yet — search by name above instead."}
      </p>
    );
  }

  return (
    <div className="flex flex-col gap-2">
      <p className="text-sm font-medium">Suggested reviewers</p>
      <ul className="flex flex-col divide-y rounded-md border">
        {reviewers.map((reviewer) => (
          <li key={reviewer.id} className="flex items-center gap-3 px-3 py-2">
            <Avatar name={reviewer.name ?? "Member"} src={reviewer.avatarUrl} size="sm" />
            <div className="min-w-0 flex-1">
              <p className="truncate text-sm font-medium">{reviewer.name}</p>
              <p className="truncate text-xs text-muted-foreground">
                {reviewer.titleSpecialty ? `${reviewer.titleSpecialty} · ` : ""}
                {reviewer.matchedSkills.join(", ")}
              </p>
            </div>
            <Button type="button" size="sm" variant="outline" onClick={() => onAdd(reviewer)} aria-label={`Invite ${reviewer.name}`}>
              <Plus className="h-4 w-4" />
              Invite
            </Button>
          </li>
        ))}
      </ul>
    </div>
  );
}
