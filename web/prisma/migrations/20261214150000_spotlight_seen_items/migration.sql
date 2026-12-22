-- Spotlight tab: items each member has had on screen, for the "new" dot (PRD §4.19, 1.15)
-- CreateTable
CREATE TABLE "spotlight_seen_items" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "itemId" TEXT NOT NULL,
    "seenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "spotlight_seen_items_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "spotlight_seen_items_userId_seenAt_idx" ON "spotlight_seen_items"("userId", "seenAt");

-- CreateIndex
CREATE UNIQUE INDEX "spotlight_seen_items_userId_kind_itemId_key" ON "spotlight_seen_items"("userId", "kind", "itemId");

-- AddForeignKey
ALTER TABLE "spotlight_seen_items" ADD CONSTRAINT "spotlight_seen_items_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

