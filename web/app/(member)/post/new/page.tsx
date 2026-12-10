import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { getSessionUser } from "@/lib/auth";
import { getForumCategories } from "@/lib/forums-server";
import { getKnowledgeCategories } from "@/lib/library-server";
import { getAllCommunities, getOrCreateProfile } from "@/lib/profile-server";
import { NewThreadForm } from "@/components/forums/new-thread-form";
import { Role } from "@/lib/generated/prisma/enums";

export const metadata: Metadata = {
  title: "Create a Post",
};

/**
 * /post/new — the What's New compose button's destination. Presents posting
 * as a feed post with "Post to" / "Category" chips; underneath, the chips map
 * onto forums (getForumCategories already applies community gating and omits
 * inactive and system forums) and submit creates an ordinary forum thread,
 * after which the member lands back on the feed.
 */
/** The "Introduce yourself" tile's starter text (§4.19). */
const INTRO_TITLE = "Hello from a new member";
const INTRO_BODY = "Hi, I'm… I work in… I'm hoping to learn about…";

export default async function NewPostPage({ searchParams }: { searchParams: { forum?: string; intro?: string } }) {
  const user = await getSessionUser();
  if (!user) redirect("/sign-in");

  const isPrivileged = user.role === Role.moderator || user.role === Role.admin;
  const [forums, categories, communities, profile] = await Promise.all([
    getForumCategories(user.id, isPrivileged),
    getKnowledgeCategories(),
    getAllCommunities(),
    getOrCreateProfile(user.id),
  ]);
  // ?forum=<slug> pre-selects the "Post to" chip (e.g. Need help? → "Ask the
  // community" links ?forum=need-help, §4.13) — only among forums the member
  // can reach. Otherwise: General (everyone), else the first community-less
  // forum, else whatever the member can reach.
  const defaultForum =
    (searchParams.forum ? forums.find((forum) => forum.slug === searchParams.forum) : undefined) ??
    forums.find((forum) => forum.slug === "general") ??
    forums.find((forum) => forum.communityId === null) ??
    forums[0];
  if (!defaultForum) redirect("/whats-new");

  return (
    <main className="mx-auto flex max-w-2xl flex-col gap-6 p-8">
      <h1 className="text-2xl font-bold tracking-tight">Create a post</h1>
      <NewThreadForm
        variant="post"
        forumId={defaultForum.id}
        forums={forums}
        currentUserId={user.id}
        categories={categories}
        communities={communities}
        myCommunityIds={profile.communities.map((c) => c.community.id)}
        initialTitle={searchParams.intro === "1" ? INTRO_TITLE : ""}
        initialBody={searchParams.intro === "1" ? INTRO_BODY : ""}
      />
    </main>
  );
}
