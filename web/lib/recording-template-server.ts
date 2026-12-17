import "server-only";
import { TokenVerifier } from "livekit-server-sdk";
import { db } from "@/lib/db";
import { getRoomServiceClient } from "@/lib/livekit";
import { RECORDING_TEMPLATE_PATH, recorderRoom, type RecorderClaims } from "@/lib/recording-template";

const LIVEKIT_API_KEY = process.env.LIVEKIT_API_KEY;
const LIVEKIT_API_SECRET = process.env.LIVEKIT_API_SECRET;

/**
 * The room a LiveKit egress recorder token is for, or null if the token
 * isn't one we signed or isn't a recorder grant. This token (which egress
 * mints for each recording and appends to the template URL) is the only
 * credential the template page and its photo route accept: nobody else
 * ever holds a recorder token, so a direct visit gets nothing.
 */
export async function verifyRecorderToken(token: string | null | undefined): Promise<string | null> {
  if (!token || !LIVEKIT_API_KEY || !LIVEKIT_API_SECRET) return null;
  try {
    const claims = await new TokenVerifier(LIVEKIT_API_KEY, LIVEKIT_API_SECRET).verify(token);
    return recorderRoom(claims as RecorderClaims);
  } catch {
    return null;
  }
}

export type RecordingRoomInfo = {
  /** quick = a one-click solo quick recording, which keeps LiveKit's stock template. */
  kind: "event" | "meeting" | "quick";
  title: string;
  timeZone: string | null;
};

/** What the title bar shows for a room: its Event's title, or a 1:1 meeting's topic. */
export async function getRecordingRoomInfo(roomName: string): Promise<RecordingRoomInfo | null> {
  const event = await db.event.findFirst({
    where: { livekitRoomName: roomName },
    select: { title: true, timezone: true },
  });
  if (event) return { kind: "event", title: event.title, timeZone: event.timezone };

  const meeting = await db.meetingRequest.findFirst({
    where: { livekitRoomName: roomName },
    select: { topic: true, origin: true },
  });
  if (!meeting) return null;
  if (meeting.origin === "quick_recording") return { kind: "quick", title: meeting.topic, timeZone: null };
  return { kind: "meeting", title: meeting.topic, timeZone: null };
}

/**
 * The customBaseUrl for a room's recording, or undefined to keep LiveKit's
 * stock template. RECORDING_TEMPLATE_URL overrides the default
 * `${NEXT_PUBLIC_APP_URL}/recording-template` (the egress recorder must be
 * able to reach it: on the VPS, nasihaforyou.org is aliased to the proxy
 * for exactly that reason); "off" turns the custom template off.
 * Quick recordings (one presenter, inserted inline in posts) stay on the
 * stock template.
 */
export async function recordingTemplateUrlFor(roomName: string): Promise<string | undefined> {
  const override = process.env.RECORDING_TEMPLATE_URL?.trim();
  if (override === "off") return undefined;
  const base = override || (process.env.NEXT_PUBLIC_APP_URL ? `${process.env.NEXT_PUBLIC_APP_URL.replace(/\/+$/, "")}${RECORDING_TEMPLATE_PATH}` : "");
  if (!/^https?:\/\//.test(base)) return undefined;
  try {
    const info = await getRecordingRoomInfo(roomName);
    if (info?.kind === "quick") return undefined;
  } catch (error) {
    console.error(`[recording-template] Couldn't look up room ${roomName}; using the custom template anyway`, error);
  }
  return base;
}

/**
 * The stored profile photo key of a member who is in the room right now,
 * or null. Checking the room's live participant list keeps the photo route
 * from serving anyone who isn't actually in the recording.
 */
export async function getRecordingParticipantPhotoKey(roomName: string, identity: string): Promise<string | null> {
  const roomService = getRoomServiceClient();
  if (!roomService) return null;
  try {
    await roomService.getParticipant(roomName, identity);
  } catch {
    return null;
  }
  const user = await db.user.findUnique({
    where: { id: identity },
    select: { profile: { select: { avatarUrl: true } } },
  });
  return user?.profile?.avatarUrl ?? null;
}
