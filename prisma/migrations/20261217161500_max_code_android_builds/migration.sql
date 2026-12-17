CREATE TYPE "max_backend"."ProjectBuildStatus" AS ENUM (
  'QUEUED',
  'CLAIMED',
  'RUNNING',
  'SUCCEEDED',
  'FAILED',
  'CANCELLED'
);

CREATE TYPE "max_backend"."ProjectBuildFormat" AS ENUM (
  'APK',
  'AAB'
);

CREATE TABLE "max_backend"."project_build_jobs" (
  "id" UUID NOT NULL,
  "workspace_id" UUID NOT NULL,
  "user_id" UUID NOT NULL,
  "auth_subject" TEXT NOT NULL,
  "status" "max_backend"."ProjectBuildStatus" NOT NULL DEFAULT 'QUEUED',
  "format" "max_backend"."ProjectBuildFormat" NOT NULL,
  "platform" TEXT NOT NULL DEFAULT 'ANDROID',
  "source_snapshot" JSONB NOT NULL,
  "progress" INTEGER NOT NULL DEFAULT 0,
  "stage" VARCHAR(120) NOT NULL DEFAULT 'Queued',
  "logs" JSONB,
  "worker_id" VARCHAR(120),
  "lease_expires_at" TIMESTAMP(3),
  "artifact_cloud_file_id" UUID,
  "artifact_name" VARCHAR(240),
  "artifact_mime_type" VARCHAR(120),
  "artifact_size_bytes" BIGINT,
  "artifact_sha256" VARCHAR(64),
  "error_code" VARCHAR(80),
  "error_message" VARCHAR(500),
  "usage_idempotency_key" VARCHAR(160) NOT NULL,
  "started_at" TIMESTAMP(3),
  "completed_at" TIMESTAMP(3),
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "project_build_jobs_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "project_build_jobs_status_created_at_idx"
  ON "max_backend"."project_build_jobs"("status", "created_at");
CREATE INDEX "project_build_jobs_user_id_created_at_idx"
  ON "max_backend"."project_build_jobs"("user_id", "created_at");
CREATE INDEX "project_build_jobs_workspace_id_created_at_idx"
  ON "max_backend"."project_build_jobs"("workspace_id", "created_at");
CREATE INDEX "project_build_jobs_worker_id_status_idx"
  ON "max_backend"."project_build_jobs"("worker_id", "status");

ALTER TABLE "max_backend"."project_build_jobs"
  ADD CONSTRAINT "project_build_jobs_workspace_id_fkey"
  FOREIGN KEY ("workspace_id") REFERENCES "max_backend"."project_workspaces"("id")
  ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "max_backend"."project_build_jobs"
  ADD CONSTRAINT "project_build_jobs_user_id_fkey"
  FOREIGN KEY ("user_id") REFERENCES "max_backend"."ecosystem_users"("id")
  ON DELETE CASCADE ON UPDATE CASCADE;
