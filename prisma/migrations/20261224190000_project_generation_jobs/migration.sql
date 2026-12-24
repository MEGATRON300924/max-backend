CREATE TYPE "max_backend"."ProjectGenerationStatus" AS ENUM ('QUEUED', 'RUNNING', 'SUCCEEDED', 'FAILED');

CREATE TABLE "max_backend"."project_generation_jobs" (
  "id" UUID NOT NULL,
  "workspace_id" UUID NOT NULL,
  "user_id" UUID NOT NULL,
  "auth_subject" TEXT NOT NULL,
  "status" "max_backend"."ProjectGenerationStatus" NOT NULL DEFAULT 'QUEUED',
  "prompt" TEXT NOT NULL,
  "coding_mode" BOOLEAN NOT NULL DEFAULT false,
  "source_snapshot" JSONB NOT NULL,
  "progress" INTEGER NOT NULL DEFAULT 0,
  "stage" VARCHAR(120) NOT NULL DEFAULT 'Queued',
  "summary" VARCHAR(1200),
  "error_code" VARCHAR(80),
  "error_message" VARCHAR(500),
  "usage_idempotency_key" VARCHAR(160) NOT NULL,
  "worker_id" VARCHAR(120),
  "lease_token" VARCHAR(128),
  "lease_expires_at" TIMESTAMP(3),
  "started_at" TIMESTAMP(3),
  "completed_at" TIMESTAMP(3),
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "project_generation_jobs_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "project_generation_jobs_workspace_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "max_backend"."project_workspaces"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "project_generation_jobs_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "max_backend"."ecosystem_users"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE INDEX "project_generation_jobs_status_created_at_idx" ON "max_backend"."project_generation_jobs"("status", "created_at");
CREATE INDEX "project_generation_jobs_user_id_created_at_idx" ON "max_backend"."project_generation_jobs"("user_id", "created_at");
CREATE INDEX "project_generation_jobs_workspace_id_created_at_idx" ON "max_backend"."project_generation_jobs"("workspace_id", "created_at");
