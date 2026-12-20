ALTER TABLE "max_backend"."code_execution_jobs"
  ADD COLUMN "artifact_cloud_file_id" UUID,
  ADD COLUMN "artifact_name" VARCHAR(240),
  ADD COLUMN "artifact_mime_type" VARCHAR(120),
  ADD COLUMN "artifact_size_bytes" BIGINT,
  ADD COLUMN "artifact_sha256" VARCHAR(64);
