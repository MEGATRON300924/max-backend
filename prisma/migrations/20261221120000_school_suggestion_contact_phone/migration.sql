ALTER TABLE "max_backend"."school_suggestions"
  ADD COLUMN "phone" VARCHAR(40),
  ADD COLUMN "address" VARCHAR(300),
  ADD COLUMN "admin_notified_at" TIMESTAMP(3),
  ADD COLUMN "notify_error" VARCHAR(500);
