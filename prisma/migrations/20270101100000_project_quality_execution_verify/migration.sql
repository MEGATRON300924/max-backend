ALTER TYPE "max_backend"."CodeExecutionOperation" ADD VALUE IF NOT EXISTS 'VERIFY';

ALTER TABLE "max_backend"."code_execution_jobs"
  ADD COLUMN "install_dependencies" BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN "billable" BOOLEAN NOT NULL DEFAULT TRUE;
