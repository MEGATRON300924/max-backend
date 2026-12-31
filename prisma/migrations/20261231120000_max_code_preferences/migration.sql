CREATE TABLE "max_backend"."max_code_preferences" (
  "id" UUID NOT NULL,
  "user_id" UUID NOT NULL,
  "scope_key" VARCHAR(100) NOT NULL,
  "settings" JSONB NOT NULL DEFAULT '{}'::jsonb,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "max_code_preferences_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "max_code_preferences_user_id_scope_key_key"
  ON "max_backend"."max_code_preferences"("user_id", "scope_key");
CREATE INDEX "max_code_preferences_user_id_updated_at_idx"
  ON "max_backend"."max_code_preferences"("user_id", "updated_at");
ALTER TABLE "max_backend"."max_code_preferences"
  ADD CONSTRAINT "max_code_preferences_user_id_fkey"
  FOREIGN KEY ("user_id") REFERENCES "max_backend"."ecosystem_users"("id")
  ON DELETE CASCADE ON UPDATE CASCADE;
