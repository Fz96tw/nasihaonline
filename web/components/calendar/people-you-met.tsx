import Link from "next/link";
import { Avatar } from "@/components/ui/avatar";
import { memberLocation } from "@/lib/cities";
import type { DirectoryMember } from "@/lib/members";
import type { EventGuestMet } from "@/lib/events-server";
import { GuestHelloButton } from "@/components/calendar/guest-hello-button";

const MAX_SHOWN = 12;

// Compact cards, like the Directory's: a member card is one link to their
// profile, where Follow/Message live — no per-card buttons, which didn't fit
// beside the name in a two-column grid and wrapped under every card.
const CARD_CLASS = "flex min-w-0 items-center gap-3 rounded-[10px] border p-3";

/**
 * Post-event list of the other members who took part (see
 * getPeopleYouMetAtEvent for who qualifies and the privacy gate), each
 * linking to their profile, then the external (email) guests who came, by
 * name only (no profile to link to, and their email stays private to the
 * host), each with a "Say hello" that NASIHA emails on the member's behalf
 * (GuestHelloButton). Renders nothing when there's
 * nobody to show.
 */
export function PeopleYouMet({
  members,
  guests,
  eventId,
  occurrence,
  viewerEmail,
}: {
  members: DirectoryMember[];
  guests: EventGuestMet[];
  eventId: string;
  /** The session's start (ISO) — which occurrence a "Say hello" is about. */
  occurrence: string;
  viewerEmail: string;
}) {
  if (members.length === 0 && guests.length === 0) return null;

  const shown = members.slice(0, MAX_SHOWN);
  const rest = members.length - shown.length;

  return (
    <section aria-labelledby="people-you-met" className="border-t pt-8">
      <h2 id="people-you-met" className="text-lg font-semibold">
        People you met here
      </h2>
      <p className="mb-4 text-sm text-muted-foreground">
        Others who took part in this event — a good moment to say hello.
      </p>
      {shown.length > 0 && (
        <ul className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          {shown.map((member) => {
            const name = member.name ?? "NASIHA Member";
            const subtitle = [member.titleSpecialty, memberLocation(member)].filter(Boolean).join(" · ");
            return (
              <li key={member.id}>
                <Link
                  href={`/members/${member.id}`}
                  aria-label={`View ${name}'s profile`}
                  className={`${CARD_CLASS} transition-colors hover:bg-accent/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring`}
                >
                  <Avatar name={name} src={member.avatarUrl} size="sm" className="shrink-0" />
                  <div className="min-w-0">
                    <div className="truncate text-sm font-semibold">{name}</div>
                    {subtitle && <div className="truncate text-xs text-muted-foreground">{subtitle}</div>}
                  </div>
                </Link>
              </li>
            );
          })}
        </ul>
      )}
      {rest > 0 && (
        <p className="mt-3 text-sm text-muted-foreground">
          and {rest} more — find them in the{" "}
          <Link href="/members" className="underline">
            Member Directory
          </Link>
          .
        </p>
      )}
      {guests.length > 0 && (
        <>
          <h3 className="mb-2 mt-6 text-xs font-semibold uppercase text-muted-foreground">Guests</h3>
          <ul className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            {guests.map((guest) => (
              <li key={guest.id} className={CARD_CLASS}>
                <Avatar name={guest.name ?? "Guest"} size="sm" className="shrink-0" />
                <div className="min-w-0 flex-1 truncate text-sm font-semibold">{guest.name ?? "Guest"}</div>
                <GuestHelloButton
                  eventId={eventId}
                  occurrence={occurrence}
                  guestId={guest.id}
                  guestName={guest.name ?? "this guest"}
                  senderEmail={viewerEmail}
                  initiallySent={guest.helloSent}
                />
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  );
}
