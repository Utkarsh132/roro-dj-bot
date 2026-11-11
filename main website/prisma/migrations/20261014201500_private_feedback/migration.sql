-- Additive private feedback; existing accounts, passwords and media are unchanged.
CREATE TYPE "FeedbackCategory" AS ENUM ('BUG','IDEA','NEW_PAGE','USABILITY','OTHER');
CREATE TYPE "FeedbackStatus" AS ENUM ('OPEN','IN_REVIEW','PLANNED','DONE','DECLINED');
CREATE TABLE "Feedback" (
  "id" TEXT NOT NULL,
  "submissionKey" TEXT NOT NULL,
  "submissionHash" TEXT NOT NULL,
  "submitterUserId" TEXT,
  "category" "FeedbackCategory" NOT NULL,
  "status" "FeedbackStatus" NOT NULL DEFAULT 'OPEN',
  "title" TEXT NOT NULL,
  "description" TEXT NOT NULL,
  "pagePath" TEXT,
  "steps" TEXT,
  "expected" TEXT,
  "device" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "Feedback_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "Feedback_submissionKey_key" ON "Feedback"("submissionKey");
CREATE INDEX "Feedback_status_createdAt_id_idx" ON "Feedback"("status","createdAt","id");
CREATE INDEX "Feedback_category_createdAt_id_idx" ON "Feedback"("category","createdAt","id");
