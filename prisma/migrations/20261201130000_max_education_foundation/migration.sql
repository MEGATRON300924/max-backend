-- MAX Education foundation: additive schema migration
CREATE TYPE "max_backend"."SchoolStatus" AS ENUM ('ACTIVE','SUSPENDED','ARCHIVED');
CREATE TYPE "max_backend"."SchoolDeploymentMode" AS ENUM ('CONNECTED','STANDALONE');
CREATE TYPE "max_backend"."SchoolMemberRole" AS ENUM ('OWNER','ADMIN','TEACHER','STUDENT','STAFF','PARENT');
CREATE TYPE "max_backend"."SchoolMemberStatus" AS ENUM ('INVITED','ACTIVE','SUSPENDED','LEFT');
CREATE TYPE "max_backend"."SchoolInvitationStatus" AS ENUM ('PENDING','ACCEPTED','REVOKED','EXPIRED');
CREATE TYPE "max_backend"."AcademicYearStatus" AS ENUM ('PLANNED','ACTIVE','COMPLETED');

CREATE TABLE "max_backend"."schools" (
 "id" UUID NOT NULL,
 "name" VARCHAR(200) NOT NULL,
 "slug" VARCHAR(100) NOT NULL,
 "status" "max_backend"."SchoolStatus" NOT NULL DEFAULT 'ACTIVE',
 "deployment_mode" "max_backend"."SchoolDeploymentMode" NOT NULL DEFAULT 'CONNECTED',
 "settings" JSONB,
 "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
 "updated_at" TIMESTAMP(3) NOT NULL,
 CONSTRAINT "schools_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "schools_slug_key" ON "max_backend"."schools"("slug");
CREATE INDEX "schools_status_idx" ON "max_backend"."schools"("status");

CREATE TABLE "max_backend"."school_memberships" (
 "id" UUID NOT NULL,
 "school_id" UUID NOT NULL,
 "auth_subject" TEXT NOT NULL,
 "role" "max_backend"."SchoolMemberRole" NOT NULL,
 "status" "max_backend"."SchoolMemberStatus" NOT NULL DEFAULT 'INVITED',
 "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
 "updated_at" TIMESTAMP(3) NOT NULL,
 CONSTRAINT "school_memberships_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "school_memberships_school_id_auth_subject_key" ON "max_backend"."school_memberships"("school_id","auth_subject");
CREATE INDEX "school_memberships_auth_subject_status_idx" ON "max_backend"."school_memberships"("auth_subject","status");
CREATE INDEX "school_memberships_school_id_role_status_idx" ON "max_backend"."school_memberships"("school_id","role","status");
ALTER TABLE "max_backend"."school_memberships" ADD CONSTRAINT "school_memberships_school_id_fkey" FOREIGN KEY ("school_id") REFERENCES "max_backend"."schools"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "max_backend"."school_memberships" ADD CONSTRAINT "school_memberships_auth_subject_fkey" FOREIGN KEY ("auth_subject") REFERENCES "max_backend"."ecosystem_users"("auth_subject") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "max_backend"."school_invitations" (
 "id" UUID NOT NULL,
 "school_id" UUID NOT NULL,
 "email" VARCHAR(255) NOT NULL,
 "intended_role" "max_backend"."SchoolMemberRole" NOT NULL,
 "token_hash" VARCHAR(128) NOT NULL,
 "invited_by_subject" TEXT NOT NULL,
 "status" "max_backend"."SchoolInvitationStatus" NOT NULL DEFAULT 'PENDING',
 "expires_at" TIMESTAMP(3) NOT NULL,
 "accepted_at" TIMESTAMP(3),
 "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
 CONSTRAINT "school_invitations_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "school_invitations_token_hash_key" ON "max_backend"."school_invitations"("token_hash");
CREATE INDEX "school_invitations_school_id_status_expires_at_idx" ON "max_backend"."school_invitations"("school_id","status","expires_at");
CREATE INDEX "school_invitations_email_status_idx" ON "max_backend"."school_invitations"("email","status");
ALTER TABLE "max_backend"."school_invitations" ADD CONSTRAINT "school_invitations_school_id_fkey" FOREIGN KEY ("school_id") REFERENCES "max_backend"."schools"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "max_backend"."academic_years" (
 "id" UUID NOT NULL,
 "school_id" UUID NOT NULL,
 "name" VARCHAR(100) NOT NULL,
 "start_date" TIMESTAMP(3) NOT NULL,
 "end_date" TIMESTAMP(3) NOT NULL,
 "status" "max_backend"."AcademicYearStatus" NOT NULL DEFAULT 'PLANNED',
 "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
 "updated_at" TIMESTAMP(3) NOT NULL,
 CONSTRAINT "academic_years_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "academic_years_school_id_name_key" ON "max_backend"."academic_years"("school_id","name");
CREATE INDEX "academic_years_school_id_status_idx" ON "max_backend"."academic_years"("school_id","status");
ALTER TABLE "max_backend"."academic_years" ADD CONSTRAINT "academic_years_school_id_fkey" FOREIGN KEY ("school_id") REFERENCES "max_backend"."schools"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "max_backend"."classrooms" (
 "id" UUID NOT NULL,
 "school_id" UUID NOT NULL,
 "academic_year_id" UUID NOT NULL,
 "name" VARCHAR(120) NOT NULL,
 "grade_level" VARCHAR(80),
 "section" VARCHAR(80),
 "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
 "updated_at" TIMESTAMP(3) NOT NULL,
 CONSTRAINT "classrooms_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "classrooms_school_id_academic_year_id_name_section_key" ON "max_backend"."classrooms"("school_id","academic_year_id","name","section");
CREATE INDEX "classrooms_school_id_academic_year_id_idx" ON "max_backend"."classrooms"("school_id","academic_year_id");
ALTER TABLE "max_backend"."classrooms" ADD CONSTRAINT "classrooms_school_id_fkey" FOREIGN KEY ("school_id") REFERENCES "max_backend"."schools"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "max_backend"."classrooms" ADD CONSTRAINT "classrooms_academic_year_id_fkey" FOREIGN KEY ("academic_year_id") REFERENCES "max_backend"."academic_years"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "max_backend"."subjects" (
 "id" UUID NOT NULL,
 "school_id" UUID NOT NULL,
 "code" VARCHAR(40),
 "name" VARCHAR(120) NOT NULL,
 "grade_level" VARCHAR(80),
 "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
 "updated_at" TIMESTAMP(3) NOT NULL,
 CONSTRAINT "subjects_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "subjects_school_id_code_key" ON "max_backend"."subjects"("school_id","code");
CREATE INDEX "subjects_school_id_name_idx" ON "max_backend"."subjects"("school_id","name");
ALTER TABLE "max_backend"."subjects" ADD CONSTRAINT "subjects_school_id_fkey" FOREIGN KEY ("school_id") REFERENCES "max_backend"."schools"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "max_backend"."classroom_subjects" (
 "id" UUID NOT NULL,
 "classroom_id" UUID NOT NULL,
 "subject_id" UUID NOT NULL,
 "teacher_subject" TEXT,
 "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
 CONSTRAINT "classroom_subjects_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "classroom_subjects_classroom_id_subject_id_key" ON "max_backend"."classroom_subjects"("classroom_id","subject_id");
CREATE INDEX "classroom_subjects_subject_id_idx" ON "max_backend"."classroom_subjects"("subject_id");
ALTER TABLE "max_backend"."classroom_subjects" ADD CONSTRAINT "classroom_subjects_classroom_id_fkey" FOREIGN KEY ("classroom_id") REFERENCES "max_backend"."classrooms"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "max_backend"."classroom_subjects" ADD CONSTRAINT "classroom_subjects_subject_id_fkey" FOREIGN KEY ("subject_id") REFERENCES "max_backend"."subjects"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "max_backend"."student_profiles" (
 "id" UUID NOT NULL,
 "membership_id" UUID NOT NULL,
 "classroom_id" UUID,
 "student_number" VARCHAR(80),
 "date_of_birth" TIMESTAMP(3),
 "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
 "updated_at" TIMESTAMP(3) NOT NULL,
 CONSTRAINT "student_profiles_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "student_profiles_membership_id_key" ON "max_backend"."student_profiles"("membership_id");
CREATE INDEX "student_profiles_classroom_id_idx" ON "max_backend"."student_profiles"("classroom_id");
ALTER TABLE "max_backend"."student_profiles" ADD CONSTRAINT "student_profiles_membership_id_fkey" FOREIGN KEY ("membership_id") REFERENCES "max_backend"."school_memberships"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "max_backend"."student_profiles" ADD CONSTRAINT "student_profiles_classroom_id_fkey" FOREIGN KEY ("classroom_id") REFERENCES "max_backend"."classrooms"("id") ON DELETE SET NULL ON UPDATE CASCADE;

CREATE TABLE "max_backend"."teacher_profiles" (
 "id" UUID NOT NULL,
 "membership_id" UUID NOT NULL,
 "staff_number" VARCHAR(80),
 "department" VARCHAR(120),
 "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
 "updated_at" TIMESTAMP(3) NOT NULL,
 CONSTRAINT "teacher_profiles_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "teacher_profiles_membership_id_key" ON "max_backend"."teacher_profiles"("membership_id");
ALTER TABLE "max_backend"."teacher_profiles" ADD CONSTRAINT "teacher_profiles_membership_id_fkey" FOREIGN KEY ("membership_id") REFERENCES "max_backend"."school_memberships"("id") ON DELETE CASCADE ON UPDATE CASCADE;
