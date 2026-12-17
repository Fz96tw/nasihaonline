// Pure rules for Nasiha Conference's own recording template (the page
// LiveKit's egress recorder loads instead of its stock template; see
// app/recording-template/page.tsx and components/recording/recording-template.tsx).
// No imports, so node --test can run it directly.

/** Where the template page lives; egress appends ?layout=&url=&token=. */
export const RECORDING_TEMPLATE_PATH = "/recording-template";

export type RecordingLayout = "speaker" | "grid";

/**
 * Speaker layout (share large, cameras in a strip) while someone is
 * sharing, an equal grid otherwise. The template derives this from the
 * room itself, so it follows a share starting or stopping straight away
 * instead of waiting for the webhook's updateLayout call.
 */
export function layoutFor(hasScreenShare: boolean): RecordingLayout {
  return hasScreenShare ? "speaker" : "grid";
}

// Built with new RegExp: a /u literal needs a newer tsconfig target.
const NOT_LETTER_OR_DIGIT = new RegExp("[^\\p{L}\\p{N}]", "gu");
const HONORIFICS = new Set(["dr", "prof", "mr", "mrs", "ms", "mx", "sir", "eng"]);

/** "Dr. Amina Yusuf" -> "AY", "sam (guest)" -> "S", "" -> "?". */
export function initialsFor(name: string): string {
  const words = name
    .replace(/\([^)]*\)/g, " ")
    .split(/\s+/)
    .map((word) => word.replace(NOT_LETTER_OR_DIGIT, ""))
    .filter((word) => word.length > 0);
  const named = words.filter((word) => !HONORIFICS.has(word.toLowerCase()));
  const parts = named.length > 0 ? named : words;
  if (parts.length === 0) return "?";
  const first = parts[0];
  const last = parts.length > 1 ? parts[parts.length - 1] : "";
  return (Array.from(first)[0] + (last ? Array.from(last)[0] : "")).toUpperCase();
}

/** Label over a screen share: "Amina Yusuf's screen". */
export function shareLabel(name: string): string {
  const trimmed = name.trim();
  return trimmed ? `${trimmed}'s screen` : "Shared screen";
}

export type SlotPlan = {
  /** Participant tiles to draw. */
  shown: number;
  /** Participants left out, shown as one "+N more" tile (0 = no such tile). */
  hidden: number;
};

/**
 * How many of `total` participants fit in `capacity` slots. When they don't
 * all fit, the last slot becomes the "+N more" tile, so N counts everyone
 * not drawn and the recording never understates who was there.
 */
export function planSlots(total: number, capacity: number): SlotPlan {
  const count = Math.max(0, Math.floor(total));
  const slots = Math.max(1, Math.floor(capacity));
  if (count <= slots) return { shown: count, hidden: 0 };
  const shown = slots - 1;
  return { shown, hidden: count - shown };
}

export const STRIP_TILE_HEIGHT = 104;
export const TILE_GAP = 8;

/** Tiles of `tileHeight` that fit down a strip `height` tall (at least 1). */
export function stripCapacity(height: number, tileHeight = STRIP_TILE_HEIGHT, gap = TILE_GAP): number {
  return Math.max(1, Math.floor((height + gap) / (tileHeight + gap)));
}

export type GridShape = { cols: number; rows: number; tileWidth: number; tileHeight: number };

/** The column count that gives `count` 16:9 tiles the most room in width x height. */
export function gridShape(count: number, width: number, height: number, gap = TILE_GAP): GridShape {
  const n = Math.max(1, Math.floor(count));
  let best: GridShape = { cols: 1, rows: n, tileWidth: 0, tileHeight: 0 };
  for (let cols = 1; cols <= n; cols++) {
    const rows = Math.ceil(n / cols);
    const cellWidth = (width - gap * (cols - 1)) / cols;
    const cellHeight = (height - gap * (rows - 1)) / rows;
    const tileWidth = Math.min(cellWidth, (cellHeight * 16) / 9);
    if (tileWidth > best.tileWidth) best = { cols, rows, tileWidth, tileHeight: (tileWidth * 9) / 16 };
  }
  return best;
}

/** Smallest grid tile that still shows a readable name bar and photo. */
export const MIN_GRID_TILE_HEIGHT = 120;
const MAX_GRID_TILES = 49;

/** Most tiles the grid can hold at width x height before they get too small. */
export function gridCapacity(width: number, height: number, minTileHeight = MIN_GRID_TILE_HEIGHT, gap = TILE_GAP): number {
  let capacity = 1;
  for (let n = 2; n <= MAX_GRID_TILES; n++) {
    if (gridShape(n, width, height, gap).tileHeight < minTileHeight) break;
    capacity = n;
  }
  return capacity;
}

/** Title-bar date, e.g. "December 17, 2026", in the meeting's own timezone. */
export function recordingDateLabel(date: Date, timeZone?: string | null): string {
  const options: Intl.DateTimeFormatOptions = { year: "numeric", month: "long", day: "numeric" };
  try {
    return date.toLocaleDateString("en-US", { ...options, timeZone: timeZone || "America/New_York" });
  } catch {
    return date.toLocaleDateString("en-US", { ...options, timeZone: "America/New_York" });
  }
}

/** The parts of a verified LiveKit token's claims the template checks. */
export type RecorderClaims = { video?: { room?: string; roomJoin?: boolean; recorder?: boolean } };

/**
 * The room a token lets the egress recorder into, or null. Only a recorder
 * grant counts: a member's ordinary join token (which never has
 * `recorder`) can't be used to open the template or its photo route.
 */
export function recorderRoom(claims: RecorderClaims | null | undefined): string | null {
  const video = claims?.video;
  if (!video || video.recorder !== true || video.roomJoin !== true) return null;
  return typeof video.room === "string" && video.room.length > 0 ? video.room : null;
}

/** Path of a participant's photo for the template; the recorder token is the only credential. */
export function recordingPhotoPath(identity: string, token: string): string {
  return `/api/recording-template/photo/${encodeURIComponent(identity)}?token=${encodeURIComponent(token)}`;
}
