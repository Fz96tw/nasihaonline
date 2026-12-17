"use client";

/**
 * Nasiha Conference's own recording template: the page LiveKit's egress
 * recorder (headless Chrome) loads and films for a room-composite
 * recording, in place of LiveKit's stock template. The stock one only drew
 * tiles for camera-on participants and quietly dropped whoever didn't fit
 * its strip, so a 10-person meeting could look like 3. This one:
 *
 * - draws a tile for every participant, camera on or off (the recorder
 *   itself excluded), with a readable name bar on each;
 * - shows a camera-off participant's profile photo, or their initials;
 * - turns the last slot into "+N more" when not everyone fits;
 * - labels a screen share with the presenter's name;
 * - adds a title bar (NASIHA mark, meeting title, date).
 *
 * Talks to the recorder the same way @livekit/egress-sdk does: logging
 * START_RECORDING once there's something to film, END_RECORDING when the
 * room disconnects.
 */

import { useEffect, useRef, useState, type ReactNode } from "react";
import { RoomEvent, Track, type Room } from "livekit-client";
import {
  LiveKitRoom,
  RoomAudioRenderer,
  VideoTrack,
  isTrackReference,
  useIsMuted,
  useRoomContext,
  useTracks,
  useVisualStableUpdate,
  type TrackReferenceOrPlaceholder,
} from "@livekit/components-react";
import {
  STRIP_TILE_HEIGHT,
  TILE_GAP,
  gridCapacity,
  gridShape,
  initialsFor,
  layoutFor,
  planSlots,
  recordingPhotoPath,
  shareLabel,
  stripCapacity,
} from "@/lib/recording-template";

const FRAME_DECODE_TIMEOUT_MS = 5000;
/** Start anyway once people are in the room, even if nobody publishes anything (the stock template would wait forever). */
const PARTICIPANTS_ONLY_TIMEOUT_MS = 10000;
const STRIP_WIDTH = Math.round((STRIP_TILE_HEIGHT * 16) / 9);

export type RecordingTemplateProps = {
  serverUrl: string;
  token: string;
  /** Null when the recorder token couldn't be verified: no title bar text, no photos. */
  title: string | null;
  dateLabel: string | null;
  showPhotos: boolean;
};

export function RecordingTemplate({ serverUrl, token, title, dateLabel, showPhotos }: RecordingTemplateProps) {
  return (
    <div className="fixed inset-0 z-[100] flex flex-col overflow-hidden bg-black text-white">
      {/* LiveKitRoom renders its own wrapper div: it has to carry the flex
          column too, or the stage below gets no height and the strip
          measures itself as one tile tall ("+2" and no cameras). */}
      <LiveKitRoom
        serverUrl={serverUrl}
        token={token}
        connect
        audio={false}
        video={false}
        options={{ adaptiveStream: false }}
        className="flex min-h-0 flex-1 flex-col"
      >
        <TitleBar title={title} dateLabel={dateLabel} />
        <RecordingStage photoToken={showPhotos ? token : null} />
        <RoomAudioRenderer />
        <EgressSignals />
      </LiveKitRoom>
    </div>
  );
}

function TitleBar({ title, dateLabel }: { title: string | null; dateLabel: string | null }) {
  return (
    <div className="flex h-10 shrink-0 items-center gap-3 border-b border-white/10 bg-neutral-950 px-4" data-testid="recording-title-bar">
      {/* eslint-disable-next-line @next/next/no-img-element -- plain img: the recorder needs no optimizer round trip */}
      <img src="/images/nasihalogo-cropped.png" alt="NASIHA" className="h-6 w-auto" />
      <span className="text-xs font-semibold uppercase tracking-[0.2em] text-white/60">Nasiha</span>
      {title ? <span className="min-w-0 flex-1 truncate text-[15px] font-semibold">{title}</span> : <span className="flex-1" />}
      {dateLabel ? <span className="shrink-0 text-sm text-white/70">{dateLabel}</span> : null}
    </div>
  );
}

/** The recorder's start/stop contract (same as @livekit/egress-sdk's EgressHelper). */
function EgressSignals() {
  const room = useRoomContext();
  useEffect(() => {
    const end = () => console.log("END_RECORDING");
    room.on(RoomEvent.Disconnected, end);

    const startedAt = Date.now();
    let started = false;
    const interval = setInterval(async () => {
      if (started) return;
      if (await readyToRecord(room, Date.now() - startedAt)) {
        if (started) return;
        started = true;
        clearInterval(interval);
        console.log("START_RECORDING");
      }
    }, 100);

    return () => {
      clearInterval(interval);
      room.off(RoomEvent.Disconnected, end);
    };
  }, [room]);
  return null;
}

/**
 * Same rule as LiveKit's stock template: wait for a decoded video frame if
 * anyone publishes video, start right away for audio-only rooms, and give up
 * waiting after 5s. Plus: start after 10s whenever someone is in the room.
 */
async function readyToRecord(room: Room, elapsedMs: number): Promise<boolean> {
  let hasVideo = false;
  let hasSubscribed = false;
  let hasDecodedFrames = false;
  for (const participant of Array.from(room.remoteParticipants.values())) {
    for (const publication of Array.from(participant.trackPublications.values())) {
      if (publication.isSubscribed) hasSubscribed = true;
      if (publication.kind !== Track.Kind.Video) continue;
      hasVideo = true;
      if (!publication.videoTrack || hasDecodedFrames) continue;
      const stats = await publication.videoTrack.getRTCStatsReport();
      stats?.forEach((report: { type?: string; framesDecoded?: number }) => {
        if (report.type === "inbound-rtp" && (report.framesDecoded ?? 0) > 0) hasDecodedFrames = true;
      });
    }
  }
  if (hasDecodedFrames) return true;
  if (!hasVideo && hasSubscribed && elapsedMs > 500) return true;
  if (hasSubscribed && elapsedMs > FRAME_DECODE_TIMEOUT_MS) return true;
  return room.remoteParticipants.size > 0 && elapsedMs > PARTICIPANTS_ONLY_TIMEOUT_MS;
}

function useElementSize<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  const [size, setSize] = useState({ width: 0, height: 0 });
  useEffect(() => {
    const element = ref.current;
    if (!element) return;
    const update = () => setSize({ width: element.clientWidth, height: element.clientHeight });
    update();
    const observer = new ResizeObserver(update);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  return [ref, size] as const;
}

function RecordingStage({ photoToken }: { photoToken: string | null }) {
  const tracks = useTracks(
    [
      { source: Track.Source.Camera, withPlaceholder: true },
      { source: Track.Source.ScreenShare, withPlaceholder: false },
    ],
    { onlySubscribed: false },
  );
  // One camera entry (a real track or a placeholder) per participant, so
  // camera-off people get a tile too. The recorder is the local participant.
  const remote = tracks.filter((trackRef) => !trackRef.participant.isLocal);
  const cameras = remote.filter((trackRef) => trackRef.source === Track.Source.Camera);
  const share = remote.find((trackRef) => trackRef.source === Track.Source.ScreenShare && isTrackReference(trackRef));
  const layout = layoutFor(share !== undefined);

  return (
    <div className="relative min-h-0 flex-1" data-layout={layout}>
      {layout === "speaker" && share ? (
        <SpeakerLayout share={share} cameras={cameras} photoToken={photoToken} />
      ) : (
        <GridLayout cameras={cameras} photoToken={photoToken} />
      )}
    </div>
  );
}

/** Orders tiles by who spoke last, without reshuffling the ones already on screen. */
function useOrderedTiles(cameras: TrackReferenceOrPlaceholder[], capacity: number) {
  const plan = planSlots(cameras.length, capacity);
  const ordered = useVisualStableUpdate(cameras, Math.max(1, plan.shown));
  return { tiles: ordered.slice(0, plan.shown), hidden: plan.hidden };
}

function SpeakerLayout({
  share,
  cameras,
  photoToken,
}: {
  share: TrackReferenceOrPlaceholder;
  cameras: TrackReferenceOrPlaceholder[];
  photoToken: string | null;
}) {
  // Measure the stage, not the strip: the strip's own height follows its
  // tiles, so sizing slots from it would feed back on itself.
  const [stageRef, stage] = useElementSize<HTMLDivElement>();
  const measured = stage.height > 2 * TILE_GAP;
  const capacity = measured ? stripCapacity(stage.height - 2 * TILE_GAP) : 1;
  const { tiles, hidden } = useOrderedTiles(cameras, capacity);
  const presenter = share.participant.name || share.participant.identity;

  return (
    <div ref={stageRef} className="absolute inset-0 flex gap-2 p-2">
      <div className="flex h-full shrink-0 flex-col" style={{ width: STRIP_WIDTH, gap: TILE_GAP }}>
        {measured && tiles.map((trackRef) => (
          <ParticipantTile key={trackRef.participant.identity} trackRef={trackRef} photoToken={photoToken} height={STRIP_TILE_HEIGHT} />
        ))}
        {measured && hidden > 0 ? <MoreTile count={hidden} height={STRIP_TILE_HEIGHT} /> : null}
      </div>
      <div className="relative min-w-0 flex-1 overflow-hidden rounded-md bg-neutral-900">
        {isTrackReference(share) ? <VideoTrack trackRef={share} className="h-full w-full object-contain" /> : null}
        <div className="absolute left-3 top-3 rounded bg-black/70 px-3 py-1.5 text-[15px] font-semibold" data-testid="share-label">
          {shareLabel(presenter)}
        </div>
      </div>
    </div>
  );
}

function GridLayout({ cameras, photoToken }: { cameras: TrackReferenceOrPlaceholder[]; photoToken: string | null }) {
  const [areaRef, area] = useElementSize<HTMLDivElement>();
  const capacity = area.width > 0 && area.height > 0 ? gridCapacity(area.width, area.height) : 1;
  const { tiles, hidden } = useOrderedTiles(cameras, capacity);
  const slots = tiles.length + (hidden > 0 ? 1 : 0);
  const shape = gridShape(Math.max(1, slots), area.width, area.height);
  const tileHeight = Math.floor(shape.tileHeight);

  return (
    <div ref={areaRef} className="absolute inset-2 flex items-center justify-center">
      {slots === 0 ? (
        <p className="text-sm text-white/50">Waiting for participants…</p>
      ) : area.width > 0 && area.height > 0 ? (
        // Wrapping row, not a CSS grid, so a part-filled last row is centred.
        <div
          className="flex flex-wrap content-center justify-center"
          style={{ width: Math.ceil((shape.cols * tileHeight * 16) / 9 + (shape.cols - 1) * TILE_GAP) + 1, gap: TILE_GAP }}
        >
          {tiles.map((trackRef) => (
            <ParticipantTile key={trackRef.participant.identity} trackRef={trackRef} photoToken={photoToken} height={tileHeight} />
          ))}
          {hidden > 0 ? <MoreTile count={hidden} height={tileHeight} /> : null}
        </div>
      ) : null}
    </div>
  );
}

function TileFrame({ height, children }: { height: number; children: ReactNode }) {
  return (
    <div className="relative shrink-0 overflow-hidden rounded-md bg-neutral-800" style={{ height, aspectRatio: "16 / 9" }}>
      {children}
    </div>
  );
}

function ParticipantTile({
  trackRef,
  photoToken,
  height,
}: {
  trackRef: TrackReferenceOrPlaceholder;
  photoToken: string | null;
  height: number;
}) {
  const participant = trackRef.participant;
  const name = participant.name || participant.identity;
  const muted = useIsMuted(trackRef);
  const cameraOn = isTrackReference(trackRef) && !muted && trackRef.publication.isSubscribed;

  return (
    <TileFrame height={height}>
      {cameraOn ? (
        <VideoTrack trackRef={trackRef} className="h-full w-full object-cover" />
      ) : (
        <div className="flex h-full w-full items-center justify-center">
          <ParticipantAvatar
            name={name}
            photoUrl={photoToken ? recordingPhotoPath(participant.identity, photoToken) : null}
            size={Math.round(height * 0.5)}
          />
        </div>
      )}
      <div
        className="absolute inset-x-0 bottom-0 truncate bg-black/65 px-2 py-1 font-semibold leading-tight"
        style={{ fontSize: height >= 200 ? 17 : 14 }}
        data-testid="name-bar"
      >
        {name}
      </div>
    </TileFrame>
  );
}

/** Profile photo, or initials when there's none or it fails to load (never a broken image). */
function ParticipantAvatar({ name, photoUrl, size }: { name: string; photoUrl: string | null; size: number }) {
  const [failed, setFailed] = useState(false);
  useEffect(() => setFailed(false), [photoUrl]);
  const showPhoto = photoUrl !== null && !failed;
  return (
    <div
      className="flex items-center justify-center overflow-hidden rounded-full bg-primary/80 font-semibold text-white"
      style={{ width: size, height: size, fontSize: Math.round(size * 0.38) }}
    >
      {showPhoto ? (
        // eslint-disable-next-line @next/next/no-img-element -- token-gated route, not an optimizable static image
        <img src={photoUrl} alt="" className="h-full w-full object-cover" onError={() => setFailed(true)} />
      ) : (
        <span aria-hidden>{initialsFor(name)}</span>
      )}
    </div>
  );
}

function MoreTile({ count, height }: { count: number; height: number }) {
  return (
    <TileFrame height={height}>
      <div className="flex h-full w-full flex-col items-center justify-center" data-testid="more-tile">
        <span className="font-semibold" style={{ fontSize: Math.round(height * 0.28) }}>
          +{count}
        </span>
        <span className="text-sm text-white/70">more</span>
      </div>
    </TileFrame>
  );
}
