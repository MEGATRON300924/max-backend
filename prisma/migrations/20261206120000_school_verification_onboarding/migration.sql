ALTER TYPE "max_backend"."SchoolStatus" ADD VALUE IF NOT EXISTS 'PENDING_REVIEW';
ALTER TYPE "max_backend"."SchoolStatus" ADD VALUE IF NOT EXISTS 'REJECTED';

ALTER TABLE "max_backend"."schools"
  ADD COLUMN "submitted_by_subject" TEXT,
  ADD COLUMN "application_contact_email" VARCHAR(255),
  ADD COLUMN "application_website" VARCHAR(500),
  ADD COLUMN "application_address" VARCHAR(300),
  ADD COLUMN "institution_type" VARCHAR(80),
  ADD COLUMN "verification_document_url" VARCHAR(1000),
  ADD COLUMN "review_notes" VARCHAR(2000),
  ADD COLUMN "reviewed_at" TIMESTAMP(3),
  ADD COLUMN "reviewed_by_subject" TEXT;
