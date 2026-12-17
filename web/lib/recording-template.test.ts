// Nasiha Conference recording template (Planwright objective c641bb00):
// the page LiveKit's egress recorder films instead of its stock template.
// Rules are tested directly; what the page draws is checked against the
// component's source, the same way spotlight-wiring.test.ts does.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, test } from "node:test";
import { fileURLToPath } from "node:url";
import { AccessToken, TokenVerifier } from "livekit-server-sdk";
import {
  STRIP_TILE_HEIGHT,
  gridCapacity,
  gridShape,
  initialsFor,
  layoutFor,
  planSlots,
  recorderRoom,
  recordingDateLabel,
  recordingPhotoPath,
  shareLabel,
  stripCapacity,
  type RecorderClaims,
} from "./recording-template.ts";

const WEB = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (path: string) => readFileSync(join(WEB, path), "utf8");
const template = read("components/recording/recording-template.tsx");
const page = read("app/recording-template/page.tsx");
const photoRoute = read("app/api/recording-template/photo/[identity]/route.ts");
const server = read("lib/recording-template-server.ts");
const egress = read("lib/livekit-egress.ts");

/** The body of one function component in the template source. */
function component(name: string): string {
  const start = template.indexOf(`function ${name}(`);
  assert.ok(start >= 0, `${name} not found`);
  const next = template.indexOf("\nfunction ", start + 1);
  return template.slice(start, next === -1 ? undefined : next);
}

describe("Recording template: who gets a tile", () => {
  test("[AC:c641bb00:ac_1] every participant gets a camera entry, real or placeholder; only the recorder is left out", () => {
    const stage = component("RecordingStage");
    assert.match(stage, /source: Track\.Source\.Camera, withPlaceholder: true/, "camera-off participants need a placeholder entry");
    assert.match(stage, /onlySubscribed: false/);
    assert.match(stage, /filter\(\(trackRef\) => !trackRef\.participant\.isLocal\)/, "the recorder is the local participant");
    assert.doesNotMatch(stage, /Track\.Kind\.Video/, "tiles must not be limited to video tracks");
  });

  test("[AC:c641bb00:ac_1] the stage gets real height, so slots are sized from the space, not from one tile", () => {
    // LiveKitRoom wraps its children in its own div; without the flex column
    // on it, the strip measured itself one tile tall and drew only "+2".
    assert.match(component("RecordingTemplate"), /className="flex min-h-0 flex-1 flex-col"/);
    const speaker = component("SpeakerLayout");
    assert.match(speaker, /const \[stageRef, stage\] = useElementSize/);
    assert.match(speaker, /<div ref=\{stageRef\} className="absolute inset-0/);
  });

  test("[AC:c641bb00:ac_1] when everyone fits, every participant is drawn", () => {
    for (let total = 0; total <= 12; total++) assert.deepEqual(planSlots(total, 12), { shown: total, hidden: 0 });
    // 10 people, 7 of them camera-off, at the recording's 1280x720 (minus the 40px title bar): the grid holds them all.
    assert.ok(gridCapacity(1264, 664) >= 10, `grid holds only ${gridCapacity(1264, 664)}`);
  });
});

describe("Recording template: names and photos", () => {
  test("[AC:c641bb00:ac_2] every tile, camera on or off, has a name bar with the display name", () => {
    const tile = component("ParticipantTile");
    const nameBar = tile.indexOf('data-testid="name-bar"');
    assert.ok(nameBar > 0, "tile has no name bar");
    assert.ok(nameBar > tile.lastIndexOf(")}"), "the name bar sits outside the camera-on/off branch, so both get it");
    assert.match(tile, /const name = participant\.name \|\| participant\.identity/);
    assert.match(tile, /fontSize: height >= 200 \? 17 : 14/, "readable size at strip and grid sizes");
    assert.match(tile, /bg-black\/65/, "name bar has a solid backing so it reads over any video");
  });

  test("[AC:c641bb00:ac_3] camera-off tiles show the profile photo when the recorder token verified, else initials", () => {
    const tile = component("ParticipantTile");
    assert.match(tile, /cameraOn = isTrackReference\(trackRef\) && !muted && trackRef\.publication\.isSubscribed/);
    assert.match(tile, /photoToken \? recordingPhotoPath\(participant\.identity, photoToken\) : null/);
    const avatar = component("ParticipantAvatar");
    assert.match(avatar, /showPhoto \?/);
    assert.match(avatar, /initialsFor\(name\)/);
    assert.equal(
      recordingPhotoPath("user 1", "a.b/c"),
      "/api/recording-template/photo/user%201?token=a.b%2Fc",
    );
    assert.match(photoRoute, /getRecordingParticipantPhotoKey\(roomName, identity\)/);
    assert.match(photoRoute, /getAvatarObject\(key\)/);
  });

  test("[AC:c641bb00:ac_3] initials come from the first and last name, skipping titles and the guest tag", () => {
    assert.equal(initialsFor("Amina Yusuf"), "AY");
    assert.equal(initialsFor("Dr. Amina bint Yusuf"), "AY");
    assert.equal(initialsFor("sam (guest)"), "S");
    assert.equal(initialsFor("Dr."), "D");
    assert.equal(initialsFor("  "), "?");
    assert.equal(initialsFor("Émile Zola"), "ÉZ");
  });

  test("[AC:c641bb00:ac_9] a photo that fails to load falls back to initials, never a broken image", () => {
    const avatar = component("ParticipantAvatar");
    assert.match(avatar, /onError=\{\(\) => setFailed\(true\)\}/);
    assert.match(avatar, /const showPhoto = photoUrl !== null && !failed/);
    assert.match(photoRoute, /status: 404/, "a photo the route can't serve is a 404, which trips onError");
  });
});

describe("Recording template: overflow", () => {
  test("[AC:c641bb00:ac_4] when not everyone fits, the last slot is \"+N more\" and N counts everyone not drawn", () => {
    assert.deepEqual(planSlots(10, 5), { shown: 4, hidden: 6 });
    assert.deepEqual(planSlots(6, 5), { shown: 4, hidden: 2 });
    assert.deepEqual(planSlots(5, 5), { shown: 5, hidden: 0 });
    assert.deepEqual(planSlots(3, 1), { shown: 0, hidden: 3 });
    for (let total = 0; total <= 60; total++) {
      for (let capacity = 1; capacity <= 20; capacity++) {
        const { shown, hidden } = planSlots(total, capacity);
        assert.equal(shown + hidden, total, "every participant is either drawn or counted");
        assert.ok(shown + (hidden > 0 ? 1 : 0) <= capacity, "the +N tile takes a slot of its own");
      }
    }
  });

  test("[AC:c641bb00:ac_4] the strip and the grid size their slots from the space they have", () => {
    // 1280x720 recording, minus the title bar and padding: 6 strip slots.
    assert.equal(stripCapacity(664), 6);
    assert.equal(stripCapacity(560), 5);
    assert.equal(stripCapacity(50), 1);
    assert.ok(STRIP_TILE_HEIGHT >= 100, "strip tiles stay big enough for a name bar");
    const shape = gridShape(9, 1264, 664);
    assert.equal(shape.cols * shape.rows >= 9, true);
    assert.ok(gridShape(gridCapacity(1264, 664), 1264, 664).tileHeight >= 120);
    for (const name of ["SpeakerLayout", "GridLayout"]) {
      const body = component(name);
      assert.match(body, /useOrderedTiles\(cameras, capacity\)/);
      assert.match(body, /hidden > 0 \? <MoreTile count=\{hidden\}/);
    }
    assert.match(component("useOrderedTiles"), /useVisualStableUpdate\(cameras, Math\.max\(1, plan\.shown\)\)/, "a hidden speaker swaps into a drawn slot, not the +N slot");
  });
});

describe("Recording template: screen share and layout", () => {
  test("[AC:c641bb00:ac_5] a screen share is labelled with the presenter's name", () => {
    assert.equal(shareLabel("Amina Yusuf"), "Amina Yusuf's screen");
    assert.equal(shareLabel("  "), "Shared screen");
    const speaker = component("SpeakerLayout");
    assert.match(speaker, /const presenter = share\.participant\.name \|\| share\.participant\.identity/);
    assert.match(speaker, /\{shareLabel\(presenter\)\}/);
  });

  test("[AC:c641bb00:ac_7] speaker layout while someone shares, grid otherwise, following the room as it changes", () => {
    assert.equal(layoutFor(true), "speaker");
    assert.equal(layoutFor(false), "grid");
    const stage = component("RecordingStage");
    assert.match(stage, /const layout = layoutFor\(share !== undefined\)/);
    assert.match(stage, /source: Track\.Source\.ScreenShare/);
    // Recordings still on LiveKit's stock template keep the webhook-driven switch.
    assert.match(egress, /export async function syncRecordingLayout/);
    assert.match(egress, /\.\.\.\(customBaseUrl \? \{ customBaseUrl \} : \{\}\)/);
  });
});

describe("Recording template: title bar", () => {
  test("[AC:c641bb00:ac_6] the title bar shows the NASIHA mark, the meeting's title and the date", () => {
    const bar = component("TitleBar");
    assert.match(bar, /src="\/images\/nasihalogo-cropped\.png" alt="NASIHA"/);
    assert.match(bar, /\{title\}/);
    assert.match(bar, /\{dateLabel\}/);
    assert.match(page, /title=\{info\?\.title \?\? null\}/);
    assert.match(server, /select: \{ title: true, timezone: true \}/, "events use their title and timezone");
    assert.match(server, /title: meeting\.topic/, "1:1 meetings use their topic");
    assert.equal(recordingDateLabel(new Date("2026-12-18T03:00:00Z"), "America/New_York"), "December 17, 2026");
    assert.equal(recordingDateLabel(new Date("2026-12-18T03:00:00Z"), "Asia/Karachi"), "December 18, 2026");
    assert.equal(recordingDateLabel(new Date("2026-12-18T03:00:00Z"), "Not/AZone"), "December 17, 2026");
  });
});

describe("Recording template: access", () => {
  const KEY = "test-key";
  const SECRET = "test-secret-that-is-long-enough-for-hs256";

  async function claimsOf(token: string, secret = SECRET): Promise<RecorderClaims | null> {
    try {
      return (await new TokenVerifier(KEY, secret).verify(token)) as RecorderClaims;
    } catch {
      return null;
    }
  }

  test("[AC:c641bb00:ac_8] only a recorder token we signed unlocks a room; member tokens, forged and missing ones don't", async () => {
    const recorder = new AccessToken(KEY, SECRET, { identity: "EG_123" });
    recorder.addGrant({ room: "room-1", roomJoin: true, canSubscribe: true, canPublish: false, hidden: true, recorder: true });
    assert.equal(recorderRoom(await claimsOf(await recorder.toJwt())), "room-1");

    const member = new AccessToken(KEY, SECRET, { identity: "user-1", name: "Amina" });
    member.addGrant({ room: "room-1", roomJoin: true, canPublish: true, canSubscribe: true, roomAdmin: true });
    assert.equal(recorderRoom(await claimsOf(await member.toJwt())), null, "a member's join token isn't a recorder token");

    const forged = new AccessToken(KEY, "someone-elses-secret-long-enough-for-hs256", { identity: "x" });
    forged.addGrant({ room: "room-1", roomJoin: true, recorder: true });
    assert.equal(await claimsOf(await forged.toJwt()), null, "a token we didn't sign doesn't verify");

    assert.equal(recorderRoom(null), null);
    assert.equal(recorderRoom({ video: { recorder: true, roomJoin: true } }), null, "no room, nothing unlocked");
  });

  test("[AC:c641bb00:ac_8] without a verified recorder token the page shows no title, date or photos, and the photo route serves nothing", () => {
    assert.match(page, /if \(!url \|\| !token\) return <div className="fixed inset-0 z-\[100\] bg-black" \/>/);
    assert.match(page, /const info = roomName \? await getRecordingRoomInfo\(roomName\)/);
    assert.match(page, /dateLabel=\{roomName \? /);
    assert.match(page, /showPhotos=\{roomName !== null\}/);
    assert.match(component("RecordingTemplate"), /photoToken=\{showPhotos \? token : null\}/);
    assert.match(photoRoute, /const roomName = await verifyRecorderToken\(token\);\n\s+if \(!roomName\) return new NextResponse\(null, \{ status: 404 \}\)/);
    assert.match(server, /await roomService\.getParticipant\(roomName, identity\)/, "photos only for someone in that room");
    assert.match(server, /return recorderRoom\(claims as RecorderClaims\)/);
    assert.match(page, /robots: \{ index: false, follow: false \}/);
  });
});
