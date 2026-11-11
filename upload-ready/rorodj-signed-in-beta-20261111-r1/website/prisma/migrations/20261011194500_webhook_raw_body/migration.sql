-- Additive only: historical verified events remain intact. Queued execution
-- refuses an old row without exact signed bytes instead of inventing them.
ALTER TABLE "WebhookEvent" ADD COLUMN "rawBody" TEXT;
