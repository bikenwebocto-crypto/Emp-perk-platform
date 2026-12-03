ALTER TABLE "merchants"
  ADD COLUMN "inviteJti" VARCHAR(128),
  ADD COLUMN "inviteIssuedAt" TIMESTAMP(3),
  ADD COLUMN "inviteExpiresAt" TIMESTAMP(3);
