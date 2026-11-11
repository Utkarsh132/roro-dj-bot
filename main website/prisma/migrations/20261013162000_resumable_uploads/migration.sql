-- CreateTable
CREATE TABLE "UploadReservation" (
    "id" TEXT NOT NULL,
    "ownerId" TEXT NOT NULL,
    "purpose" "AssetPurpose" NOT NULL,
    "visibility" "AssetVisibility" NOT NULL,
    "originalName" TEXT NOT NULL,
    "byteSize" INTEGER NOT NULL,
    "sha256" TEXT NOT NULL,
    "chunkSize" INTEGER NOT NULL DEFAULT 4194304,
    "state" TEXT NOT NULL DEFAULT 'OPEN',
    "storageBucket" TEXT NOT NULL,
    "ownedKeys" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "finalStorageKey" TEXT,
    "assetId" TEXT,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "leaseToken" TEXT,
    "leaseExpiresAt" TIMESTAMP(3),
    "cleanedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "UploadReservation_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "UploadPart" (
    "id" TEXT NOT NULL,
    "uploadId" TEXT NOT NULL,
    "number" INTEGER NOT NULL,
    "offset" INTEGER NOT NULL,
    "byteSize" INTEGER NOT NULL,
    "sha256" TEXT NOT NULL,
    "storageKey" TEXT NOT NULL,
    "state" TEXT NOT NULL DEFAULT 'WRITING',
    "leaseToken" TEXT,
    "leaseExpiresAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "UploadPart_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "UploadReservation_assetId_key" ON "UploadReservation"("assetId");

-- CreateIndex
CREATE INDEX "UploadReservation_ownerId_state_expiresAt_idx" ON "UploadReservation"("ownerId", "state", "expiresAt");

-- CreateIndex
CREATE INDEX "UploadReservation_state_expiresAt_leaseExpiresAt_idx" ON "UploadReservation"("state", "expiresAt", "leaseExpiresAt");

-- CreateIndex
CREATE UNIQUE INDEX "UploadPart_storageKey_key" ON "UploadPart"("storageKey");

-- CreateIndex
CREATE INDEX "UploadPart_uploadId_state_idx" ON "UploadPart"("uploadId", "state");

-- CreateIndex
CREATE UNIQUE INDEX "UploadPart_uploadId_number_key" ON "UploadPart"("uploadId", "number");

-- AddForeignKey
ALTER TABLE "UploadReservation" ADD CONSTRAINT "UploadReservation_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "UploadReservation" ADD CONSTRAINT "UploadReservation_assetId_fkey" FOREIGN KEY ("assetId") REFERENCES "Asset"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "UploadPart" ADD CONSTRAINT "UploadPart_uploadId_fkey" FOREIGN KEY ("uploadId") REFERENCES "UploadReservation"("id") ON DELETE CASCADE ON UPDATE CASCADE;

