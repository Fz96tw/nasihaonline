import "dotenv/config";
import { pruneOldMcpCallLogs } from "@/lib/mcp/call-log-retention";
import { Queue, Worker } from "bullmq";
import { queueConnection } from "@/lib/queues/connection";
import { SEARCH_INDEX_QUEUE_NAME, type SearchIndexSyncJob } from "@/lib/queues/search-index-queue";
import { SURVEY_QUEUE_NAME, type SurveyJob } from "@/lib/queues/survey-queue";
import {
  ensureLibraryIndexConfigured,
  ensureProfilesIndexConfigured,
  ensureForumsIndexConfigured,
  ensureEventsIndexConfigured,
  ensureAnnouncementsIndexConfigured,
  ensureSurveysIndexConfigured,
  ensureReviewItemsIndexConfigured,
} from "@/lib/meilisearch";
import {
  syncKnowledgeItemToIndex,
  syncProfileToIndex,
  syncForumThreadToIndex,
  syncEventToIndex,
  syncAnnouncementToIndex,
  syncSurveyToIndex,
  syncReviewItemToIndex,
} from "@/lib/search-index-sync";
import {
  INBOX_REMINDER_QUEUE_NAME,
  type InboxReminderJob,
  enqueueRepeatingInboxReminderSweep,
} from "@/lib/queues/inbox-reminder-queue";
import {
  WEEKLY_DIGEST_QUEUE_NAME,
  type WeeklyDigestJob,
  enqueueRepeatingWeeklyDigestCheck,
} from "@/lib/queues/weekly-digest-queue";
import {
  WEEKLY_REFLECTION_QUEUE_NAME,
  type WeeklyReflectionJob,
  enqueueRepeatingWeeklyReflectionCheck,
} from "@/lib/queues/weekly-reflection-queue";
import { openSurveyNow, autoCloseSurveyIfDue } from "@/lib/surveys-lifecycle";
import { sendInboxReminders } from "@/lib/inbox-reminders";
import { runWeeklyDigestCheck } from "@/lib/weekly-digest-job";
import { sendPendingDigestTeasers } from "@/lib/weekly-digest-email";
import { runWeeklyReflectionCheck } from "@/lib/weekly-reflection-job";
import {
  CURATED_ARTICLES_QUEUE_NAME,
  type CuratedArticlesJob,
  enqueueRepeatingCuratedArticlesFetch,
  enqueueRepeatingCuratedArticlesRelease,
} from "@/lib/queues/curated-articles-queue";
import {
  pruneRejectedArticleImages,
  pruneStalePendingArticles,
  runCuratedArticleFetch,
  type CuratedFetchRunResult,
} from "@/lib/curated-article-fetch";
import { releaseDueCuratedArticles } from "@/lib/curated-articles-release";

/**
 * Standalone process (`npm run worker`, docker-compose "worker" service) —
 * search-index sync deliberately never runs inline in a request handler
 * (§8's queue layer), so a slow/unavailable Meilisearch never blocks a
 * profile save.
 */
async function main() {
  await ensureProfilesIndexConfigured();
  await ensureLibraryIndexConfigured();
  await ensureForumsIndexConfigured();
  await ensureEventsIndexConfigured();
  await ensureAnnouncementsIndexConfigured();
  await ensureSurveysIndexConfigured();
  await ensureReviewItemsIndexConfigured();

  const worker = new Worker<SearchIndexSyncJob>(
    SEARCH_INDEX_QUEUE_NAME,
    async (job) => {
      if (job.data.type === "profile") {
        await syncProfileToIndex(job.data.userId);
      } else if (job.data.type === "knowledge") {
        await syncKnowledgeItemToIndex(job.data.knowledgeItemId);
      } else if (job.data.type === "forum") {
        await syncForumThreadToIndex(job.data.threadId);
      } else if (job.data.type === "event") {
        await syncEventToIndex(job.data.eventId);
      } else if (job.data.type === "announcement") {
        await syncAnnouncementToIndex(job.data.announcementId);
      } else if (job.data.type === "survey") {
        await syncSurveyToIndex(job.data.surveyId);
      } else if (job.data.type === "reviewItem") {
        await syncReviewItemToIndex(job.data.reviewItemId);
      }
    },
    { connection: queueConnection },
  );

  const SEARCH_INDEX_JOB_ID: Record<SearchIndexSyncJob["type"], (job: SearchIndexSyncJob) => string> = {
    profile: (job) => (job as { type: "profile"; userId: string }).userId,
    knowledge: (job) => (job as { type: "knowledge"; knowledgeItemId: string }).knowledgeItemId,
    forum: (job) => (job as { type: "forum"; threadId: string }).threadId,
    event: (job) => (job as { type: "event"; eventId: string }).eventId,
    announcement: (job) => (job as { type: "announcement"; announcementId: string }).announcementId,
    survey: (job) => (job as { type: "survey"; surveyId: string }).surveyId,
    reviewItem: (job) => (job as { type: "reviewItem"; reviewItemId: string }).reviewItemId,
  };

  worker.on("completed", (job) => {
    const id = SEARCH_INDEX_JOB_ID[job.data.type](job.data);
    console.log(`[search-index-worker] synced ${job.data.type} ${id}`);
  });
  worker.on("failed", (job, error) => {
    console.error(`[search-index-worker] failed job ${job?.id}:`, error);
  });

  console.log("[search-index-worker] listening for jobs on", SEARCH_INDEX_QUEUE_NAME);

  // Survey scheduled-open / auto-close (§ Surveys) — the first delayed
  // BullMQ jobs in this codebase. Runs in the same standalone worker
  // process as search-index sync rather than a second process, since both
  // are just "don't block a request handler on this" background work.
  const surveyWorker = new Worker<SurveyJob>(
    SURVEY_QUEUE_NAME,
    async (job) => {
      if (job.data.type === "open-survey") {
        await openSurveyNow(job.data.surveyId);
      } else if (job.data.type === "auto-close") {
        await autoCloseSurveyIfDue(job.data.surveyId, job.data.generation);
      }
    },
    { connection: queueConnection },
  );

  surveyWorker.on("completed", (job) => {
    console.log(`[survey-worker] completed ${job.data.type} for survey ${job.data.surveyId}`);
  });
  surveyWorker.on("failed", (job, error) => {
    console.error(`[survey-worker] failed job ${job?.id}:`, error);
  });

  console.log("[survey-worker] listening for jobs on", SURVEY_QUEUE_NAME);

  // Google Meet is retired, and with it the 15-minute Meet-recordings sweep.
  // Earlier workers registered that sweep as a repeating job in Redis, which
  // would keep piling up unprocessed jobs — clear the old queue (schedule and
  // any leftover jobs) on boot. Harmless once it's gone.
  const legacyMeetingRecordingQueue = new Queue("meeting-recording-sync", { connection: queueConnection });
  await legacyMeetingRecordingQueue
    .obliterate({ force: true })
    .catch((error) => console.error("[worker] couldn't clear the retired meeting-recording-sync queue:", error));
  await legacyMeetingRecordingQueue.close();

  // Unanswered inbox-message reminders — hourly sweep (lib/inbox-reminders.ts),
  // registered as a repeating job rather than delayed per message:
  // there's no single moment to schedule against at message-send time that
  // survives a reply, so a periodic sweep re-evaluates what's become overdue.
  await enqueueRepeatingInboxReminderSweep();

  const inboxReminderWorker = new Worker<InboxReminderJob>(
    INBOX_REMINDER_QUEUE_NAME,
    async () => sendInboxReminders(),
    { connection: queueConnection },
  );

  inboxReminderWorker.on("completed", (_job, result: { sent: number; skipped: number }) => {
    console.log(`[inbox-reminder-worker] sweep completed — sent ${result.sent}, skipped ${result.skipped}`);
  });
  inboxReminderWorker.on("failed", (job, error) => {
    console.error(`[inbox-reminder-worker] failed job ${job?.id}:`, error);
  });

  console.log("[inbox-reminder-worker] listening for jobs on", INBOX_REMINDER_QUEUE_NAME);

  // Weekly community digest — a 15-minute check that creates the digest
  // announcement once the admin-configured day/hour arrives (see
  // lib/weekly-digest-job.ts). Off unless enabled on /admin/weekly-digest, so
  // the homelab/test instance's own worker stays silent.
  await enqueueRepeatingWeeklyDigestCheck();

  const weeklyDigestWorker = new Worker<WeeklyDigestJob>(
    WEEKLY_DIGEST_QUEUE_NAME,
    async () => {
      const check = await runWeeklyDigestCheck();
      // Teaser emails for any published digest that hasn't had them yet —
      // covers a digest an admin approved after the tick that created it.
      // Run even if the check itself threw nothing but did nothing, and
      // never let an email problem hide the check's own result.
      let teasers: Awaited<ReturnType<typeof sendPendingDigestTeasers>> = [];
      try {
        teasers = await sendPendingDigestTeasers();
      } catch (error) {
        console.error("[weekly-digest-worker] teaser emails failed:", error);
      }
      return { ...check, teasers };
    },
    { connection: queueConnection },
  );

  weeklyDigestWorker.on("completed", (_job, result) => {
    // Only log ticks that did something; "disabled"/"not-due" fire every 15 minutes.
    if (result.status === "created" || result.status === "quiet") {
      console.log(`[weekly-digest-worker] ${result.status}`, result);
    }
    for (const teaser of result.teasers) {
      if (teaser.status === "sent") {
        console.log(`[weekly-digest-worker] teaser emails — eligible ${teaser.eligible}, sent ${teaser.sent}, failed ${teaser.failed}`);
      }
    }
  });
  weeklyDigestWorker.on("failed", (job, error) => {
    console.error(`[weekly-digest-worker] failed job ${job?.id}:`, error);
  });

  console.log("[weekly-digest-worker] listening for jobs on", WEEKLY_DIGEST_QUEUE_NAME);

  const weeklyReflectionWorker = new Worker<WeeklyReflectionJob>(
    WEEKLY_REFLECTION_QUEUE_NAME,
    async () => runWeeklyReflectionCheck(),
    { connection: queueConnection },
  );

  weeklyReflectionWorker.on("completed", (_job, result) => {
    // Only log ticks that did something; "disabled"/"not-due"/"already-posted" fire every 15 minutes.
    if (result.status === "posted" || result.status === "skipped") {
      console.log(`[weekly-reflection-worker] ${result.status}`, result);
    }
  });

  // A failed tick (e.g. a transient DB error) is retried by the next 15-minute
  // tick; it must never take the worker process down.
  weeklyReflectionWorker.on("failed", (_job, error) => {
    console.error("[weekly-reflection-worker] tick failed:", error);
  });

  await enqueueRepeatingWeeklyReflectionCheck();
  console.log("[weekly-reflection-worker] listening for jobs on", WEEKLY_REFLECTION_QUEUE_NAME);

  // Curated "From the Web" articles — a 6-hourly fetch of every enabled
  // source into the admin review queue (lib/curated-article-fetch.ts). Off
  // unless enabled on /admin/curated-articles; an admin's "Fetch now" runs
  // regardless. One source failing never fails the job — each records its
  // own error.
  // The same queue's 30-minute "release" job publishes approved articles
  // waiting in the release queue on the per-community weekly cadence
  // (lib/curated-article-schedule.ts) — independent of the fetch switch.
  // The release tick also applies the pending-retention cleanup, so stale
  // pending articles are cleared even while scheduled fetching is off.
  const curatedArticlesWorker = new Worker<
    CuratedArticlesJob,
    CuratedFetchRunResult | { status: "released"; released: string[]; prunedCount: number; clearedImageCount: number }
  >(
    CURATED_ARTICLES_QUEUE_NAME,
    async (job) => {
      if (job.data.type === "release") {
        const { released } = await releaseDueCuratedArticles();
        return {
          status: "released" as const,
          released,
          prunedCount: await pruneStalePendingArticles(),
          clearedImageCount: await pruneRejectedArticleImages(),
        };
      }
      return job.data.type === "manual"
        ? runCuratedArticleFetch({ force: true, sourceIds: job.data.sourceIds })
        : runCuratedArticleFetch();
    },
    // One run at a time: two overlapping runs would fetch the same feeds twice.
    { connection: queueConnection, concurrency: 1 },
  );

  curatedArticlesWorker.on("completed", (_job, result) => {
    if (result.status === "released") {
      if (result.released.length > 0) console.log(`[curated-articles-worker] published ${result.released.length} scheduled article(s)`);
      if (result.prunedCount > 0) console.log(`[curated-articles-worker] removed ${result.prunedCount} stale pending article(s)`);
      if (result.clearedImageCount > 0) console.log(`[curated-articles-worker] removed images of ${result.clearedImageCount} rejected article(s)`);
      return;
    }
    if (result.status !== "ran") return;
    const failed = result.sources.filter((source) => source.status === "error");
    console.log(
      `[curated-articles-worker] fetched ${result.sources.length} sources — ${result.newCount} new, ${failed.length} failed, ${result.prunedCount} stale pending pruned, ${result.clearedImageCount} rejected images removed`,
    );
    for (const source of failed) console.warn(`[curated-articles-worker]   ${source.name}: ${source.error}`);
  });
  curatedArticlesWorker.on("failed", (_job, error) => {
    console.error("[curated-articles-worker] run failed:", error);
  });

  await enqueueRepeatingCuratedArticlesFetch();
  await enqueueRepeatingCuratedArticlesRelease();
  console.log("[curated-articles-worker] listening for jobs on", CURATED_ARTICLES_QUEUE_NAME);

  // NASIHA MCP server: delete McpCallLog rows past their 90-day retention
  // (docs/mcp-design.md §7.3). A plain daily timer, not a BullMQ repeating
  // job: it's an idempotent DELETE, so running it on every worker instance
  // (or twice after a restart) is harmless.
  const pruneMcpLogs = () =>
    pruneOldMcpCallLogs()
      .then((count) => count > 0 && console.log(`[mcp-retention] deleted ${count} call log row(s) older than 90 days`))
      .catch((error) => console.error("[mcp-retention] prune failed:", error));
  void pruneMcpLogs();
  setInterval(pruneMcpLogs, 24 * 60 * 60 * 1000);
}

main().catch((error) => {
  console.error("[search-index-worker] fatal error", error);
  process.exit(1);
});
