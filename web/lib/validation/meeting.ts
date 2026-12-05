import { z } from "zod";

// Shared by the Event and Meeting Request meeting routes, which take the
// same bodies.

/**
 * POST …/meeting/chat: one LiveKit chat message the local participant sent,
 * staged for the meeting's transcript. The limits are generous (LiveKit's
 * chat has none) and only there to stop oversized rows.
 */
export const meetingChatMessageSchema = z.object({
  id: z.string({ error: "Missing id or message." }).min(1, "Missing id or message.").max(200, "Invalid message id."),
  message: z.string({ error: "Missing id or message." }).min(1, "Missing id or message.").max(20_000, "This message is too long to save."),
  timestamp: z.number({ error: "Missing timestamp." }),
});

export const MEETING_MESSAGE_MAX_LENGTH = 5000;

/**
 * PATCH …/meeting/message multipart fields: the waiting-room message (blank
 * clears it), an optional replacement image, and `removeImage=true`.
 */
export const meetingMessageFormSchema = z.object({
  message: z
    .unknown()
    .transform((value) => (typeof value === "string" && value.trim().length > 0 ? value.trim() : null))
    .pipe(z.string().max(MEETING_MESSAGE_MAX_LENGTH, `Keep the message under ${MEETING_MESSAGE_MAX_LENGTH} characters.`).nullable()),
  image: z.unknown().transform((value): File | null => (value instanceof File && value.size > 0 ? value : null)),
  removeImage: z.unknown().transform((value) => value === "true"),
});
