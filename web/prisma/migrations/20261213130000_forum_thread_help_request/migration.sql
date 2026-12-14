-- AlterTable
ALTER TABLE "forum_threads" ADD COLUMN "isHelpRequest" BOOLEAN NOT NULL DEFAULT false;

-- Every existing Need help thread is a help request.
UPDATE "forum_threads" SET "isHelpRequest" = true
WHERE "forumId" IN (SELECT "id" FROM "forums" WHERE "slug" = 'need-help');
