CREATE TYPE "max_backend"."SchoolMembershipApplicationStatus" AS ENUM ('PENDING', 'APPROVED', 'REJECTED', 'WITHDRAWN');
CREATE TYPE "max_backend"."SchoolSuggestionStatus" AS ENUM ('PENDING', 'CONTACT_REQUESTED', 'CONTACTED', 'REGISTERED', 'DECLINED');

CREATE TABLE "max_backend"."school_membership_applications" (
  "id" UUID NOT NULL,
  "school_id" UUID NOT NULL,
  "auth_subject" TEXT NOT NULL,
  "requested_role" "max_backend"."SchoolMemberRole" NOT NULL DEFAULT 'STUDENT',
  "status" "max_backend"."SchoolMembershipApplicationStatus" NOT NULL DEFAULT 'PENDING',
  "applicant_name" VARCHAR(200) NOT NULL,
  "answers" JSONB NOT NULL,
  "review_notes" VARCHAR(2000),
  "reviewed_by_subject" TEXT,
  "reviewed_at" TIMESTAMP(3),
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "school_membership_applications_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "school_membership_applications_school_id_fkey" FOREIGN KEY ("school_id") REFERENCES "max_backend"."schools"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "school_membership_applications_auth_subject_fkey" FOREIGN KEY ("auth_subject") REFERENCES "max_backend"."ecosystem_users"("auth_subject") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE INDEX "school_membership_applications_school_id_status_created_at_idx"
  ON "max_backend"."school_membership_applications"("school_id", "status", "created_at");
CREATE INDEX "school_membership_applications_auth_subject_status_created_at_idx"
  ON "max_backend"."school_membership_applications"("auth_subject", "status", "created_at");
CREATE UNIQUE INDEX "school_membership_applications_one_pending_per_user_idx"
  ON "max_backend"."school_membership_applications"("school_id", "auth_subject")
  WHERE "status" = 'PENDING';

CREATE TABLE "max_backend"."school_suggestions" (
  "id" UUID NOT NULL,
  "suggested_by_subject" TEXT NOT NULL,
  "school_name" VARCHAR(200) NOT NULL,
  "location" VARCHAR(300) NOT NULL,
  "website" VARCHAR(500),
  "official_email" VARCHAR(255),
  "contact_name" VARCHAR(200),
  "explanation" VARCHAR(2000),
  "request_outreach" BOOLEAN NOT NULL DEFAULT false,
  "status" "max_backend"."SchoolSuggestionStatus" NOT NULL DEFAULT 'PENDING',
  "review_notes" VARCHAR(2000),
  "reviewed_by_subject" TEXT,
  "reviewed_at" TIMESTAMP(3),
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "school_suggestions_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "school_suggestions_suggested_by_subject_fkey" FOREIGN KEY ("suggested_by_subject") REFERENCES "max_backend"."ecosystem_users"("auth_subject") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE INDEX "school_suggestions_status_created_at_idx"
  ON "max_backend"."school_suggestions"("status", "created_at");
CREATE INDEX "school_suggestions_suggested_by_subject_created_at_idx"
  ON "max_backend"."school_suggestions"("suggested_by_subject", "created_at");
