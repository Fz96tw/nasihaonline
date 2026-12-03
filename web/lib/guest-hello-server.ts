import "server-only";
import { db } from "@/lib/db";
import { sendGuestHelloEmail } from "@/lib/email";
import { EventError, getPeopleYouMetAtEvent } from "@/lib/events-server";
import { guestJoinInviteUrl } from "@/lib/guest-membership";
import type { UserModel } from "@/lib/generated/prisma/models/User";

export const GUEST_HELLO_MAX_LENGTH = 1000;

/**
 * "Say hello" on a People you met here guest card: emails the guest from
 * NASIHA with Reply-To set to the sender (sendGuestHelloEmail), so their
 * reply goes straight to the member. The member sees only the guest's name,
 * never their address.
 *
 * Allowed only when the guest is on the sender's own People you met here
 * list for that session (getPeopleYouMetAtEvent: session over, sender took
 * part, guest was in the room, not revoked), so a made-up occurrence or
 * registration id gets nothing. One hello per member per guest
 * (GuestHelloMessage's unique key); the row is removed again if the send
 * fails, so the member can retry.
 */
export async function sendGuestHello(params: {
  eventId: string;
  occurrenceStartsAt: Date;
  registrationId: string;
  message: string;
  sender: Pick<UserModel, "id" | "name" | "email" | "tier">;
}): Promise<void> {
  const { eventId, occurrenceStartsAt, registrationId, sender } = params;
  const message = params.message.trim();
  if (!message) throw new EventError(400, "Write a short message first.");
  if (message.length > GUEST_HELLO_MAX_LENGTH) {
    throw new EventError(400, `Keep it under ${GUEST_HELLO_MAX_LENGTH} characters.`);
  }
  if (Number.isNaN(occurrenceStartsAt.getTime())) throw new EventError(400, "Unknown session.");

  const event = await db.event.findUnique({
    where: { id: eventId },
    select: { id: true, title: true, hostId: true, livekitRoomName: true, cancelledAt: true },
  });
  if (!event || event.cancelledAt) throw new EventError(404, "Event not found.");

  const met = await getPeopleYouMetAtEvent(
    { seriesId: event.id, hostId: event.hostId, startsAt: occurrenceStartsAt, livekitRoomName: event.livekitRoomName },
    sender,
  );
  const guest = met?.guests.find((candidate) => candidate.id === registrationId);
  if (!guest) throw new EventError(403, "You can only say hello to guests from a session you took part in.");
  if (guest.helloSent) throw new EventError(409, "You've already said hello to this guest.");

  const registration = await db.eventRegistration.findUnique({
    where: { id: registrationId },
    select: { email: true, name: true },
  });
  if (!registration) throw new EventError(404, "Guest not found.");

  let helloId: string;
  try {
    ({ id: helloId } = await db.guestHelloMessage.create({
      data: { senderId: sender.id, registrationId, occurrenceDate: occurrenceStartsAt, message },
      select: { id: true },
    }));
  } catch (error) {
    // A concurrent double-submit lost the race to the unique key.
    if (typeof error === "object" && error !== null && (error as { code?: string }).code === "P2002") {
      throw new EventError(409, "You've already said hello to this guest.");
    }
    throw error;
  }

  const result = await sendGuestHelloEmail({
    to: registration.email,
    guestName: registration.name,
    senderName: sender.name ?? "A NASIHA member",
    senderEmail: sender.email,
    eventTitle: event.title,
    message,
    joinInviteUrl: await guestJoinInviteUrl(registrationId, registration.email),
  });
  if (!result.ok) {
    await db.guestHelloMessage.delete({ where: { id: helloId } }).catch(() => undefined);
    throw new EventError(502, "Couldn't send your message right now. Please try again shortly.");
  }
}
