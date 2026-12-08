import { NextResponse } from "next/server";
import { AuthError, authErrorResponse, requireUser } from "@/lib/auth";
import { KnowledgeItemError, unpublishKnowledgeItem } from "@/lib/library-server";
import { enqueueKnowledgeItemIndexSync } from "@/lib/queues/search-index-queue";

/**
 * POST /api/library/:id/unpublish — takes a published/flagged item back down
 * (§4.9), contributor or Steward/admin only; see unpublishKnowledgeItem. The
 * index re-sync drops it from search (syncKnowledgeItemToIndex only keeps
 * published/flagged items).
 */
export async function POST(_request: Request, { params }: { params: { id: string } }) {
  let user;
  try {
    user = await requireUser();
  } catch (error) {
    if (error instanceof AuthError) return authErrorResponse(error);
    throw error;
  }

  try {
    const item = await unpublishKnowledgeItem(params.id, user);
    await enqueueKnowledgeItemIndexSync(item.id);
    return NextResponse.json({ item });
  } catch (error) {
    if (error instanceof KnowledgeItemError) {
      return NextResponse.json({ error: error.message }, { status: error.status });
    }
    throw error;
  }
}
