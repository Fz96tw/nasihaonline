import Link from "next/link";
import { notFound } from "next/navigation";
import { requireAdminPage } from "@/lib/admin-page";
import { getSurveyRecipients } from "@/lib/surveys-server";
import { Button } from "@/components/ui/button";
import { SurveyRecipientTable } from "@/components/admin/survey-recipient-table";

export default async function SurveyRecipientsPage({ params }: { params: { id: string } }) {
  await requireAdminPage();

  const data = await getSurveyRecipients(params.id);
  if (!data) notFound();

  const respondedCount = data.recipients.filter((recipient) => recipient.respondedAt).length;
  const pendingCount = data.recipients.length - respondedCount;

  return (
    <main className="mx-auto flex min-h-screen w-full max-w-6xl flex-col gap-6 p-8">
      <div className="flex items-center justify-between">
        <div>
          <Link href="/admin/surveys" className="text-sm text-muted-foreground hover:underline">
            ← Back to Surveys
          </Link>
          <h1 className="mt-2 text-3xl font-bold tracking-tight">{data.survey.title}</h1>
          <p className="text-muted-foreground">
            {data.recipients.length} sent · {respondedCount} responded · {pendingCount} pending
          </p>
        </div>
        <div className="flex gap-2">
          <Button variant="outline" asChild>
            <Link href={`/admin/surveys/${params.id}/responses`}>Responses</Link>
          </Button>
          <Button variant="outline" asChild>
            <a href={`/api/admin/surveys/${params.id}/recipients?export=csv`}>Export CSV</a>
          </Button>
        </div>
      </div>

      <SurveyRecipientTable recipients={data.recipients} />
    </main>
  );
}
