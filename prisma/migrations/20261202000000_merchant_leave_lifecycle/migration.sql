-- Merchant leave lifecycle: 30-day read-only window after an approved deactivation request.
ALTER TABLE "merchants" ADD COLUMN IF NOT EXISTS "leftAt" TIMESTAMP(3);
ALTER TABLE "merchants" ADD COLUMN IF NOT EXISTS "readOnlyEndsAt" TIMESTAMP(3);
ALTER TABLE "merchants" ADD COLUMN IF NOT EXISTS "dataDeletedAt" TIMESTAMP(3);
CREATE INDEX IF NOT EXISTS "merchants_status_readOnlyEndsAt_idx" ON "merchants"("status", "readOnlyEndsAt");
