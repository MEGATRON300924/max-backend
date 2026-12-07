ALTER TABLE "max_backend"."school_invitations"
  ALTER COLUMN "email" DROP NOT NULL;

ALTER TABLE "max_backend"."school_invitations"
  ADD COLUMN "username" VARCHAR(32);

CREATE INDEX "school_invitations_username_status_idx"
  ON "max_backend"."school_invitations"("username", "status");

ALTER TABLE "max_backend"."school_invitations"
  ADD CONSTRAINT "school_invitations_recipient_check"
  CHECK (
    ("email" IS NOT NULL AND "username" IS NULL)
    OR ("email" IS NULL AND "username" IS NOT NULL)
  );
