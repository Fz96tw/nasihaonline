import type { Metadata } from "next";
import { RecordingTemplate } from "@/components/recording/recording-template";
import { recordingDateLabel } from "@/lib/recording-template";
import { getRecordingRoomInfo, verifyRecorderToken } from "@/lib/recording-template-server";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Recording",
  robots: { index: false, follow: false },
};

/**
 * The page LiveKit's egress recorder films for a Nasiha Conference
 * recording (customBaseUrl in lib/livekit-egress.ts). Egress appends
 * ?layout=&url=&token=; the token is a LiveKit recorder token, the only
 * thing that unlocks the meeting's title and members' photos here. Without
 * one this is an empty black page. With a token we can't verify, the
 * template still films what LiveKit itself lets that token see (LiveKit
 * checks the token on connect) but adds nothing of ours.
 */
export default async function RecordingTemplatePage({
  searchParams,
}: {
  searchParams: Promise<{ url?: string; token?: string; layout?: string }>;
}) {
  const { url, token } = await searchParams;
  if (!url || !token) return <div className="fixed inset-0 z-[100] bg-black" />;

  const roomName = await verifyRecorderToken(token);
  if (!roomName) {
    console.warn("[recording-template] Recorder token didn't verify; recording without title or photos");
  }
  const info = roomName ? await getRecordingRoomInfo(roomName).catch(() => null) : null;

  return (
    <RecordingTemplate
      serverUrl={url}
      token={token}
      title={info?.title ?? null}
      dateLabel={roomName ? recordingDateLabel(new Date(), info?.timeZone) : null}
      showPhotos={roomName !== null}
    />
  );
}
