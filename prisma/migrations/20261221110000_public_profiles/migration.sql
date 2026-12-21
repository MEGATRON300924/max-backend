CREATE TABLE IF NOT EXISTS "max_backend"."public_profiles" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "user_id" UUID NOT NULL,
  "bio" VARCHAR(280),
  "social_links" JSONB NOT NULL DEFAULT '{}'::jsonb,
  "visibility" JSONB NOT NULL DEFAULT '{"membershipDuration":true,"toolUsage":true,"longestProject":true,"organisations":false,"schools":false}'::jsonb,
  "is_public" BOOLEAN NOT NULL DEFAULT false,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "public_profiles_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "public_profiles_user_id_key" UNIQUE ("user_id"),
  CONSTRAINT "public_profiles_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "max_backend"."ecosystem_users"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX IF NOT EXISTS "public_profiles_is_public_idx" ON "max_backend"."public_profiles"("is_public");
