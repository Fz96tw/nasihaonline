import { NextResponse } from "next/server";
import { Readable } from "node:stream";
import { AuthError, authErrorResponse, getOptionalUser } from "@/lib/auth";
import { db } from "@/lib/db";
import { getKnowledgeDocumentObject, getKnowledgeDocumentObjectRange } from "@/lib/storage";
import { parseByteRange } from "@/lib/http-range";
import { documentHeaders } from "@/lib/document-headers";
import { KnowledgeStatus } from "@/lib/generated/prisma/enums";
import { isKnowledgeItemPubliclyReadable } from "@/lib/library-server";

/**
 * Streams a Knowledge Library document from MinIO through our own origin —
 * same proxy rationale as app/api/blog/hero/[...key]/route.ts. Unlike the
 * blog hero proxy (public images on a public route), /library is member-only
 * (§4.9's IA) and a pending_review item's attachment must stay invisible to
 * anyone but its contributor and Stewards/admins until published — so this
 * checks the owning KnowledgeItem's status/contributor, not just whether the
 * object exists.
 */
export async function GET(request: Request, { params }: { params: { key: string[] } }) {
  let user;
  try {
    // null = signed-out reader (public Library detail pages, SEO objective
    // 789ae42a) — only gets attachments of publicly readable items.
    user = await getOptionalUser();
  } catch (error) {
    if (error instanceof AuthError) return authErrorResponse(error);
    throw error;
  }

  const objectKey = params.key.join("/");
  const attachment = await db.knowledgeAttachment.findFirst({
    where: { objectKey },
    select: { fileName: true, knowledgeItem: { select: { status: true, visibility: true, contributorId: true } } },
  });
  if (!attachment) {
    return new NextResponse(null, { status: 404 });
  }

  const { status, contributorId } = attachment.knowledgeItem;
  const canView = user
    ? status === KnowledgeStatus.published ||
      status === KnowledgeStatus.flagged ||
      contributorId === user.id ||
      user.role === "moderator" ||
      user.role === "admin"
    : isKnowledgeItemPubliclyReadable(attachment.knowledgeItem);
  if (!canView) {
    return new NextResponse(null, { status: 404 });
  }

  const object = await getKnowledgeDocumentObject(objectKey);
  if (!object) {
    return new NextResponse(null, { status: 404 });
  }

  // Download-only for anything but image/video previews, always nosniff (lib/document-headers.ts).
  const headers = documentHeaders(object.contentType, attachment.fileName);

  // Range support so a <video> can seek.
  const range = parseByteRange(request.headers.get("range"), object.size);
  if (range === "unsatisfiable") {
    (object.stream as Readable).destroy();
    return new NextResponse(null, { status: 416, headers: { "Content-Range": `bytes */${object.size}` } });
  }
  if (range) {
    (object.stream as Readable).destroy();
    const partial = await getKnowledgeDocumentObjectRange(objectKey, range.start, range.end);
    if (!partial) return new NextResponse(null, { status: 404 });
    headers["Content-Range"] = `bytes ${range.start}-${range.end}/${object.size}`;
    headers["Content-Length"] = String(range.end - range.start + 1);
    return new NextResponse(Readable.toWeb(partial as Readable) as ReadableStream, { status: 206, headers });
  }
  headers["Content-Length"] = String(object.size);
  return new NextResponse(Readable.toWeb(object.stream as Readable) as ReadableStream, { headers });
}
