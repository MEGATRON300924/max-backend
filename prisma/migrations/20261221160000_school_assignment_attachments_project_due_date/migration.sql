ALTER TABLE "max_backend"."school_projects"
  ADD COLUMN "due_at" TIMESTAMP(3);

CREATE TABLE "max_backend"."school_assignment_attachments" (
  "id" UUID NOT NULL,
  "assignment_id" UUID NOT NULL,
  "cloud_file_id" UUID NOT NULL,
  "uploaded_by_membership_id" UUID NOT NULL,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "school_assignment_attachments_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "school_assignment_attachments_cloud_file_id_key" UNIQUE ("cloud_file_id"),
  CONSTRAINT "school_assignment_attachments_assignment_id_fkey" FOREIGN KEY ("assignment_id") REFERENCES "max_backend"."school_assignments"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "school_assignment_attachments_cloud_file_id_fkey" FOREIGN KEY ("cloud_file_id") REFERENCES "max_backend"."cloud_files"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "school_assignment_attachments_uploaded_by_membership_id_fkey" FOREIGN KEY ("uploaded_by_membership_id") REFERENCES "max_backend"."school_memberships"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE INDEX "school_assignment_attachments_assignment_id_created_at_idx" ON "max_backend"."school_assignment_attachments"("assignment_id", "created_at");
