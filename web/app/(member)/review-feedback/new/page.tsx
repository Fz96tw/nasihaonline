import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { getSessionUser } from "@/lib/auth";
import { getReviewCategories, getReviewTags } from "@/lib/review-server";
import { getAllSkills } from "@/lib/skills-server";
import { getAllCommunities } from "@/lib/profile-server";
import { SubmitReviewItemForm } from "@/components/review/submit-review-item-form";

export const metadata: Metadata = {
  title: "Submit Item for Peer Review",
};

/**
 * /review-feedback/new — "Submit Item for Peer Review". Member-auth
 * only, no tier gate (same as Library's Submit Resource page).
 */
export default async function NewReviewItemPage() {
  const user = await getSessionUser();
  if (!user) redirect("/sign-in");

  const [categories, tags, communities, skills] = await Promise.all([
    getReviewCategories(),
    getReviewTags(),
    getAllCommunities(),
    getAllSkills(),
  ]);

  return (
    <main className="mx-auto flex max-w-2xl flex-col gap-8 px-3 py-4 sm:px-8 sm:py-8">
      <div>
        <h1 className="text-3xl font-bold tracking-tight">Submit Item for Peer Review</h1>
        <p className="text-muted-foreground">
          Share your work with a hand-picked group of reviewers, or open a call for community volunteers.
        </p>
      </div>

      <SubmitReviewItemForm categories={categories} communities={communities} tags={tags} skills={skills.map(({ id, name }) => ({ id, name }))} currentUserId={user.id} />
    </main>
  );
}
