import { EgressStatus, TrackSource } from "livekit-server-sdk";
import { NextResponse, type NextRequest } from "next/server";
import { resetMeetingOnRoomEmpty, verifyLiveKitWebhook } from "@/lib/livekit";
import { syncRecordingLayout } from "@/lib/livekit-egress";
import { autoCreditFinishedRoom } from "@/lib/attendance-server";
import { closeOpenPresences, recordParticipantJoined, recordParticipantLeft } from "@/lib/meeting-presence-server";
import {
  attachLiveKitEventRecordingSegment,
  finalizeEventChatTranscript,
  markLiveKitEventRecordingSegmentFailed,
} from "@/lib/events-server";
import {
  attachLiveKitMeetingRequestRecordingSegment,
  finalizeMeetingRequestChatTranscript,
  markLiveKitMeetingRequestRecordingSegmentFailed,
} from "@/lib/meeting-requests-server";

/**
 * Receives LiveKit's webhook events (LiveKit Meeting Infrastructure
 * initiative) — signature-verified via the project's own API key/secret
 * (see verifyLiveKitWebhook), same self-authenticating server-to-server
 * shape as the Stripe/Clerk webhook routes, and exempt from the CSRF
 * check + session auth in middleware.ts for the same reason (isWebhookRoute
 * matches any /api/webhooks/* path).
 *
 * Handles `room_finished` (see resetMeetingOnRoomEmpty's doc comment — also
 * triggers finalizeEventChatTranscript and finalizeMeetingRequestChatTranscript,
 * which compile any captured chat into the event's discussion thread or the
 * meeting request's Inbox timeline respectively; both are silent no-ops on
 * failure or on a room that isn't theirs, never blocking this route's
 * response) and, as of objective 4, `egress_ended` — a finished recording
 * segment gets attached to whichever Event/MeetingRequest owns the room. A
 * malformed/incomplete egress_ended payload (missing roomName, no
 * successful file result, an owning row that's since vanished) is logged
 * and skipped rather than thrown — this route must never 500 on a webhook
 * payload it doesn't like, same as the signature-verification failure path
 * below.
 */
export async function POST(request: NextRequest) {
  const rawBody = await request.text();
  // livekit-server-sdk exports authorizeHeader === "Authorize" and its own
  // WebhookReceiver JSDoc calls it the "Authorization" header — the two
  // disagree with each other. Empirically (live testing, 2026-08-24: 400s
  // on every real delivery, confirmed via nginx + app logs) LiveKit Cloud
  // actually signs and sends the JWT in the standard `Authorization`
  // header, not `Authorize`. Reading the SDK's own constant here silently
  // returns null and every webhook 400s forever with no log line (see
  // verifyLiveKitWebhook's early return) — read the real header instead.
  const authHeader = request.headers.get("authorization");

  const event = await verifyLiveKitWebhook(rawBody, authHeader);
  if (!event) {
    return NextResponse.json({ error: "Invalid webhook signature" }, { status: 400 });
  }

  // LiveKit stamps each webhook with its own send time (unix seconds); fall
  // back to receipt time if it's missing.
  const eventAt = event.createdAt ? new Date(Number(event.createdAt) * 1000) : new Date();

  if (event.event === "room_finished" && event.room?.name) {
    await closeOpenPresences(event.room.name, eventAt).catch((error) => {
      console.error("[livekit] Failed to close open meeting presences", error);
    });
    // Everyone who stayed 5+ minutes earns their attendance Knowledge Hours
    // now — the host no longer has to confirm each one (they can still
    // remove a credit from the event's attendance checklist).
    await autoCreditFinishedRoom(event.room.name)
      .then((credited) => {
        if (credited > 0) console.log(`[livekit] auto-credited ${credited} attendee(s) for room ${event.room?.name}`);
      })
      .catch((error) => {
        console.error("[livekit] Failed to auto-credit meeting attendance", error);
      });
    await resetMeetingOnRoomEmpty(event.room.name);
    await finalizeEventChatTranscript(event.room.name).catch((error) => {
      console.error("[livekit] Failed to finalize chat transcript", error);
    });
    await finalizeMeetingRequestChatTranscript(event.room.name).catch((error) => {
      console.error("[livekit] Failed to finalize meeting request chat transcript", error);
    });
    console.log(`[livekit] room_finished received, reset meeting for room ${event.room.name}`);
  }

  // Attendance tracking for the host's Knowledge Hours checklist (see
  // lib/meeting-presence-server.ts) — never allowed to fail the webhook.
  if (event.event === "participant_joined" && event.room?.name && event.participant?.identity && event.participant.sid) {
    const joinedAt = event.participant.joinedAt ? new Date(Number(event.participant.joinedAt) * 1000) : eventAt;
    await recordParticipantJoined({
      roomName: event.room.name,
      identity: event.participant.identity,
      participantSid: event.participant.sid,
      joinedAt,
    }).catch((error) => {
      console.error("[livekit] Failed to record participant join", error);
    });
  } else if (event.event === "participant_left" && event.participant?.sid) {
    await recordParticipantLeft(event.participant.sid, eventAt).catch((error) => {
      console.error("[livekit] Failed to record participant leave", error);
    });
  }

  if (event.event === "egress_ended") {
    await handleEgressEnded(event.egressInfo);
  }

  // Keep any running recording's layout in step with screen sharing ("speaker"
  // while someone shares, "grid" otherwise — see recordingLayoutFor). A sharer
  // who leaves may not produce a track_unpublished, so participant_left is
  // checked too; syncRecordingLayout is a no-op for rooms with no recording.
  const roomName = event.room?.name;
  if (roomName) {
    if (event.event === "track_published" && event.track?.source === TrackSource.SCREEN_SHARE) {
      await syncRecordingLayout(roomName);
    } else if (event.event === "track_unpublished" && event.track?.source === TrackSource.SCREEN_SHARE) {
      await syncRecordingLayout(roomName, { trackSid: event.track.sid });
    } else if (event.event === "participant_left" && event.participant?.identity) {
      await syncRecordingLayout(roomName, { identity: event.participant.identity });
    }
  }

  return NextResponse.json({ received: true });
}

async function handleEgressEnded(egressInfo: NonNullable<Awaited<ReturnType<typeof verifyLiveKitWebhook>>>["egressInfo"]) {
  try {
    if (!egressInfo?.roomName || !egressInfo.egressId) {
      console.warn("[livekit] egress_ended payload missing roomName/egressId — skipping");
      return;
    }
    const file = egressInfo.fileResults?.[0];
    const failed =
      egressInfo.status === EgressStatus.EGRESS_FAILED ||
      egressInfo.status === EgressStatus.EGRESS_ABORTED ||
      !file?.filename;

    if (failed || !file) {
      console.warn(`[livekit] egress ${egressInfo.egressId} ended with status ${egressInfo.status}: ${egressInfo.error || "no file result"}`);
      // Mark the pending row (created at Record-click time) as failed
      // rather than leaving it stuck showing "processing" forever.
      const markedEvent = await markLiveKitEventRecordingSegmentFailed(egressInfo.egressId);
      if (!markedEvent) await markLiveKitMeetingRequestRecordingSegmentFailed(egressInfo.egressId);
      return;
    }

    const segment = {
      egressId: egressInfo.egressId,
      objectKey: file.filename,
      // startedAt is unix nanoseconds as a bigint on the wire.
      startedAt: file.startedAt ? new Date(Number(file.startedAt / BigInt(1_000_000))) : new Date(),
      // duration is also nanoseconds on the wire; undefined (not 0) when
      // absent so the upsert's `durationSeconds: segment.durationSeconds`
      // doesn't overwrite with 0 for a payload that omitted it.
      durationSeconds: file.duration ? Number(file.duration / BigInt(1_000_000_000)) : undefined,
      // size is already plain bytes on the wire (unlike duration/startedAt,
      // no unit conversion needed) — same undefined-not-0 reasoning.
      sizeBytes: file.size ? Number(file.size) : undefined,
    };

    const attachedToEvent = await attachLiveKitEventRecordingSegment(egressInfo.roomName, segment);
    if (!attachedToEvent) {
      const attachedToMeetingRequest = await attachLiveKitMeetingRequestRecordingSegment(egressInfo.roomName, segment);
      if (!attachedToMeetingRequest) {
        console.warn(`[livekit] egress_ended for room ${egressInfo.roomName} matched no Event or MeetingRequest`);
      }
    }
  } catch (error) {
    // Never let a malformed/unexpected payload crash the webhook route —
    // the underlying recording file already exists in MinIO regardless of
    // whether this DB write succeeds; a lost webhook delivery just means a
    // recording that isn't linked in the app, not a lost file.
    console.error("[livekit] Failed to handle egress_ended", error);
  }
}
