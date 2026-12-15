ALTER TABLE "max_backend"."school_membership_applications"
  ADD COLUMN "school_identifier" VARCHAR(100),
  ADD COLUMN "school_email" VARCHAR(255),
  ADD COLUMN "matriculation_number" VARCHAR(100);

CREATE TABLE "max_backend"."school_roster_entries" (
  "id" UUID NOT NULL,
  "school_id" UUID NOT NULL,
  "import_batch_id" UUID NOT NULL,
  "import_key" VARCHAR(64) NOT NULL,
  "full_name" VARCHAR(200) NOT NULL,
  "school_identifier" VARCHAR(100) NOT NULL,
  "school_email" VARCHAR(255),
  "matriculation_number" VARCHAR(100),
  "imported_by_subject" TEXT NOT NULL,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "school_roster_entries_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "school_roster_entries_school_id_fkey" FOREIGN KEY ("school_id") REFERENCES "max_backend"."schools"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "school_roster_entries_school_id_import_key_key"
  ON "max_backend"."school_roster_entries"("school_id", "import_key");
CREATE INDEX "school_roster_entries_school_id_school_identifier_idx"
  ON "max_backend"."school_roster_entries"("school_id", "school_identifier");
CREATE INDEX "school_roster_entries_school_id_school_email_idx"
  ON "max_backend"."school_roster_entries"("school_id", "school_email");
CREATE INDEX "school_roster_entries_school_id_matriculation_number_idx"
  ON "max_backend"."school_roster_entries"("school_id", "matriculation_number");
CREATE INDEX "school_roster_entries_school_id_import_batch_id_idx"
  ON "max_backend"."school_roster_entries"("school_id", "import_batch_id");
