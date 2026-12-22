-- CreateEnum
CREATE TYPE "WrapStatus" AS ENUM ('draft', 'pilot', 'live', 'ended', 'withdrawn');

-- CreateTable
CREATE TABLE "wraps" (
    "id" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "activityStart" TIMESTAMP(3) NOT NULL,
    "activityEnd" TIMESTAMP(3) NOT NULL,
    "showStart" TIMESTAMP(3) NOT NULL,
    "showEnd" TIMESTAMP(3) NOT NULL,
    "closingMessage" TEXT,
    "status" "WrapStatus" NOT NULL DEFAULT 'draft',
    "createdById" TEXT NOT NULL,
    "launchedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "wraps_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "wrap_pilot_members" (
    "wrapId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "addedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "wrap_pilot_members_pkey" PRIMARY KEY ("wrapId","userId")
);

-- CreateTable
CREATE TABLE "wrap_member_stats" (
    "id" TEXT NOT NULL,
    "wrapId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "stats" JSONB NOT NULL,
    "computedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "wrap_member_stats_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "wraps_status_showStart_idx" ON "wraps"("status", "showStart");

-- CreateIndex
CREATE INDEX "wrap_pilot_members_userId_idx" ON "wrap_pilot_members"("userId");

-- CreateIndex
CREATE INDEX "wrap_member_stats_userId_idx" ON "wrap_member_stats"("userId");

-- CreateIndex
CREATE UNIQUE INDEX "wrap_member_stats_wrapId_userId_key" ON "wrap_member_stats"("wrapId", "userId");

-- AddForeignKey
ALTER TABLE "wraps" ADD CONSTRAINT "wraps_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "wrap_pilot_members" ADD CONSTRAINT "wrap_pilot_members_wrapId_fkey" FOREIGN KEY ("wrapId") REFERENCES "wraps"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "wrap_pilot_members" ADD CONSTRAINT "wrap_pilot_members_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "wrap_member_stats" ADD CONSTRAINT "wrap_member_stats_wrapId_fkey" FOREIGN KEY ("wrapId") REFERENCES "wraps"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "wrap_member_stats" ADD CONSTRAINT "wrap_member_stats_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

