-- AlterTable
ALTER TABLE "UploadReservation" ADD COLUMN     "settledKeys" TEXT[] DEFAULT ARRAY[]::TEXT[];

