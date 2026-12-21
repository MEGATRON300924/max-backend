CREATE TABLE "max_backend"."school_timetable_entries" (
  "id" UUID NOT NULL,
  "school_id" UUID NOT NULL,
  "classroom_id" UUID NOT NULL,
  "subject_id" UUID NOT NULL,
  "teacher_membership_id" UUID,
  "day_of_week" INTEGER NOT NULL,
  "start_time" VARCHAR(5) NOT NULL,
  "end_time" VARCHAR(5) NOT NULL,
  "venue" VARCHAR(120),
  "academic_year_id" UUID,
  "created_by_membership_id" UUID NOT NULL,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "school_timetable_entries_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "school_timetable_entries_school_id_fkey" FOREIGN KEY ("school_id") REFERENCES "max_backend"."schools"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "school_timetable_entries_classroom_id_fkey" FOREIGN KEY ("classroom_id") REFERENCES "max_backend"."classrooms"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "school_timetable_entries_subject_id_fkey" FOREIGN KEY ("subject_id") REFERENCES "max_backend"."subjects"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "school_timetable_entries_teacher_membership_id_fkey" FOREIGN KEY ("teacher_membership_id") REFERENCES "max_backend"."school_memberships"("id") ON DELETE SET NULL ON UPDATE CASCADE,
  CONSTRAINT "school_timetable_entries_academic_year_id_fkey" FOREIGN KEY ("academic_year_id") REFERENCES "max_backend"."academic_years"("id") ON DELETE SET NULL ON UPDATE CASCADE,
  CONSTRAINT "school_timetable_entries_created_by_membership_id_fkey" FOREIGN KEY ("created_by_membership_id") REFERENCES "max_backend"."school_memberships"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE INDEX "school_timetable_entries_school_id_classroom_id_day_of_week_idx" ON "max_backend"."school_timetable_entries"("school_id", "classroom_id", "day_of_week");
CREATE INDEX "school_timetable_entries_teacher_membership_id_day_of_week_idx" ON "max_backend"."school_timetable_entries"("teacher_membership_id", "day_of_week");
