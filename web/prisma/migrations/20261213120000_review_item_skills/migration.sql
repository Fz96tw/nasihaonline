-- CreateTable
CREATE TABLE "review_item_skills" (
    "reviewItemId" TEXT NOT NULL,
    "skillId" TEXT NOT NULL,

    CONSTRAINT "review_item_skills_pkey" PRIMARY KEY ("reviewItemId","skillId")
);

-- CreateIndex
CREATE INDEX "review_item_skills_skillId_idx" ON "review_item_skills"("skillId");

-- AddForeignKey
ALTER TABLE "review_item_skills" ADD CONSTRAINT "review_item_skills_reviewItemId_fkey" FOREIGN KEY ("reviewItemId") REFERENCES "review_items"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "review_item_skills" ADD CONSTRAINT "review_item_skills_skillId_fkey" FOREIGN KEY ("skillId") REFERENCES "skills"("id") ON DELETE CASCADE ON UPDATE CASCADE;
