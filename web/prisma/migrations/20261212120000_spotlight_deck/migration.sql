-- Spotlight deck replaces the Your Nasiha tile and list (PRD §4.19)
ALTER TABLE "users" ADD COLUMN "spotlightShownAt" TIMESTAMP(3);
ALTER TABLE "users" ADD COLUMN "spotlightIgnoredStreak" INTEGER NOT NULL DEFAULT 0;
-- Only the Your Nasiha tile's "new since your last visit" cards used this.
ALTER TABLE "users" DROP COLUMN "lastWhatsNewVisitAt";
-- Only the Your Nasiha list used this.
ALTER TABLE "engagement_card_states" DROP COLUMN "hiddenFromList";
