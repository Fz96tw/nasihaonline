import { NextResponse } from "next/server";
import { Readable } from "node:stream";
import { getAvatarObject } from "@/lib/storage";
import { getRecordingParticipantPhotoKey, verifyRecorderToken } from "@/lib/recording-template-server";

/**
 * GET /api/recording-template/photo/:identity?token= — a participant's
 * profile photo for the recording template (camera-off tiles). The egress
 * recorder has no member session, so its own LiveKit recorder token is the
 * credential: it must verify, and the identity must be in that token's room
 * right now. Anything else is a plain 404 (the tile then shows initials).
 */
export async function GET(request: Request, { params }: { params: Promise<{ identity: string }> }) {
  const { identity } = await params;
  const token = new URL(request.url).searchParams.get("token");
  const roomName = await verifyRecorderToken(token);
  if (!roomName) return new NextResponse(null, { status: 404 });

  const key = await getRecordingParticipantPhotoKey(roomName, identity);
  const object = key ? await getAvatarObject(key) : null;
  if (!object) return new NextResponse(null, { status: 404 });

  return new NextResponse(Readable.toWeb(object.stream as Readable) as ReadableStream, {
    headers: {
      "Content-Type": object.contentType,
      "Cache-Control": "private, max-age=3600",
    },
  });
}
