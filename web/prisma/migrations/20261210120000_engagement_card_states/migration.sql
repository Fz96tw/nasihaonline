-- Your Nasiha tiles (PRD §4.19)
CREATE TYPE "EngagementCardOutcome" AS ENUM ('dismissed', 'opted_out', 'acted');

ALTER TABLE "users" ADD COLUMN "lastWhatsNewVisitAt" TIMESTAMP(3);
ALTER TABLE "site_settings" ADD COLUMN "helpButtonsLaunchedAt" TIMESTAMP(3);

CREATE TABLE "engagement_card_states" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "cardKey" TEXT NOT NULL,
    "outcome" "EngagementCardOutcome" NOT NULL,
    "hiddenFromList" BOOLEAN NOT NULL DEFAULT false,
    "showCount" INTEGER NOT NULL DEFAULT 0,
    "lastShownAt" TIMESTAMP(3),
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "engagement_card_states_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "engagement_card_states_userId_cardKey_key" ON "engagement_card_states"("userId", "cardKey");
CREATE INDEX "engagement_card_states_userId_idx" ON "engagement_card_states"("userId");

ALTER TABLE "engagement_card_states" ADD CONSTRAINT "engagement_card_states_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
