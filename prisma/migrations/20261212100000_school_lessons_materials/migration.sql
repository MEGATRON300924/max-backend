CREATE TYPE "max_backend"."SchoolLessonStatus" AS ENUM ('DRAFT','PUBLISHED','ARCHIVED');
CREATE TYPE "max_backend"."SchoolMaterialType" AS ENUM ('TEXT','LINK');

CREATE TABLE "max_backend"."school_teaching_assignments" (
  "id" UUID NOT NULL,
  "school_id" UUID NOT NULL,
  "classroom_id" UUID NOT NULL,
  "subject_id" UUID NOT NULL,
  "teacher_membership_id" UUID NOT NULL,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "school_teaching_assignments_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "school_teaching_assignments_scope_key" ON "max_backend"."school_teaching_assignments"("school_id","classroom_id","subject_id","teacher_membership_id");
CREATE INDEX "school_teaching_assignments_teacher_class_idx" ON "max_backend"."school_teaching_assignments"("teacher_membership_id","classroom_id");
CREATE INDEX "school_teaching_assignments_school_class_idx" ON "max_backend"."school_teaching_assignments"("school_id","classroom_id");
ALTER TABLE "max_backend"."school_teaching_assignments" ADD CONSTRAINT "school_teaching_assignments_school_fkey" FOREIGN KEY ("school_id") REFERENCES "max_backend"."schools"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "max_backend"."school_teaching_assignments" ADD CONSTRAINT "school_teaching_assignments_classroom_fkey" FOREIGN KEY ("classroom_id") REFERENCES "max_backend"."classrooms"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "max_backend"."school_teaching_assignments" ADD CONSTRAINT "school_teaching_assignments_subject_fkey" FOREIGN KEY ("subject_id") REFERENCES "max_backend"."subjects"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "max_backend"."school_teaching_assignments" ADD CONSTRAINT "school_teaching_assignments_teacher_fkey" FOREIGN KEY ("teacher_membership_id") REFERENCES "max_backend"."school_memberships"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "max_backend"."school_lessons" (
  "id" UUID NOT NULL,
  "school_id" UUID NOT NULL,
  "classroom_id" UUID NOT NULL,
  "subject_id" UUID NOT NULL,
  "author_membership_id" UUID NOT NULL,
  "title" VARCHAR(200) NOT NULL,
  "summary" VARCHAR(1000),
  "content" TEXT NOT NULL,
  "status" "max_backend"."SchoolLessonStatus" NOT NULL DEFAULT 'DRAFT',
  "version" INTEGER NOT NULL DEFAULT 1,
  "published_at" TIMESTAMP(3),
  "archived_at" TIMESTAMP(3),
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "school_lessons_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "school_lessons_school_class_status_idx" ON "max_backend"."school_lessons"("school_id","classroom_id","status","published_at");
CREATE INDEX "school_lessons_author_updated_idx" ON "max_backend"."school_lessons"("author_membership_id","updated_at");
ALTER TABLE "max_backend"."school_lessons" ADD CONSTRAINT "school_lessons_school_fkey" FOREIGN KEY ("school_id") REFERENCES "max_backend"."schools"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "max_backend"."school_lessons" ADD CONSTRAINT "school_lessons_classroom_fkey" FOREIGN KEY ("classroom_id") REFERENCES "max_backend"."classrooms"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "max_backend"."school_lessons" ADD CONSTRAINT "school_lessons_subject_fkey" FOREIGN KEY ("subject_id") REFERENCES "max_backend"."subjects"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "max_backend"."school_lessons" ADD CONSTRAINT "school_lessons_author_fkey" FOREIGN KEY ("author_membership_id") REFERENCES "max_backend"."school_memberships"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE TABLE "max_backend"."school_learning_materials" (
  "id" UUID NOT NULL,
  "school_id" UUID NOT NULL,
  "classroom_id" UUID NOT NULL,
  "lesson_id" UUID,
  "author_membership_id" UUID NOT NULL,
  "type" "max_backend"."SchoolMaterialType" NOT NULL,
  "title" VARCHAR(200) NOT NULL,
  "text_content" TEXT,
  "external_url" VARCHAR(2000),
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "school_learning_materials_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "school_learning_materials_payload_check" CHECK (
    ("type" = 'TEXT' AND "text_content" IS NOT NULL AND "external_url" IS NULL) OR
    ("type" = 'LINK' AND "external_url" IS NOT NULL AND "text_content" IS NULL)
  )
);
CREATE INDEX "school_learning_materials_school_class_lesson_idx" ON "max_backend"."school_learning_materials"("school_id","classroom_id","lesson_id");
ALTER TABLE "max_backend"."school_learning_materials" ADD CONSTRAINT "school_learning_materials_school_fkey" FOREIGN KEY ("school_id") REFERENCES "max_backend"."schools"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "max_backend"."school_learning_materials" ADD CONSTRAINT "school_learning_materials_classroom_fkey" FOREIGN KEY ("classroom_id") REFERENCES "max_backend"."classrooms"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "max_backend"."school_learning_materials" ADD CONSTRAINT "school_learning_materials_lesson_fkey" FOREIGN KEY ("lesson_id") REFERENCES "max_backend"."school_lessons"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "max_backend"."school_learning_materials" ADD CONSTRAINT "school_learning_materials_author_fkey" FOREIGN KEY ("author_membership_id") REFERENCES "max_backend"."school_memberships"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
