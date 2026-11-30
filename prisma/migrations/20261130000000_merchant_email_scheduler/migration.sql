CREATE TABLE "scheduled_email_dispatches" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "emailId" VARCHAR(32) NOT NULL,
  "subjectId" UUID NOT NULL,
  "occurrence" VARCHAR(128) NOT NULL,
  "status" VARCHAR(20) NOT NULL DEFAULT 'PROCESSING',
  "attempts" INTEGER NOT NULL DEFAULT 1,
  "lastError" TEXT,
  "deliveredAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "scheduled_email_dispatches_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "scheduled_email_dispatches_emailId_subjectId_occurrence_key"
  ON "scheduled_email_dispatches"("emailId", "subjectId", "occurrence");
CREATE INDEX "scheduled_email_dispatches_status_updatedAt_idx"
  ON "scheduled_email_dispatches"("status", "updatedAt");

CREATE TABLE "scheduled_email_runs" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "scheduler" VARCHAR(100) NOT NULL,
  "status" VARCHAR(20) NOT NULL DEFAULT 'RUNNING',
  "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "finishedAt" TIMESTAMP(3),
  "attempted" INTEGER NOT NULL DEFAULT 0,
  "delivered" INTEGER NOT NULL DEFAULT 0,
  "failed" INTEGER NOT NULL DEFAULT 0,
  "details" JSONB,
  CONSTRAINT "scheduled_email_runs_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "scheduled_email_runs_scheduler_startedAt_idx"
  ON "scheduled_email_runs"("scheduler", "startedAt");
