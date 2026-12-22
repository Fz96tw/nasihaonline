-- The wrap card's single message becomes a greeting, a body and a sign-off.
ALTER TABLE "wraps" ADD COLUMN "cardGreeting" TEXT;
ALTER TABLE "wraps" ADD COLUMN "cardBody" TEXT;
ALTER TABLE "wraps" ADD COLUMN "cardSignoff" TEXT;

-- Keep what admins already wrote: an existing card message becomes the body.
UPDATE "wraps" SET "cardBody" = "cardMessage" WHERE "cardMessage" IS NOT NULL;

ALTER TABLE "wraps" DROP COLUMN "cardMessage";
