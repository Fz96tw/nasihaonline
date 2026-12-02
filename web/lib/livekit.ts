import "server-only";
import { AccessToken, RoomServiceClient, WebhookReceiver } from "livekit-server-sdk";
import { db } from "@/lib/db";
import { Role } from "@/lib/generated/prisma/enums";
import { sendMeetingIntegrationAlertEmail } from "@/lib/email";
import { HAND_RAISED_ATTR, HAND_RAISED_AT_ATTR, raisedHandIdentities } from "@/lib/raised-hands";

const LIVEKIT_URL = process.env.LIVEKIT_URL;
const LIVEKIT_API_KEY = process.env.LIVEKIT_API_KEY;
const LIVEKIT_API_SECRET = process.env.LIVEKIT_API_SECRET;

export function getRoomServiceClient(): RoomServiceClient | null {
  if (!LIVEKIT_URL || !LIVEKIT_API_KEY || !LIVEKIT_API_SECRET) return null;
  // RoomServiceClient talks to LiveKit's HTTP twirp API, not the wss://
  // signaling endpoint the browser client connects to — same host, different scheme.
  return new RoomServiceClient(LIVEKIT_URL.replace("wss://", "https://"), LIVEKIT_API_KEY, LIVEKIT_API_SECRET);
}

/**
 * Surfaces a room-creation failure to every admin within minutes rather than
 * it only being discovered when a member notices a missing meeting link
 * (sendMeetingIntegrationAlertEmail). Best-effort: must never throw.
 */
async function notifyAdminsOfLiveKitFailure(topic: string, error: unknown): Promise<void> {
  try {
    const admins = await db.user.findMany({ where: { role: Role.admin }, select: { email: true, name: true } });
    const errorMessage = error instanceof Error ? error.message : String(error);
    await sendMeetingIntegrationAlertEmail(admins, { topic, errorMessage });
  } catch (alertError) {
    console.error("[livekit] Failed to notify admins of room creation failure", alertError);
  }
}

/**
 * Creates a LiveKit room for an event/meeting, non-fatal on failure:
 * unconfigured or failing
 * LiveKit credentials must never block event/meeting creation, since the
 * Event/MeetingRequest row is the source of truth. Returns null instead of
 * throwing.
 *
 * `roomName` is the caller's chosen unique identifier (the Event's
 * pre-generated id, or an existing MeetingRequest's id — see
 * events-server.ts/meeting-requests-server.ts) rather than a LiveKit-
 * generated one, so the DB row and the LiveKit room can be created/looked
 * up independently without an extra round-trip to learn the name.
 *
 * Egress (recording) isn't configured here — deferred to objective 4
 * pending a storage-destination decision (MinIO vs. a dedicated cloud
 * account). This only creates the bare room.
 */
export async function createLiveKitRoom(roomName: string, topic: string): Promise<string | null> {
  const roomService = getRoomServiceClient();
  if (!roomService) {
    console.warn("[livekit] LiveKit isn't configured — skipping room creation");
    return null;
  }

  try {
    const room = await roomService.createRoom({ name: roomName });
    return room.name;
  } catch (error) {
    console.error("[livekit] Failed to create room", error);
    await notifyAdminsOfLiveKitFailure(topic, error);
    return null;
  }
}

export type LiveKitJoinCredentials = { token: string; serverUrl: string };

/**
 * Mints a join token for one participant — the organizer gets `roomAdmin`
 * (real host powers: mute/remove others via the server-side
 * RoomServiceClient, the only place those operations actually live — see
 * createLiveKitRoom's comment; the client SDK has no such capability
 * regardless of what a token grants), everyone else gets plain
 * join/publish/subscribe. Never called from the client — the API secret
 * that signs this JWT must stay server-side.
 */
export async function mintLiveKitToken(
  roomName: string,
  identity: string,
  name: string,
  isOrganizer: boolean,
): Promise<LiveKitJoinCredentials | null> {
  if (!LIVEKIT_URL || !LIVEKIT_API_KEY || !LIVEKIT_API_SECRET) {
    console.warn("[livekit] LiveKit isn't configured — skipping token mint");
    return null;
  }

  try {
    const token = new AccessToken(LIVEKIT_API_KEY, LIVEKIT_API_SECRET, { identity, name, ttl: "4h" });
    token.addGrant({
      room: roomName,
      roomJoin: true,
      canPublish: true,
      canSubscribe: true,
      // Lets the client call localParticipant.setAttributes() — the raise-hand
      // signal (see components/calendar/raise-hand.tsx). Without this grant
      // LiveKit silently rejects client-side attribute updates.
      canUpdateOwnMetadata: true,
      ...(isOrganizer ? { roomAdmin: true } : {}),
    });
    return { token: await token.toJwt(), serverUrl: LIVEKIT_URL };
  } catch (error) {
    console.error("[livekit] Failed to mint join token", error);
    return null;
  }
}

/**
 * Verifies and parses an incoming LiveKit webhook POST — same signature-
 * verification shape as the Stripe/Clerk webhook routes, but reuses the
 * existing API key/secret rather than a separate webhook signing secret
 * (LiveKit signs webhook payloads with the project's own API credentials).
 * Returns null on any verification/config failure — the caller responds
 * 400 rather than throwing, since a webhook endpoint must never 500 on a
 * malformed/replayed/unverifiable payload.
 */
export async function verifyLiveKitWebhook(rawBody: string, authHeader: string | null) {
  if (!LIVEKIT_API_KEY || !LIVEKIT_API_SECRET || !authHeader) return null;
  try {
    const receiver = new WebhookReceiver(LIVEKIT_API_KEY, LIVEKIT_API_SECRET);
    return await receiver.receive(rawBody, authHeader);
  } catch (error) {
    console.error("[livekit] Failed to verify webhook payload", error);
    return null;
  }
}

/**
 * Auto-reset (LiveKit Meeting Infrastructure initiative, reported live
 * 2026-08-24): once a room's `room_finished` webhook fires — meaning
 * everyone has actually left, not just the organizer, since LiveKit only
 * sends this after the room's emptyTimeout elapses with zero participants
 * — clear whichever Event/MeetingRequest owns that room name back to the
 * un-started state, same waiting-room end-state the organizer's own
 * manual "Reset" button already produces. `livekitRoomName` is
 * effectively unique (an Event's pre-generated id or an existing
 * MeetingRequest's id, per createLiveKitRoom's own doc comment), so at
 * most one of these two updates ever actually matches a row.
 *
 * Also stamps `meetingEndedAt` (2026-08-25 follow-on) — this is the only
 * server-side signal available that a LiveKit meeting genuinely ended
 * (vs. Google Meet, which has none), so the recording-link visibility
 * gate on the event/meeting-request detail pages reads this instead of
 * the scheduled end time for LiveKit-backed items.
 */
export async function resetMeetingOnRoomEmpty(roomName: string): Promise<void> {
  const endedAt = new Date();
  await Promise.all([
    db.event.updateMany({
      where: { livekitRoomName: roomName },
      data: { meetingStartedAt: null, meetingEndedAt: endedAt },
    }),
    db.meetingRequest.updateMany({
      where: { livekitRoomName: roomName },
      data: { meetingStartedAt: null, meetingEndedAt: endedAt },
    }),
  ]);
}

/**
 * Shared shape for the LiveKit room's own metadata string (objective 4;
 * `coHostUserIds` added by the Recording Access initiative) — every
 * connected client already receives RoomEvent.RoomMetadataChanged for free
 * whenever this changes, which is what keeps the in-meeting Record/Stop
 * control and the participant list's co-host badges in sync across all
 * participants without a separate data-channel broadcast. `egressId` is
 * included (not just the boolean) so the stop route can look up which
 * egress is actually active server-side, rather than trusting a
 * client-supplied id — any host/co-host can stop it, not just whoever
 * started it. `coHostUserIds` mirrors the EventCoHost table for live UI
 * sync only — the DB row, not this, is authoritative (see EventCoHost's
 * doc comment in schema.prisma); a lost or stale metadata write here never
 * grants or revokes real recording permission.
 */
export type RoomMetadata = { recording: boolean; egressId: string | null; coHostUserIds: string[] };

/**
 * Merges `patch` into the room's current metadata rather than overwriting
 * it wholesale, so the recording routes and the co-hosts route (which each
 * only know about their own slice of this shape) don't clobber each
 * other's fields. Best-effort and non-atomic (read-then-write, no
 * compare-and-swap available in LiveKit's API) — acceptable here since
 * both callers are low-frequency, human-triggered actions, same accepted
 * risk profile as the rest of this best-effort module. A failed update
 * must never block start/stop egress or a co-host change itself.
 */
export async function updateRoomMetadata(roomName: string, patch: Partial<RoomMetadata>): Promise<void> {
  const roomService = getRoomServiceClient();
  if (!roomService) return;
  try {
    const current = await getRoomMetadata(roomName);
    const next: RoomMetadata = {
      recording: current?.recording ?? false,
      egressId: current?.egressId ?? null,
      coHostUserIds: current?.coHostUserIds ?? [],
      ...patch,
    };
    await roomService.updateRoomMetadata(roomName, JSON.stringify(next));
  } catch (error) {
    console.error("[livekit] Failed to update room metadata", error);
  }
}

/**
 * Force-disconnects one participant from a live room (host/co-host "kick" —
 * the actual server-side primitive, since the client SDK has no such
 * capability regardless of what a token grants, same as the roomAdmin note
 * on mintLiveKitToken). Unlike createLiveKitRoom's "must never block the
 * caller" posture, this is a direct, explicit host action with its own UI
 * feedback, so a failure is reported back rather than only logged. LiveKit
 * fires ParticipantDisconnected for the removed client, which is what
 * actually drops them off the call and out of everyone else's roster.
 */
export async function removeLiveKitParticipant(roomName: string, identity: string): Promise<boolean> {
  const roomService = getRoomServiceClient();
  if (!roomService) return false;
  try {
    await roomService.removeParticipant(roomName, identity);
    return true;
  } catch (error) {
    console.error("[livekit] Failed to remove participant", error);
    return false;
  }
}

/**
 * Clears one participant's raise-hand attributes server-side (host/co-host
 * "Lower hand" — a client can only ever edit its own attributes, so lowering
 * someone else's hand has to go through the RoomServiceClient, same as
 * removeLiveKitParticipant). LiveKit then pushes ParticipantAttributesChanged
 * to every client, so the badge/queue update with no further signalling.
 * Empty-string values delete an attribute.
 */
export async function lowerParticipantHand(roomName: string, identity: string): Promise<boolean> {
  const roomService = getRoomServiceClient();
  if (!roomService) return false;
  try {
    await roomService.updateParticipant(roomName, identity, { attributes: { [HAND_RAISED_ATTR]: "", [HAND_RAISED_AT_ATTR]: "" } });
    return true;
  } catch (error) {
    console.error("[livekit] Failed to lower participant hand", error);
    return false;
  }
}

/**
 * Host/co-host "Lower all": clears every raised hand in the room, the host's
 * own included, the same way lowerParticipantHand clears one. Returns how
 * many hands came down and how many updates failed, or null when LiveKit is
 * unreachable (no client configured, or the participant list couldn't be read).
 */
export async function lowerAllHands(roomName: string): Promise<{ lowered: number; failed: number } | null> {
  const roomService = getRoomServiceClient();
  if (!roomService) return null;
  let identities: string[];
  try {
    identities = raisedHandIdentities(await roomService.listParticipants(roomName));
  } catch (error) {
    console.error("[livekit] Failed to list participants for lower-all-hands", error);
    return null;
  }
  const results = await Promise.allSettled(
    identities.map((identity) =>
      roomService.updateParticipant(roomName, identity, { attributes: { [HAND_RAISED_ATTR]: "", [HAND_RAISED_AT_ATTR]: "" } }),
    ),
  );
  const failed = results.filter((result) => result.status === "rejected");
  if (failed.length > 0) console.error("[livekit] Failed to lower some hands", failed.map((result) => (result as PromiseRejectedResult).reason));
  return { lowered: results.length - failed.length, failed: failed.length };
}

/** Reads back the room's current metadata — used by the stop route to find which egress is active, and by clients' initial state, without trusting client input. */
export async function getRoomMetadata(roomName: string): Promise<RoomMetadata | null> {
  const roomService = getRoomServiceClient();
  if (!roomService) return null;
  try {
    const [room] = await roomService.listRooms([roomName]);
    if (!room?.metadata) return null;
    const parsed = JSON.parse(room.metadata) as Partial<RoomMetadata>;
    return {
      recording: parsed.recording === true,
      egressId: parsed.egressId ?? null,
      coHostUserIds: Array.isArray(parsed.coHostUserIds) ? parsed.coHostUserIds : [],
    };
  } catch (error) {
    console.error("[livekit] Failed to read room metadata", error);
    return null;
  }
}
