CREATE TABLE "max_backend"."school_join_links" (
  "id" UUID NOT NULL,
  "school_id" UUID NOT NULL,
  "token_hash" VARCHAR(128) NOT NULL,
  "created_by_subject" TEXT NOT NULL,
  "expires_at" TIMESTAMP(3) NOT NULL,
  "max_uses" INTEGER,
  "use_count" INTEGER NOT NULL DEFAULT 0,
  "revoked_at" TIMESTAMP(3),
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "school_join_links_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "school_join_links_token_hash_key" ON "max_backend"."school_join_links"("token_hash");
CREATE INDEX "school_join_links_school_id_expires_at_revoked_at_idx" ON "max_backend"."school_join_links"("school_id", "expires_at", "revoked_at");

ALTER TABLE "max_backend"."school_join_links"
ADD CONSTRAINT "school_join_links_school_id_fkey"
FOREIGN KEY ("school_id") REFERENCES "max_backend"."schools"("id")
ON DELETE CASCADE ON UPDATE CASCADE;
