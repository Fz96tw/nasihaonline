import Link from "next/link";
import { requireAdminPage } from "@/lib/admin-page";
import { getFlaggedContent } from "@/lib/moderation-server";
import { ContentModerationQueue } from "@/components/admin/content-moderation-queue";

/**
 * Gated to moderator OR admin, unlike most of /admin (admin-only) — same
 * scoping as /admin/library/review-queue, since Library Stewards/forum
 * moderators are moderators, not necessarily full admins (§11).
 */
export default async function AdminContentPage() {
  const user = await requireAdminPage(["moderator", "admin"]);

  const items = await getFlaggedContent();

  return (
    <main className="mx-auto flex min-h-screen w-full max-w-4xl flex-col gap-6 p-8">
      <div>
        <Link
          href={user.role === "admin" ? "/admin" : "/dashboard"}
          className="text-sm text-muted-foreground hover:underline"
        >
          ← Back to {user.role === "admin" ? "Admin" : "Dashboard"}
        </Link>
        <h1 className="mt-2 text-3xl font-bold tracking-tight">Content Moderation</h1>
        <p className="text-muted-foreground">
          Flagged Library items (blog posts included) and Forum posts — one shared queue.
        </p>
      </div>

      <ContentModerationQueue initialItems={items} />
    </main>
  );
}
