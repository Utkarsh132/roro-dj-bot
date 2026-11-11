-- CreateEnum
CREATE TYPE "GemaStatus" AS ENUM ('NONE', 'MEMBER', 'PENDING', 'UNDISCLOSED');

-- AlterTable
ALTER TABLE "Profile" ADD COLUMN     "gemaConfirmedAt" TIMESTAMP(3),
ADD COLUMN     "gemaIpiNumber" TEXT,
ADD COLUMN     "gemaStatus" "GemaStatus" NOT NULL DEFAULT 'UNDISCLOSED';

-- AlterTable
ALTER TABLE "Track" ADD COLUMN     "gemaRegistered" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "gemaWorkNumber" TEXT;
