-- AlterTable
ALTER TABLE "ConversationMember" ADD COLUMN     "isRequest" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "Profile" ADD COLUMN     "isPrivate" BOOLEAN NOT NULL DEFAULT false;
