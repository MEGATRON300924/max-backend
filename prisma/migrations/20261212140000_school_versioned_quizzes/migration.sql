-- Versioned school quizzes with protected answer keys and student attempts
CREATE TYPE "max_backend"."SchoolQuizStatus" AS ENUM ('DRAFT', 'PUBLISHED', 'ARCHIVED');
CREATE TYPE "max_backend"."SchoolQuizVersionStatus" AS ENUM ('DRAFT', 'PUBLISHED', 'SUPERSEDED');
CREATE TYPE "max_backend"."SchoolQuizQuestionType" AS ENUM ('MULTIPLE_CHOICE', 'SHORT_ANSWER');
CREATE TYPE "max_backend"."SchoolQuizAttemptStatus" AS ENUM ('IN_PROGRESS', 'SUBMITTED', 'GRADED');

CREATE TABLE "max_backend"."school_quizzes" (
  "id" UUID NOT NULL, "school_id" UUID NOT NULL, "classroom_id" UUID NOT NULL,
  "subject_id" UUID NOT NULL, "author_membership_id" UUID NOT NULL,
  "title" VARCHAR(200) NOT NULL, "status" "max_backend"."SchoolQuizStatus" NOT NULL DEFAULT 'DRAFT',
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP, "updated_at" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "school_quizzes_pkey" PRIMARY KEY ("id")
);
CREATE TABLE "max_backend"."school_quiz_versions" (
  "id" UUID NOT NULL, "quiz_id" UUID NOT NULL, "version_number" INTEGER NOT NULL,
  "status" "max_backend"."SchoolQuizVersionStatus" NOT NULL DEFAULT 'DRAFT',
  "is_current" BOOLEAN NOT NULL DEFAULT false, "instructions" VARCHAR(2000),
  "time_limit_seconds" INTEGER, "published_at" TIMESTAMP(3),
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "school_quiz_versions_pkey" PRIMARY KEY ("id")
);
CREATE TABLE "max_backend"."school_quiz_questions" (
  "id" UUID NOT NULL, "version_id" UUID NOT NULL, "position" INTEGER NOT NULL,
  "type" "max_backend"."SchoolQuizQuestionType" NOT NULL, "prompt" VARCHAR(5000) NOT NULL,
  "options" JSONB, "correct_option_id" VARCHAR(100), "expected_answer" VARCHAR(5000),
  "points" DECIMAL(8,2) NOT NULL,
  CONSTRAINT "school_quiz_questions_pkey" PRIMARY KEY ("id")
);
CREATE TABLE "max_backend"."school_quiz_attempts" (
  "id" UUID NOT NULL, "version_id" UUID NOT NULL, "student_membership_id" UUID NOT NULL,
  "status" "max_backend"."SchoolQuizAttemptStatus" NOT NULL DEFAULT 'IN_PROGRESS',
  "started_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP, "submitted_at" TIMESTAMP(3),
  "graded_at" TIMESTAMP(3), "score" DECIMAL(8,2), "max_score" DECIMAL(8,2) NOT NULL,
  CONSTRAINT "school_quiz_attempts_pkey" PRIMARY KEY ("id")
);
CREATE TABLE "max_backend"."school_quiz_answers" (
  "id" UUID NOT NULL, "attempt_id" UUID NOT NULL, "question_id" UUID NOT NULL,
  "response" VARCHAR(5000), "awarded_score" DECIMAL(8,2), "feedback" VARCHAR(2000),
  "reviewed_by_membership_id" UUID, "reviewed_at" TIMESTAMP(3),
  CONSTRAINT "school_quiz_answers_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "school_quizzes_school_id_classroom_id_status_updated_at_idx" ON "max_backend"."school_quizzes"("school_id","classroom_id","status","updated_at");
CREATE INDEX "school_quizzes_author_membership_id_updated_at_idx" ON "max_backend"."school_quizzes"("author_membership_id","updated_at");
CREATE UNIQUE INDEX "school_quiz_versions_quiz_id_version_number_key" ON "max_backend"."school_quiz_versions"("quiz_id","version_number");
CREATE INDEX "school_quiz_versions_quiz_id_status_is_current_idx" ON "max_backend"."school_quiz_versions"("quiz_id","status","is_current");
CREATE UNIQUE INDEX "school_quiz_questions_version_id_position_key" ON "max_backend"."school_quiz_questions"("version_id","position");
CREATE INDEX "school_quiz_questions_version_id_position_idx" ON "max_backend"."school_quiz_questions"("version_id","position");
CREATE UNIQUE INDEX "school_quiz_attempts_version_id_student_membership_id_key" ON "max_backend"."school_quiz_attempts"("version_id","student_membership_id");
CREATE INDEX "school_quiz_attempts_student_membership_id_status_started_at_idx" ON "max_backend"."school_quiz_attempts"("student_membership_id","status","started_at");
CREATE INDEX "school_quiz_attempts_version_id_status_submitted_at_idx" ON "max_backend"."school_quiz_attempts"("version_id","status","submitted_at");
CREATE UNIQUE INDEX "school_quiz_answers_attempt_id_question_id_key" ON "max_backend"."school_quiz_answers"("attempt_id","question_id");
CREATE INDEX "school_quiz_answers_question_id_reviewed_by_membership_id_idx" ON "max_backend"."school_quiz_answers"("question_id","reviewed_by_membership_id");

ALTER TABLE "max_backend"."school_quizzes" ADD CONSTRAINT "school_quizzes_school_id_fkey" FOREIGN KEY ("school_id") REFERENCES "max_backend"."schools"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "max_backend"."school_quizzes" ADD CONSTRAINT "school_quizzes_classroom_id_fkey" FOREIGN KEY ("classroom_id") REFERENCES "max_backend"."classrooms"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "max_backend"."school_quizzes" ADD CONSTRAINT "school_quizzes_subject_id_fkey" FOREIGN KEY ("subject_id") REFERENCES "max_backend"."subjects"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "max_backend"."school_quizzes" ADD CONSTRAINT "school_quizzes_author_membership_id_fkey" FOREIGN KEY ("author_membership_id") REFERENCES "max_backend"."school_memberships"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "max_backend"."school_quiz_versions" ADD CONSTRAINT "school_quiz_versions_quiz_id_fkey" FOREIGN KEY ("quiz_id") REFERENCES "max_backend"."school_quizzes"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "max_backend"."school_quiz_questions" ADD CONSTRAINT "school_quiz_questions_version_id_fkey" FOREIGN KEY ("version_id") REFERENCES "max_backend"."school_quiz_versions"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "max_backend"."school_quiz_attempts" ADD CONSTRAINT "school_quiz_attempts_version_id_fkey" FOREIGN KEY ("version_id") REFERENCES "max_backend"."school_quiz_versions"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "max_backend"."school_quiz_attempts" ADD CONSTRAINT "school_quiz_attempts_student_membership_id_fkey" FOREIGN KEY ("student_membership_id") REFERENCES "max_backend"."school_memberships"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "max_backend"."school_quiz_answers" ADD CONSTRAINT "school_quiz_answers_attempt_id_fkey" FOREIGN KEY ("attempt_id") REFERENCES "max_backend"."school_quiz_attempts"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "max_backend"."school_quiz_answers" ADD CONSTRAINT "school_quiz_answers_question_id_fkey" FOREIGN KEY ("question_id") REFERENCES "max_backend"."school_quiz_questions"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "max_backend"."school_quiz_answers" ADD CONSTRAINT "school_quiz_answers_reviewed_by_membership_id_fkey" FOREIGN KEY ("reviewed_by_membership_id") REFERENCES "max_backend"."school_memberships"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "max_backend"."school_quiz_versions" ADD CONSTRAINT "school_quiz_versions_version_check" CHECK ("version_number" > 0);
ALTER TABLE "max_backend"."school_quiz_versions" ADD CONSTRAINT "school_quiz_versions_time_limit_check" CHECK ("time_limit_seconds" IS NULL OR "time_limit_seconds" BETWEEN 30 AND 86400);
ALTER TABLE "max_backend"."school_quiz_questions" ADD CONSTRAINT "school_quiz_questions_position_check" CHECK ("position" > 0);
ALTER TABLE "max_backend"."school_quiz_questions" ADD CONSTRAINT "school_quiz_questions_points_check" CHECK ("points" > 0);
ALTER TABLE "max_backend"."school_quiz_attempts" ADD CONSTRAINT "school_quiz_attempts_max_score_check" CHECK ("max_score" > 0);
ALTER TABLE "max_backend"."school_quiz_answers" ADD CONSTRAINT "school_quiz_answers_awarded_score_check" CHECK ("awarded_score" IS NULL OR "awarded_score" >= 0);
