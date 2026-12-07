CREATE TABLE "max_backend"."school_collaboration_rate_limits" (
  "id" UUID NOT NULL,
  "membership_id" UUID NOT NULL,
  "action" VARCHAR(48) NOT NULL,
  "window_start" TIMESTAMP(3) NOT NULL,
  "request_count" INTEGER NOT NULL DEFAULT 0,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "school_collaboration_rate_limits_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "school_collaboration_rate_limits_membership_id_action_window_start_key"
  ON "max_backend"."school_collaboration_rate_limits"("membership_id", "action", "window_start");
CREATE INDEX "school_collaboration_rate_limits_window_start_idx"
  ON "max_backend"."school_collaboration_rate_limits"("window_start");

ALTER TABLE "max_backend"."school_collaboration_rate_limits"
  ADD CONSTRAINT "school_collaboration_rate_limits_membership_id_fkey"
  FOREIGN KEY ("membership_id") REFERENCES "max_backend"."school_memberships"("id") ON DELETE CASCADE ON UPDATE CASCADE;
