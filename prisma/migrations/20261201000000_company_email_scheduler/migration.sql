ALTER TABLE "company_admins"
  ADD COLUMN "inviteJti" VARCHAR(128),
  ADD COLUMN "inviteIssuedAt" TIMESTAMP(3),
  ADD COLUMN "inviteExpiresAt" TIMESTAMP(3);

ALTER TABLE "companies"
  ADD COLUMN "accessEndsAt" TIMESTAMP(3),
  ADD COLUMN "accessEndedAt" TIMESTAMP(3),
  ADD COLUMN "dataDeletedAt" TIMESTAMP(3);


CREATE TABLE "company_deletion_notices" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "companyId" UUID NOT NULL,
  "companyName" VARCHAR(255) NOT NULL,
  "recipients" JSONB,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "company_deletion_notices_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "company_deletion_notices_companyId_key" ON "company_deletion_notices"("companyId");
