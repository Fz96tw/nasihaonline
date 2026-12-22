import type { Metadata } from "next";
import { pickDefaultForum } from "@/lib/query-params";
import { redirect } from "next/navigation";
import { getSessionUser } from "@/lib/auth";
import { getForumCategories } from "@/lib/forums-server";
import { getKnowledgeCategories } from "@/lib/library-server";
import { getAllCommunities, getOrCreateProfile } from "@/lib/profile-server";
import { getAllSkills } from "@/lib/skills-server";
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

export default async function NewPostPage({ searchParams }: { searchParams: { forum?: string; intro?: string; help?: string } }) {
  const user = await getSessionUser();
  if (!user) redirect("/sign-in");

  const isPrivileged = user.role === Role.moderator || user.role === Role.admin;
  const [forums, categories, communities, profile, skills] = await Promise.all([
    getForumCategories(user.id, isPrivileged),
    getKnowledgeCategories(),
    getAllCommunities(),
    getOrCreateProfile(user.id),
    getAllSkills(),
  ]);
  // ?forum=<slug> pre-selects the "Post to" chip — only among forums the
  // member can reach. Otherwise: General (everyone), else the first
  // community-less forum, else whatever the member can reach. ?help=1 (Need
  // help? → "Ask the community", §4.19) starts with "I'm asking for help"
  // ticked; with no ?forum= that lands in General, so every member sees it.
  // (?forum=need-help, the retired Need help forum, falls through to General.)
  const defaultForum = pickDefaultForum(forums, searchParams.forum);
  if (!defaultForum) redirect("/whats-new");

  return (
    <main className="mx-auto flex max-w-2xl flex-col gap-6 px-3 py-4 sm:px-8 sm:py-8">
      <h1 className="text-2xl font-bold tracking-tight">Create a post</h1>
      <NewThreadForm
        skills={skills.map(({ id, name }) => ({ id, name }))}
        variant="post"
        forumId={defaultForum.id}
        forums={forums}
        currentUserId={user.id}
        categories={categories}
        communities={communities}
        myCommunityIds={profile.communities.map((c) => c.community.id)}
        initialTitle={searchParams.intro === "1" ? INTRO_TITLE : ""}
        initialBody={searchParams.intro === "1" ? INTRO_BODY : ""}
        initialHelpRequest={searchParams.help === "1" || searchParams.forum === "need-help"}
      />
    </main>
  );
}
