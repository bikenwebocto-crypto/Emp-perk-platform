CREATE TABLE "merchant_deactivation_requests" (
    "id" UUID NOT NULL,
    "merchantId" UUID NOT NULL,
    "reason" TEXT,
    "status" "DeactivationRequestStatus" NOT NULL DEFAULT 'PENDING',
    "reviewedById" UUID,
    "reviewNote" TEXT,
    "reviewedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "merchant_deactivation_requests_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "merchant_deactivation_requests_merchantId_status_idx" ON "merchant_deactivation_requests"("merchantId", "status");
CREATE INDEX "merchant_deactivation_requests_status_createdAt_idx" ON "merchant_deactivation_requests"("status", "createdAt");
ALTER TABLE "merchant_deactivation_requests" ADD CONSTRAINT "merchant_deactivation_requests_merchantId_fkey" FOREIGN KEY ("merchantId") REFERENCES "merchants"("id") ON DELETE CASCADE ON UPDATE CASCADE;
