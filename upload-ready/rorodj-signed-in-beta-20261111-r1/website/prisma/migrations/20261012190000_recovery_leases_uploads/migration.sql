-- Additive recovery state. Existing identities, passwords, media and history remain intact.
ALTER TABLE "Track" ADD COLUMN "audioVersion" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "WebhookEvent" ADD COLUMN "leaseToken" TEXT, ADD COLUMN "leaseExpiresAt" TIMESTAMP(3), ADD COLUMN "attempts" INTEGER NOT NULL DEFAULT 0;
CREATE INDEX "WebhookEvent_status_leaseExpiresAt_idx" ON "WebhookEvent"("status", "leaseExpiresAt");
ALTER TABLE "JobRecord" ADD COLUMN "leaseToken" TEXT, ADD COLUMN "leaseExpiresAt" TIMESTAMP(3), ADD COLUMN "heartbeatAt" TIMESTAMP(3);
CREATE INDEX "JobRecord_status_leaseExpiresAt_idx" ON "JobRecord"("status", "leaseExpiresAt");
