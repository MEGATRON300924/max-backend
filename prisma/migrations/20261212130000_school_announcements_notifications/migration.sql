-- School announcements and per-membership in-app notifications
CREATE TYPE "max_backend"."SchoolAnnouncementStatus" AS ENUM ('DRAFT', 'PUBLISHED', 'ARCHIVED');
CREATE TYPE "max_backend"."SchoolAnnouncementAudience" AS ENUM ('SCHOOL', 'CLASSROOM');
CREATE TYPE "max_backend"."SchoolNotificationType" AS ENUM ('ANNOUNCEMENT', 'ASSIGNMENT', 'SUBMISSION_FEEDBACK');

CREATE TABLE "max_backend"."school_announcements" (
  "id" UUID NOT NULL,
  "school_id" UUID NOT NULL,
  "author_membership_id" UUID NOT NULL,
  "classroom_id" UUID,
  "title" VARCHAR(200) NOT NULL,
  "content" TEXT NOT NULL,
  "audience" "max_backend"."SchoolAnnouncementAudience" NOT NULL,
  "status" "max_backend"."SchoolAnnouncementStatus" NOT NULL DEFAULT 'DRAFT',
  "published_at" TIMESTAMP(3),
  "archived_at" TIMESTAMP(3),
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "school_announcements_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "max_backend"."school_notifications" (
  "id" UUID NOT NULL,
  "school_id" UUID NOT NULL,
  "membership_id" UUID NOT NULL,
  "announcement_id" UUID,
  "type" "max_backend"."SchoolNotificationType" NOT NULL,
  "title" VARCHAR(200) NOT NULL,
  "body" VARCHAR(500) NOT NULL,
  "read_at" TIMESTAMP(3),
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "school_notifications_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "school_announcements_school_id_id_key" ON "max_backend"."school_announcements"("school_id", "id");
CREATE INDEX "school_announcements_school_id_status_published_at_idx" ON "max_backend"."school_announcements"("school_id", "status", "published_at");
CREATE INDEX "school_announcements_classroom_id_status_published_at_idx" ON "max_backend"."school_announcements"("classroom_id", "status", "published_at");
CREATE UNIQUE INDEX "school_notifications_announcement_id_membership_id_key" ON "max_backend"."school_notifications"("announcement_id", "membership_id");
CREATE INDEX "school_notifications_school_id_membership_id_created_at_idx" ON "max_backend"."school_notifications"("school_id", "membership_id", "created_at");
CREATE INDEX "school_notifications_membership_id_read_at_created_at_idx" ON "max_backend"."school_notifications"("membership_id", "read_at", "created_at");

ALTER TABLE "max_backend"."school_announcements" ADD CONSTRAINT "school_announcements_school_id_fkey" FOREIGN KEY ("school_id") REFERENCES "max_backend"."schools"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "max_backend"."school_announcements" ADD CONSTRAINT "school_announcements_classroom_id_fkey" FOREIGN KEY ("classroom_id") REFERENCES "max_backend"."classrooms"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "max_backend"."school_announcements" ADD CONSTRAINT "school_announcements_author_membership_id_fkey" FOREIGN KEY ("author_membership_id") REFERENCES "max_backend"."school_memberships"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "max_backend"."school_notifications" ADD CONSTRAINT "school_notifications_school_id_fkey" FOREIGN KEY ("school_id") REFERENCES "max_backend"."schools"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "max_backend"."school_notifications" ADD CONSTRAINT "school_notifications_membership_id_fkey" FOREIGN KEY ("membership_id") REFERENCES "max_backend"."school_memberships"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "max_backend"."school_notifications" ADD CONSTRAINT "school_notifications_announcement_id_fkey" FOREIGN KEY ("announcement_id") REFERENCES "max_backend"."school_announcements"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "max_backend"."school_announcements" ADD CONSTRAINT "school_announcements_audience_scope_check" CHECK (
  ("audience" = 'SCHOOL' AND "classroom_id" IS NULL) OR
  ("audience" = 'CLASSROOM' AND "classroom_id" IS NOT NULL)
);
ALTER TABLE "max_backend"."school_notifications" ADD CONSTRAINT "school_notifications_announcement_school_membership_fkey" FOREIGN KEY ("school_id", "announcement_id") REFERENCES "max_backend"."school_announcements"("school_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;
