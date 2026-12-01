import { LocalDateTime } from "@/components/local-date-time";
import type { ApplicantAccountActivity } from "@/lib/applications";

/**
 * "Did this approved applicant actually come back?" — shared by the
 * applications list and detail pages. `activity` is undefined when no
 * account exists for the applicant's email (they never accepted the invite).
 */
export function ApplicantLastLogin({
  activity,
  dateOnly = false,
}: {
  activity: ApplicantAccountActivity | undefined;
  dateOnly?: boolean;
}) {
  if (!activity) return <span className="text-amber-700 dark:text-amber-400">Never signed up</span>;
  if (!activity.lastActiveAt) {
    return (
      <span title="Account exists but no activity has been recorded since">
        Signed up <LocalDateTime iso={activity.createdAt.toISOString()} dateOnly />, no activity since
      </span>
    );
  }
  return <LocalDateTime iso={activity.lastActiveAt.toISOString()} dateOnly={dateOnly} />;
}
