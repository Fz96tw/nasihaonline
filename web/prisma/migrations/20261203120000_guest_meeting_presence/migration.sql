-- CreateTable
CREATE TABLE "guest_meeting_presences" (
    "id" TEXT NOT NULL,
    "eventId" TEXT NOT NULL,
    "registrationId" TEXT NOT NULL,
    "occurrenceDate" TIMESTAMP(3) NOT NULL,
    "participantSid" TEXT NOT NULL,
    "joinedAt" TIMESTAMP(3) NOT NULL,
    "leftAt" TIMESTAMP(3),

    CONSTRAINT "guest_meeting_presences_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "guest_meeting_presences_participantSid_key" ON "guest_meeting_presences"("participantSid");

-- CreateIndex
CREATE INDEX "guest_meeting_presences_eventId_occurrenceDate_idx" ON "guest_meeting_presences"("eventId", "occurrenceDate");

-- AddForeignKey
ALTER TABLE "guest_meeting_presences" ADD CONSTRAINT "guest_meeting_presences_eventId_fkey" FOREIGN KEY ("eventId") REFERENCES "events"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "guest_meeting_presences" ADD CONSTRAINT "guest_meeting_presences_registrationId_fkey" FOREIGN KEY ("registrationId") REFERENCES "event_registrations"("id") ON DELETE CASCADE ON UPDATE CASCADE;
