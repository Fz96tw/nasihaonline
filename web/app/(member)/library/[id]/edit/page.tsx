import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";
import { getSessionUser } from "@/lib/auth";
import { getKnowledgeItemForEdit, getKnowledgeCategories, getKnowledgeTags } from "@/lib/library-server";
import { getAllCommunities } from "@/lib/profile-server";
import { SubmitResourceForm } from "@/components/library/submit-resource-form";
import { SavedBanner } from "@/components/saved-banner";
import { Role, KnowledgeStatus } from "@/lib/generated/prisma/enums";

const STATUS_NOTE: Record<KnowledgeStatus, string> = {
  [KnowledgeStatus.draft]: "This is a draft — only you can see it. Submit it for review when you're ready.",
  [KnowledgeStatus.pending_review]: "This resource is awaiting Steward review.",
  [KnowledgeStatus.published]: "This resource is live in the Library — changes are visible immediately.",
  [KnowledgeStatus.flagged]: "This resource is live but flagged for review — changes are visible immediately.",
  [KnowledgeStatus.rejected]: "This resource was rejected — saving changes will resend it for review.",
  [KnowledgeStatus.unpublished]:
    "This resource is unpublished — only you can see it. Save changes to keep working on it, or submit it for review to republish.",
};

export const metadata: Metadata = {
  title: "Edit Resource",
};

/**
 * /library/[id]/edit (editing a submission, §4.9) — contributor, Library
 * Steward (moderator), or admin only. Unlike /blog/[slug]/edit, which only
 * ever loads an already-published post, a Library item is editable at any
 * status (draft/pending_review/published/flagged/rejected) — see
 * getKnowledgeItemForEdit. The requester is already authenticated and
 * already knows the id, so a plain 404 for "not found or not yours" is
 * sufficient, same reasoning as the Blog edit page.
 */
export default async function EditLibraryItemPage({ params }: { params: { id: string } }) {
  const user = await getSessionUser();
  if (!user) redirect("/sign-in");

  const item = await getKnowledgeItemForEdit(params.id);
  if (!item) notFound();

  const isPrivileged = user.role === Role.admin || user.role === Role.moderator;
  const isContributor = item.contributorId === user.id;
  if (!isPrivileged && !isContributor) notFound();

  const [categories, tags, communities] = await Promise.all([
    getKnowledgeCategories(),
    getKnowledgeTags(),
    getAllCommunities(),
  ]);

  return (
    <main className="mx-auto flex max-w-2xl flex-col gap-8 px-3 py-4 sm:px-8 sm:py-8">
      {/* Only ever set by a brand-new draft's "Save Draft" redirecting here
          for the first time — see submit-resource-form.tsx's onSubmit. */}
      <SavedBanner message="Draft saved." />
      <div>
        <h1 className="text-3xl font-bold tracking-tight">Edit Resource</h1>
        <p className="text-muted-foreground">{STATUS_NOTE[item.status]}</p>
      </div>

      <SubmitResourceForm categories={categories} communities={communities} tags={tags} existingItem={item} />
    </main>
  );
}
