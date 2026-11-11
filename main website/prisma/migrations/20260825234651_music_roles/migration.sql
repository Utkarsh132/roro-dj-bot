-- AlterTable
ALTER TABLE "Post" ADD COLUMN     "seekingRoles" TEXT[] DEFAULT ARRAY[]::TEXT[];

-- AlterTable
ALTER TABLE "Profile" ADD COLUMN     "musicRoles" TEXT[] DEFAULT ARRAY[]::TEXT[];
