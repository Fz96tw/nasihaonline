-- Friend → full-tier upgrade requests (MembershipApplication.upgradeFromUserId).
ALTER TYPE "NotificationType" ADD VALUE 'tier_upgrade_decision';

ALTER TABLE "membership_applications" ADD COLUMN "upgradeFromUserId" TEXT;

CREATE INDEX "membership_applications_upgradeFromUserId_idx" ON "membership_applications"("upgradeFromUserId");

ALTER TABLE "membership_applications" ADD CONSTRAINT "membership_applications_upgradeFromUserId_fkey" FOREIGN KEY ("upgradeFromUserId") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
