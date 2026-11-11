-- CreateTable
CREATE TABLE "EnrolmentAnswer" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "value" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "EnrolmentAnswer_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "EnrolmentAnswer_userId_idx" ON "EnrolmentAnswer"("userId");

-- CreateIndex
CREATE UNIQUE INDEX "EnrolmentAnswer_userId_key_key" ON "EnrolmentAnswer"("userId", "key");

-- AddForeignKey
ALTER TABLE "EnrolmentAnswer" ADD CONSTRAINT "EnrolmentAnswer_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
