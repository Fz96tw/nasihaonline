-- CreateTable
CREATE TABLE "forum_thread_skills" (
    "forumThreadId" TEXT NOT NULL,
    "skillId" TEXT NOT NULL,

    CONSTRAINT "forum_thread_skills_pkey" PRIMARY KEY ("forumThreadId","skillId")
);

-- CreateIndex
CREATE INDEX "forum_thread_skills_skillId_idx" ON "forum_thread_skills"("skillId");

-- AddForeignKey
ALTER TABLE "forum_thread_skills" ADD CONSTRAINT "forum_thread_skills_forumThreadId_fkey" FOREIGN KEY ("forumThreadId") REFERENCES "forum_threads"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "forum_thread_skills" ADD CONSTRAINT "forum_thread_skills_skillId_fkey" FOREIGN KEY ("skillId") REFERENCES "skills"("id") ON DELETE CASCADE ON UPDATE CASCADE;
