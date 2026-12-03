-- CreateTable
CREATE TABLE "guest_hello_messages" (
    "id" TEXT NOT NULL,
    "senderId" TEXT NOT NULL,
    "registrationId" TEXT NOT NULL,
    "occurrenceDate" TIMESTAMP(3) NOT NULL,
    "message" TEXT NOT NULL,
    "sentAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "guest_hello_messages_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "guest_hello_messages_registrationId_idx" ON "guest_hello_messages"("registrationId");

-- CreateIndex
CREATE UNIQUE INDEX "guest_hello_messages_senderId_registrationId_key" ON "guest_hello_messages"("senderId", "registrationId");

-- AddForeignKey
ALTER TABLE "guest_hello_messages" ADD CONSTRAINT "guest_hello_messages_senderId_fkey" FOREIGN KEY ("senderId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "guest_hello_messages" ADD CONSTRAINT "guest_hello_messages_registrationId_fkey" FOREIGN KEY ("registrationId") REFERENCES "event_registrations"("id") ON DELETE CASCADE ON UPDATE CASCADE;
