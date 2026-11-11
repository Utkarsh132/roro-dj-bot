-- CreateEnum
CREATE TYPE "PayoutKind" AS ENUM ('SALES', 'ROYALTY');

-- CreateEnum
CREATE TYPE "Pro" AS ENUM ('GEMA', 'ASCAP', 'BMI', 'PRS', 'SACEM', 'SUISA', 'STIM', 'BUMA', 'SIAE', 'OTHER', 'NONE');

-- CreateEnum
CREATE TYPE "PublishingWorkStatus" AS ENUM ('PENDING', 'REGISTERED', 'SUSPENDED');

-- CreateEnum
CREATE TYPE "RoyaltyDistributionStatus" AS ENUM ('RECORDED', 'INSTRUCTED', 'UNMATCHED');

-- CreateEnum
CREATE TYPE "RoyaltyAllocationState" AS ENUM ('PAYABLE', 'UNCLAIMED_ESCROW', 'INSTRUCTED', 'SETTLED', 'SOCIETY_ADMINISTERED');

-- AlterEnum
ALTER TYPE "RightsRecordKind" ADD VALUE 'ROYALTY_DISTRIBUTION';

-- AlterTable
ALTER TABLE "Payout" ADD COLUMN     "kind" "PayoutKind" NOT NULL DEFAULT 'SALES';

-- AlterTable
ALTER TABLE "RightsHolder" ADD COLUMN     "ipiNameNumber" TEXT,
ADD COLUMN     "pro" "Pro";

-- AlterTable
ALTER TABLE "RightsRecord" ADD COLUMN     "distributionId" TEXT;

-- CreateTable
CREATE TABLE "PublishingWork" (
    "id" TEXT NOT NULL,
    "trackId" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "iswc" TEXT,
    "status" "PublishingWorkStatus" NOT NULL DEFAULT 'PENDING',
    "optedInAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "registeredAt" TIMESTAMP(3),
    "externalWorkId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PublishingWork_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PublishingRecording" (
    "id" TEXT NOT NULL,
    "workId" TEXT NOT NULL,
    "isrc" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "artistName" TEXT,
    "licenceId" TEXT,
    "releasedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PublishingRecording_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RoyaltyDistribution" (
    "id" TEXT NOT NULL,
    "workId" TEXT,
    "externalId" TEXT NOT NULL,
    "period" TEXT NOT NULL,
    "grossMinor" INTEGER NOT NULL,
    "platformFeeMinor" INTEGER NOT NULL,
    "netMinor" INTEGER NOT NULL,
    "unclaimedMinor" INTEGER NOT NULL DEFAULT 0,
    "currency" TEXT NOT NULL DEFAULT 'EUR',
    "platformFeeBps" INTEGER NOT NULL,
    "status" "RoyaltyDistributionStatus" NOT NULL DEFAULT 'RECORDED',
    "unmatchedReason" TEXT,
    "receivedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "instructedAt" TIMESTAMP(3),

    CONSTRAINT "RoyaltyDistribution_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RoyaltyAllocation" (
    "id" TEXT NOT NULL,
    "distributionId" TEXT NOT NULL,
    "rightsHolderId" TEXT,
    "userId" TEXT,
    "externalName" TEXT,
    "shareBps" INTEGER NOT NULL,
    "amountMinor" INTEGER NOT NULL,
    "currency" TEXT NOT NULL DEFAULT 'EUR',
    "state" "RoyaltyAllocationState" NOT NULL,
    "payoutId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "RoyaltyAllocation_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "PublishingWork_trackId_key" ON "PublishingWork"("trackId");

-- CreateIndex
CREATE UNIQUE INDEX "PublishingWork_iswc_key" ON "PublishingWork"("iswc");

-- CreateIndex
CREATE UNIQUE INDEX "PublishingWork_externalWorkId_key" ON "PublishingWork"("externalWorkId");

-- CreateIndex
CREATE INDEX "PublishingWork_status_idx" ON "PublishingWork"("status");

-- CreateIndex
CREATE UNIQUE INDEX "PublishingRecording_isrc_key" ON "PublishingRecording"("isrc");

-- CreateIndex
CREATE INDEX "PublishingRecording_workId_idx" ON "PublishingRecording"("workId");

-- CreateIndex
CREATE UNIQUE INDEX "RoyaltyDistribution_externalId_key" ON "RoyaltyDistribution"("externalId");

-- CreateIndex
CREATE INDEX "RoyaltyDistribution_workId_period_idx" ON "RoyaltyDistribution"("workId", "period");

-- CreateIndex
CREATE INDEX "RoyaltyDistribution_status_idx" ON "RoyaltyDistribution"("status");

-- CreateIndex
CREATE INDEX "RoyaltyAllocation_userId_state_idx" ON "RoyaltyAllocation"("userId", "state");

-- CreateIndex
CREATE INDEX "RoyaltyAllocation_distributionId_idx" ON "RoyaltyAllocation"("distributionId");

-- CreateIndex
CREATE INDEX "RoyaltyAllocation_state_idx" ON "RoyaltyAllocation"("state");

-- CreateIndex
CREATE INDEX "Payout_userId_kind_periodStart_idx" ON "Payout"("userId", "kind", "periodStart");

-- CreateIndex
CREATE UNIQUE INDEX "RightsRecord_distributionId_key" ON "RightsRecord"("distributionId");

-- AddForeignKey
ALTER TABLE "RightsRecord" ADD CONSTRAINT "RightsRecord_distributionId_fkey" FOREIGN KEY ("distributionId") REFERENCES "RoyaltyDistribution"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PublishingWork" ADD CONSTRAINT "PublishingWork_trackId_fkey" FOREIGN KEY ("trackId") REFERENCES "Track"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PublishingRecording" ADD CONSTRAINT "PublishingRecording_workId_fkey" FOREIGN KEY ("workId") REFERENCES "PublishingWork"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PublishingRecording" ADD CONSTRAINT "PublishingRecording_licenceId_fkey" FOREIGN KEY ("licenceId") REFERENCES "Licence"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RoyaltyDistribution" ADD CONSTRAINT "RoyaltyDistribution_workId_fkey" FOREIGN KEY ("workId") REFERENCES "PublishingWork"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RoyaltyAllocation" ADD CONSTRAINT "RoyaltyAllocation_distributionId_fkey" FOREIGN KEY ("distributionId") REFERENCES "RoyaltyDistribution"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RoyaltyAllocation" ADD CONSTRAINT "RoyaltyAllocation_rightsHolderId_fkey" FOREIGN KEY ("rightsHolderId") REFERENCES "RightsHolder"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RoyaltyAllocation" ADD CONSTRAINT "RoyaltyAllocation_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RoyaltyAllocation" ADD CONSTRAINT "RoyaltyAllocation_payoutId_fkey" FOREIGN KEY ("payoutId") REFERENCES "Payout"("id") ON DELETE SET NULL ON UPDATE CASCADE;

