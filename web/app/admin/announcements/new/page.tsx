import Link from "next/link";
import { requireAdminPage } from "@/lib/admin-page";
import { AnnouncementForm } from "@/components/admin/announcement-form";
import { getAnnouncementTemplate } from "@/lib/announcements-server";
import { getAnnouncementHeroImageUrl } from "@/lib/storage";

export default async function NewAnnouncementPage({
  searchParams,
}: {
  searchParams: { fromId?: string };
}) {
  await requireAdminPage();

  const { fromId } = searchParams;
  let templateAnnouncement;
  if (fromId) {
    const template = await getAnnouncementTemplate(fromId);
    if (template) {
      templateAnnouncement = {
        sourceId: fromId,
        title: template.title,
        body: template.body,
        heroImageDisplayUrl: getAnnouncementHeroImageUrl(template.heroImageUrl),
      };
    }
  }

  return (
    <main className="mx-auto flex min-h-screen w-full max-w-2xl flex-col gap-6 p-8">
      <div>
        <Link href="/admin/announcements" className="text-sm text-muted-foreground hover:underline">
          ← Back to Announcements
        </Link>
        <h1 className="mt-2 text-3xl font-bold tracking-tight">Send Announcement</h1>
        <p className="text-muted-foreground">
          Broadcasts immediately to every member, in-app and by email, regardless of their
          notification preferences.
        </p>
      </div>
      <AnnouncementForm templateAnnouncement={templateAnnouncement} />
    </main>
  );
}
