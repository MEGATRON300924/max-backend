ALTER TABLE "max_backend"."student_profiles"
  ADD COLUMN "matriculation_number" VARCHAR(80);

ALTER TABLE "max_backend"."classrooms"
  ADD COLUMN "department" VARCHAR(120);
