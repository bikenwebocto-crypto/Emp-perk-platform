CREATE TABLE "company_cancellation_requests" (
    "id" UUID NOT NULL,
    "companyId" UUID NOT NULL,
    "requestedById" UUID,
    "reason" TEXT NOT NULL,
    "status" "DeactivationRequestStatus" NOT NULL DEFAULT 'PENDING',
    "reviewedById" UUID,
    "reviewNote" TEXT,
    "reviewedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "company_cancellation_requests_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "company_cancellation_requests_companyId_status_idx" ON "company_cancellation_requests"("companyId", "status");
CREATE INDEX "company_cancellation_requests_status_createdAt_idx" ON "company_cancellation_requests"("status", "createdAt");
-- At most one pending request per company (guards double-submit races).
CREATE UNIQUE INDEX "company_cancellation_requests_one_pending" ON "company_cancellation_requests"("companyId") WHERE "status" = 'PENDING';
ALTER TABLE "company_cancellation_requests" ADD CONSTRAINT "company_cancellation_requests_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE CASCADE;
