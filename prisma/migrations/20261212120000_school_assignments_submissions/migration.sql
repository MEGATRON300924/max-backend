CREATE TYPE "max_backend"."SchoolAssignmentStatus" AS ENUM ('DRAFT','PUBLISHED','ARCHIVED');
CREATE TYPE "max_backend"."SchoolSubmissionStatus" AS ENUM ('DRAFT','SUBMITTED','RETURNED','GRADED');

CREATE TABLE "max_backend"."school_assignments" (
  "id" UUID NOT NULL,
  "school_id" UUID NOT NULL,
  "classroom_id" UUID NOT NULL,
  "subject_id" UUID NOT NULL,
  "author_membership_id" UUID NOT NULL,
  "title" VARCHAR(200) NOT NULL,
  "instructions" TEXT NOT NULL,
  "due_at" TIMESTAMP(3),
  "max_score" DECIMAL(8,2),
  "status" "max_backend"."SchoolAssignmentStatus" NOT NULL DEFAULT 'DRAFT',
  "published_at" TIMESTAMP(3),
  "archived_at" TIMESTAMP(3),
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "school_assignments_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "school_assignments_max_score_check" CHECK ("max_score" IS NULL OR "max_score" > 0)
);
CREATE INDEX "school_assignments_school_class_status_due_idx" ON "max_backend"."school_assignments"("school_id","classroom_id","status","due_at");
CREATE INDEX "school_assignments_author_updated_idx" ON "max_backend"."school_assignments"("author_membership_id","updated_at");
ALTER TABLE "max_backend"."school_assignments" ADD CONSTRAINT "school_assignments_school_fkey" FOREIGN KEY ("school_id") REFERENCES "max_backend"."schools"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "max_backend"."school_assignments" ADD CONSTRAINT "school_assignments_classroom_fkey" FOREIGN KEY ("classroom_id") REFERENCES "max_backend"."classrooms"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "max_backend"."school_assignments" ADD CONSTRAINT "school_assignments_subject_fkey" FOREIGN KEY ("subject_id") REFERENCES "max_backend"."subjects"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "max_backend"."school_assignments" ADD CONSTRAINT "school_assignments_author_fkey" FOREIGN KEY ("author_membership_id") REFERENCES "max_backend"."school_memberships"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE TABLE "max_backend"."school_submissions" (
  "id" UUID NOT NULL,
  "assignment_id" UUID NOT NULL,
  "student_membership_id" UUID NOT NULL,
  "answer_text" TEXT NOT NULL,
  "status" "max_backend"."SchoolSubmissionStatus" NOT NULL DEFAULT 'DRAFT',
  "submitted_at" TIMESTAMP(3),
  "score" DECIMAL(8,2),
  "feedback" VARCHAR(5000),
  "graded_at" TIMESTAMP(3),
  "graded_by_membership_id" UUID,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "school_submissions_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "school_submissions_score_nonnegative_check" CHECK ("score" IS NULL OR "score" >= 0)
);
CREATE UNIQUE INDEX "school_submissions_assignment_student_key" ON "max_backend"."school_submissions"("assignment_id","student_membership_id");
CREATE INDEX "school_submissions_student_status_updated_idx" ON "max_backend"."school_submissions"("student_membership_id","status","updated_at");
CREATE INDEX "school_submissions_assignment_status_submitted_idx" ON "max_backend"."school_submissions"("assignment_id","status","submitted_at");
ALTER TABLE "max_backend"."school_submissions" ADD CONSTRAINT "school_submissions_assignment_fkey" FOREIGN KEY ("assignment_id") REFERENCES "max_backend"."school_assignments"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "max_backend"."school_submissions" ADD CONSTRAINT "school_submissions_student_fkey" FOREIGN KEY ("student_membership_id") REFERENCES "max_backend"."school_memberships"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "max_backend"."school_submissions" ADD CONSTRAINT "school_submissions_graded_by_fkey" FOREIGN KEY ("graded_by_membership_id") REFERENCES "max_backend"."school_memberships"("id") ON DELETE SET NULL ON UPDATE CASCADE;
