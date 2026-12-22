import { Avatar } from "@/components/ui/avatar";
import type { FeedBannerParticipants } from "@/lib/feed";
import { cn } from "@/lib/utils";

/** Phones show this many participant faces over the banner, then "+N" (wider screens show all the slide carries). */
const MOBILE_BANNER_PARTICIPANTS = 4;

/**
 * Who's in a From the Web article's discussion, as overlapping faces in its image's top-right corner (the
 * carousel's slides and the per-article rows under the From the Web pill). Display only: the image sits inside
 * the link to the article, so the names are in the tooltip and the label instead. The image's wrapper must be
 * `relative`.
 */
export function BannerParticipants({ participants }: { participants: FeedBannerParticipants }) {
  const { people, total } = participants;
  const names = people.map((person) => person.name ?? "NASIHA Member");
  const desktopMore = total - people.length;
  const mobileMore = total - Math.min(people.length, MOBILE_BANNER_PARTICIPANTS);
  const label = `In the discussion: ${names.join(", ")}${desktopMore > 0 ? ` and ${desktopMore} more` : ""}`;
  const moreChip =
    "-ml-2 flex h-7 min-w-7 items-center justify-center rounded-full bg-white px-1.5 text-xs font-semibold text-neutral-800 shadow-md ring-2 ring-white";
  return (
    <div data-banner-participants className="absolute right-2 top-2 z-10 flex items-center sm:right-3 sm:top-3" title={label} aria-label={label} role="img">
      {people.map((person, index) => (
        <span
          key={person.id}
          className={cn(
            "inline-flex rounded-full shadow-md ring-2 ring-white",
            index > 0 && "-ml-2",
            index >= MOBILE_BANNER_PARTICIPANTS && "hidden sm:inline-flex",
          )}
        >
          <Avatar name={person.name ?? "NASIHA Member"} src={person.avatarUrl} size="xs" className="h-7 w-7 text-[10px]" />
        </span>
      ))}
      {mobileMore > 0 && <span className={cn(moreChip, "sm:hidden")}>+{mobileMore}</span>}
      {desktopMore > 0 && <span className={cn(moreChip, "hidden sm:flex")}>+{desktopMore}</span>}
    </div>
  );
}
