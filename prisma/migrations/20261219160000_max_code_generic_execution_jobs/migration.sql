CREATE TYPE "max_backend"."CodeExecutionRuntime" AS ENUM ('NODE');
CREATE TYPE "max_backend"."CodeExecutionOperation" AS ENUM ('INSTALL', 'BUILD', 'TEST', 'LINT', 'TYPECHECK');
CREATE TYPE "max_backend"."CodeExecutionStatus" AS ENUM (
  'QUEUED', 'CLAIMED', 'RUNNING', 'CANCEL_REQUESTED',
  'SUCCEEDED', 'FAILED', 'CANCELLED', 'TIMED_OUT'
);
CREATE TYPE "max_backend"."CodeExecutionEventType" AS ENUM ('STAGE', 'LOG', 'DIAGNOSTIC');

CREATE TABLE "max_backend"."code_execution_jobs" (
  "id" UUID NOT NULL,
  "workspace_id" UUID NOT NULL,
  "user_id" UUID NOT NULL,
  "auth_subject" TEXT NOT NULL,
  "runtime" "max_backend"."CodeExecutionRuntime" NOT NULL,
  "operation" "max_backend"."CodeExecutionOperation" NOT NULL,
  "status" "max_backend"."CodeExecutionStatus" NOT NULL DEFAULT 'QUEUED',
  "package_manager" VARCHAR(20) NOT NULL,
  "source_snapshot" JSONB NOT NULL,
  "idempotency_key" VARCHAR(160) NOT NULL,
  "usage_idempotency_key" VARCHAR(160) NOT NULL,
  "worker_id" VARCHAR(120),
  "lease_token" VARCHAR(128),
  "lease_expires_at" TIMESTAMP(3),
  "attempt" INTEGER NOT NULL DEFAULT 0,
  "progress" INTEGER NOT NULL DEFAULT 0,
  "stage" VARCHAR(120) NOT NULL DEFAULT 'Queued',
  "exit_code" INTEGER,
  "result" JSONB,
  "error_code" VARCHAR(80),
  "error_message" VARCHAR(500),
  "started_at" TIMESTAMP(3),
  "completed_at" TIMESTAMP(3),
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "code_execution_jobs_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "max_backend"."code_execution_events" (
  "id" UUID NOT NULL,
  "job_id" UUID NOT NULL,
  "type" "max_backend"."CodeExecutionEventType" NOT NULL,
  "stage" VARCHAR(120),
  "progress" INTEGER,
  "message" VARCHAR(2000) NOT NULL,
  "metadata" JSONB,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "code_execution_events_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "code_execution_jobs_idempotency_key_key"
  ON "max_backend"."code_execution_jobs"("idempotency_key");
CREATE INDEX "code_execution_jobs_status_created_at_idx"
  ON "max_backend"."code_execution_jobs"("status", "created_at");
CREATE INDEX "code_execution_jobs_user_id_created_at_idx"
  ON "max_backend"."code_execution_jobs"("user_id", "created_at");
CREATE INDEX "code_execution_jobs_workspace_id_created_at_idx"
  ON "max_backend"."code_execution_jobs"("workspace_id", "created_at");
CREATE INDEX "code_execution_jobs_worker_id_status_idx"
  ON "max_backend"."code_execution_jobs"("worker_id", "status");
CREATE INDEX "code_execution_events_job_id_created_at_idx"
  ON "max_backend"."code_execution_events"("job_id", "created_at");

ALTER TABLE "max_backend"."code_execution_jobs"
  ADD CONSTRAINT "code_execution_jobs_workspace_id_fkey"
  FOREIGN KEY ("workspace_id") REFERENCES "max_backend"."project_workspaces"("id")
  ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "max_backend"."code_execution_jobs"
  ADD CONSTRAINT "code_execution_jobs_user_id_fkey"
  FOREIGN KEY ("user_id") REFERENCES "max_backend"."ecosystem_users"("id")
  ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "max_backend"."code_execution_events"
  ADD CONSTRAINT "code_execution_events_job_id_fkey"
  FOREIGN KEY ("job_id") REFERENCES "max_backend"."code_execution_jobs"("id")
  ON DELETE CASCADE ON UPDATE CASCADE;
