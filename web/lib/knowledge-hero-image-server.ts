import "server-only";
import { db } from "@/lib/db";
import { deleteKnowledgeItemHeroImage } from "@/lib/storage";

/**
 * Deletes a library/peer-review hero image object only once no row still
 * points at it. The key can be shared: publishReviewItemToLibrary copies a
 * ReviewItem's heroImageUrl onto its KnowledgeItem as-is, so replacing,
 * removing or deleting the image on one side would otherwise break the
 * other's banner. Call after the owning row's own update/delete has
 * committed, so that row no longer counts as a reference.
 */
export async function deleteKnowledgeHeroImageIfUnreferenced(key: string | null): Promise<void> {
  if (!key || (await isKnowledgeHeroImageReferenced(key))) return;
  await deleteKnowledgeItemHeroImage(key);
}

/** True while any library or peer-review item still uses this hero image key. */
export async function isKnowledgeHeroImageReferenced(key: string): Promise<boolean> {
  const [knowledgeRefs, reviewRefs] = await Promise.all([
    db.knowledgeItem.count({ where: { heroImageUrl: key } }),
    db.reviewItem.count({ where: { heroImageUrl: key } }),
  ]);
  return knowledgeRefs + reviewRefs > 0;
}
