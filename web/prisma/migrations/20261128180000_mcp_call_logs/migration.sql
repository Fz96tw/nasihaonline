-- CreateEnum
CREATE TYPE "McpCallOutcome" AS ENUM ('ok', 'denied', 'invalid', 'rate_limited', 'needs_confirmation', 'error');

-- CreateTable
CREATE TABLE "mcp_call_logs" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "clientId" TEXT NOT NULL,
    "tool" TEXT NOT NULL,
    "outcome" "McpCallOutcome" NOT NULL,
    "targetType" TEXT,
    "targetId" TEXT,
    "durationMs" INTEGER NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "mcp_call_logs_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "mcp_call_logs_userId_createdAt_idx" ON "mcp_call_logs"("userId", "createdAt");

-- CreateIndex
CREATE INDEX "mcp_call_logs_createdAt_idx" ON "mcp_call_logs"("createdAt");

-- AddForeignKey
ALTER TABLE "mcp_call_logs" ADD CONSTRAINT "mcp_call_logs_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

