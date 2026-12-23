-- Nasiha Wrap: cached community totals for the "Together, we…" slide.
ALTER TABLE "wraps" ADD COLUMN "communityStats" JSONB,
ADD COLUMN "communityComputedAt" TIMESTAMP(3);
