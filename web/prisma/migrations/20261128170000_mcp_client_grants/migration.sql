-- AlterTable
ALTER TABLE "site_settings" ADD COLUMN     "mcpEnabled" BOOLEAN NOT NULL DEFAULT false;

-- CreateTable
CREATE TABLE "mcp_client_grants" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "clientId" TEXT NOT NULL,
    "clientName" TEXT,
    "firstUsedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastUsedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "revokedAt" TIMESTAMP(3),

    CONSTRAINT "mcp_client_grants_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "mcp_client_grants_userId_idx" ON "mcp_client_grants"("userId");

-- CreateIndex
CREATE UNIQUE INDEX "mcp_client_grants_userId_clientId_key" ON "mcp_client_grants"("userId", "clientId");

-- AddForeignKey
ALTER TABLE "mcp_client_grants" ADD CONSTRAINT "mcp_client_grants_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

