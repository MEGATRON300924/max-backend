ALTER TABLE "max_backend"."project_generation_jobs"
  ADD COLUMN "quality_score" INTEGER,
  ADD COLUMN "quality_report" JSONB;
