// The Zod schemas that replaced hand-written body checks in the meeting chat,
// meeting message and contribution reject routes. Each case pins what the
// old checks accepted or refused, so the conversion changed nothing
// legitimate callers send.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { rejectContributionBodySchema } from "./contribution.ts";
import { MEETING_MESSAGE_MAX_LENGTH, meetingChatMessageSchema, meetingMessageFormSchema } from "./meeting.ts";

const issue = (result: { success: boolean; error?: { issues: { message: string }[] } }) => result.error?.issues[0]?.message;

describe("meeting chat message body", () => {
  test("accepts what LiveKit's chat sends", () => {
    const result = meetingChatMessageSchema.safeParse({ id: "CM_abc123", message: "Hello all", timestamp: 1733350000000 });
    assert.ok(result.success);
    assert.deepEqual(result.data, { id: "CM_abc123", message: "Hello all", timestamp: 1733350000000 });
  });

  test("refuses a missing or empty id or message, as before", () => {
    for (const body of [{}, { id: "x", timestamp: 1 }, { message: "hi", timestamp: 1 }, { id: "", message: "hi", timestamp: 1 }, { id: "x", message: "", timestamp: 1 }, { id: 5, message: "hi", timestamp: 1 }]) {
      const result = meetingChatMessageSchema.safeParse(body);
      assert.equal(result.success, false, JSON.stringify(body));
      assert.equal(issue(result), "Missing id or message.", JSON.stringify(body));
    }
  });

  test("refuses a missing or non-numeric timestamp, as before", () => {
    for (const timestamp of [undefined, "1733350000000", null, Number.NaN]) {
      const result = meetingChatMessageSchema.safeParse({ id: "x", message: "hi", timestamp });
      assert.equal(issue(result), "Missing timestamp.", String(timestamp));
    }
  });

  test("new: caps the message and id length", () => {
    assert.ok(meetingChatMessageSchema.safeParse({ id: "x", message: "a".repeat(20_000), timestamp: 1 }).success);
    assert.equal(meetingChatMessageSchema.safeParse({ id: "x", message: "a".repeat(20_001), timestamp: 1 }).success, false);
    assert.equal(meetingChatMessageSchema.safeParse({ id: "x".repeat(201), message: "hi", timestamp: 1 }).success, false);
  });
});

describe("meeting waiting-room message form", () => {
  const image = new File([new Uint8Array([1, 2, 3])], "pic.png", { type: "image/png" });

  test("trims the message, and a blank or missing message clears it, as before", () => {
    assert.equal(meetingMessageFormSchema.parse({ message: "  Welcome!  ", image: null, removeImage: null }).message, "Welcome!");
    assert.equal(meetingMessageFormSchema.parse({ message: "   ", image: null, removeImage: null }).message, null);
    assert.equal(meetingMessageFormSchema.parse({ message: null, image: null, removeImage: null }).message, null);
  });

  test("keeps a non-empty image File and ignores an empty one or a non-file, as before", () => {
    assert.equal(meetingMessageFormSchema.parse({ message: null, image, removeImage: null }).image, image);
    assert.equal(meetingMessageFormSchema.parse({ message: null, image: new File([], "empty.png"), removeImage: null }).image, null);
    assert.equal(meetingMessageFormSchema.parse({ message: null, image: "not a file", removeImage: null }).image, null);
  });

  test("removeImage is true only for the string 'true', as before", () => {
    assert.equal(meetingMessageFormSchema.parse({ message: null, image: null, removeImage: "true" }).removeImage, true);
    for (const value of [null, "false", "1", "TRUE"]) {
      assert.equal(meetingMessageFormSchema.parse({ message: null, image: null, removeImage: value }).removeImage, false, String(value));
    }
  });

  test("new: caps the message length", () => {
    assert.ok(meetingMessageFormSchema.safeParse({ message: "a".repeat(MEETING_MESSAGE_MAX_LENGTH), image: null, removeImage: null }).success);
    assert.equal(meetingMessageFormSchema.safeParse({ message: "a".repeat(MEETING_MESSAGE_MAX_LENGTH + 1), image: null, removeImage: null }).success, false);
  });
});

describe("contribution reject body", () => {
  test("a peer's empty body and an admin's reason both pass through, as before", () => {
    assert.deepEqual(rejectContributionBodySchema.parse({}), {});
    assert.deepEqual(rejectContributionBodySchema.parse({ reason: "Not a real session" }), { reason: "Not a real session" });
  });

  test("new: a reason over the admin form's 1000-character limit, or not a string, is refused", () => {
    assert.equal(rejectContributionBodySchema.safeParse({ reason: "a".repeat(1001) }).success, false);
    assert.equal(rejectContributionBodySchema.safeParse({ reason: 42 }).success, false);
  });
});
