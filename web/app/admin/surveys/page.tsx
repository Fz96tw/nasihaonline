import Link from "next/link";
import { requireAdminPage } from "@/lib/admin-page";
import { listSurveyHistory } from "@/lib/surveys-server";
import { Button } from "@/components/ui/button";
import { SurveyHistoryTable } from "@/components/admin/survey-history-table";

export default async function AdminSurveysPage() {
  await requireAdminPage();

  const surveys = await listSurveyHistory();

  return (
    <main className="mx-auto flex min-h-screen w-full max-w-6xl flex-col gap-6 p-8">
      <div className="flex items-center justify-between">
        <div>
          <Link href="/admin" className="text-sm text-muted-foreground hover:underline">
            ← Back to Admin
          </Link>
          <h1 className="mt-2 text-3xl font-bold tracking-tight">Surveys</h1>
          <p className="text-muted-foreground">
            Compose and send surveys to members, donors, and past event registrants.
          </p>
        </div>
        <Button asChild>
          <Link href="/admin/surveys/new">New Survey</Link>
        </Button>
      </div>

      <SurveyHistoryTable surveys={surveys} />
    </main>
  );
}
