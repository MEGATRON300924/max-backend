ALTER TABLE "max_backend"."student_profiles"
  ADD COLUMN "matriculation_number" VARCHAR(100);

ALTER TABLE "max_backend"."student_profiles"
  ALTER COLUMN "student_number" TYPE VARCHAR(100);

ALTER TABLE "max_backend"."classrooms"
  ADD COLUMN "department" VARCHAR(120);
