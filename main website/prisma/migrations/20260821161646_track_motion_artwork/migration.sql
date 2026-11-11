-- AlterEnum
ALTER TYPE "AssetPurpose" ADD VALUE 'TRACK_MOTION';

-- AlterTable
ALTER TABLE "Track" ADD COLUMN     "motionAssetId" TEXT;

-- AddForeignKey
ALTER TABLE "Track" ADD CONSTRAINT "Track_motionAssetId_fkey" FOREIGN KEY ("motionAssetId") REFERENCES "Asset"("id") ON DELETE SET NULL ON UPDATE CASCADE;
