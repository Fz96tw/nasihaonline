import Link from "next/link";
import { Mail } from "lucide-react";
import { Avatar } from "@/components/ui/avatar";
import { MessageMemberButton } from "@/components/members/message-member-button";
import { FollowMemberButton } from "@/components/members/follow-member-button";
import { memberLocation } from "@/lib/cities";
import type { DirectoryMember } from "@/lib/members";
import type { EventGuestMet } from "@/lib/events-server";
import { buttonVariants } from "@/components/ui/button";

const MAX_SHOWN = 12;

/**
 * Post-event list of the other members who took part (see
 * getPeopleYouMetAtEvent for who qualifies and the privacy gate), each with
 * a one-click Message, then the external (email) guests who came, with their
 * email — guests have no profile or Inbox. Renders nothing when there's
 * nobody to show.
 */
export function PeopleYouMet({ members, guests }: { members: DirectoryMember[]; guests: EventGuestMet[] }) {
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
            <li
              key={member.id}
              className="flex min-w-0 flex-wrap items-center justify-between gap-x-3 gap-y-2 rounded-[10px] border p-3"
            >
              <Link
                href={`/members/${member.id}`}
                aria-label={`View ${name}'s profile`}
                className="flex min-w-0 flex-1 basis-40 items-center gap-2.5"
              >
                <Avatar name={name} src={member.avatarUrl} size="sm" />
                <div className="min-w-0">
                  <div className="truncate text-sm font-bold hover:underline">{name}</div>
                  {subtitle && <div className="truncate text-xs text-muted-foreground">{subtitle}</div>}
                </div>
              </Link>
              <div className="flex flex-shrink-0 items-center gap-2">
                <FollowMemberButton memberId={member.id} memberName={name} />
                <MessageMemberButton memberId={member.id} memberName={name} />
              </div>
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
          <h3 className="mb-2 mt-6 text-sm font-semibold">Guests</h3>
          <ul className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            {guests.map((guest) => (
              <li
                key={guest.id}
                className="flex min-w-0 flex-wrap items-center justify-between gap-x-3 gap-y-2 rounded-[10px] border p-3"
              >
                <div className="flex min-w-0 flex-1 basis-40 items-center gap-2.5">
                  <Avatar name={guest.name ?? guest.email} size="sm" />
                  <div className="min-w-0">
                    <div className="truncate text-sm font-bold">{guest.name ?? "Guest"}</div>
                    <div className="truncate text-xs text-muted-foreground">{guest.email}</div>
                  </div>
                </div>
                <a
                  href={`mailto:${guest.email}`}
                  aria-label={`Email ${guest.name ?? guest.email}`}
                  className={buttonVariants({ variant: "outline", size: "sm" })}
                >
                  <Mail className="size-4" aria-hidden="true" />
                  Email
                </a>
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  );
}
