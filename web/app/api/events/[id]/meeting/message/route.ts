import { NextResponse } from "next/server";
import { AuthError, authErrorResponse, requireUser } from "@/lib/auth";
import { EventError, updateEventMeetingMessage } from "@/lib/events-server";
import { meetingMessageFormSchema } from "@/lib/validation/meeting";

/**
 * PATCH /api/events/:id/meeting/message — host-only (meeting-join-experience).
 * Multipart, same shape as PATCH /api/events/:id's hero-image handling:
 * an optional replacement image travels alongside the text message.
 */
export async function PATCH(request: Request, { params }: { params: Promise<{ id: string }> }) {
  let user;
  try {
    user = await requireUser();
  } catch (error) {
    if (error instanceof AuthError) return authErrorResponse(error);
    throw error;
  }

  const { id } = await params;
  const formData = await request.formData();

  const parsed = meetingMessageFormSchema.safeParse({
    message: formData.get("message"),
    image: formData.get("image"),
    removeImage: formData.get("removeImage"),
  });
  if (!parsed.success) {
    return NextResponse.json({ error: parsed.error.issues[0]?.message ?? "Invalid request." }, { status: 400 });
  }
  const { message, image, removeImage } = parsed.data;

  try {
    await updateEventMeetingMessage(id, user, { message, image, removeImage });
    return NextResponse.json({ ok: true });
  } catch (error) {
    if (error instanceof EventError) {
      return NextResponse.json({ error: error.message }, { status: error.status });
    }
    throw error;
  }
}
