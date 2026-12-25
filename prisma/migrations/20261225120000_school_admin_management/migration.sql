CREATE TABLE "max_backend"."school_audit_events" (
  "id" UUID NOT NULL,
  "school_id" UUID NOT NULL,
  "actor_subject" TEXT NOT NULL,
  "action" VARCHAR(100) NOT NULL,
  "target_membership_id" UUID,
  "metadata" JSONB,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "school_audit_events_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "school_audit_events_school_id_fkey" FOREIGN KEY ("school_id") REFERENCES "max_backend"."schools"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX "school_audit_events_school_id_created_at_idx" ON "max_backend"."school_audit_events"("school_id", "created_at");
CREATE INDEX "school_audit_events_target_membership_id_idx" ON "max_backend"."school_audit_events"("target_membership_id");
