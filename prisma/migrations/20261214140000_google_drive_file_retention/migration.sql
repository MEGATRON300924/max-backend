ALTER TABLE "max_backend"."cloud_files"
  ADD COLUMN IF NOT EXISTS "extracted_text" TEXT,
  ADD COLUMN IF NOT EXISTS "expires_at" TIMESTAMP(3);

CREATE INDEX IF NOT EXISTS "cloud_files_expires_at_idx"
  ON "max_backend"."cloud_files"("expires_at");
