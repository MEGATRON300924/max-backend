CREATE TABLE "max_backend"."max_code_activities" (
  "id" UUID NOT NULL,
  "user_id" UUID NOT NULL,
  "conversation_id" UUID NOT NULL,
  "kind" VARCHAR(64) NOT NULL,
  "label" VARCHAR(240) NOT NULL,
  "tool_name" VARCHAR(120),
  "query" TEXT,
  "url" TEXT,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "max_code_activities_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "max_code_activities_conversation_id_created_at_idx"
  ON "max_backend"."max_code_activities"("conversation_id", "created_at");
CREATE INDEX "max_code_activities_user_id_created_at_idx"
  ON "max_backend"."max_code_activities"("user_id", "created_at");
ALTER TABLE "max_backend"."max_code_activities"
  ADD CONSTRAINT "max_code_activities_user_id_fkey"
  FOREIGN KEY ("user_id") REFERENCES "max_backend"."ecosystem_users"("id")
  ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "max_backend"."max_code_activities"
  ADD CONSTRAINT "max_code_activities_conversation_id_fkey"
  FOREIGN KEY ("conversation_id") REFERENCES "max_backend"."conversations"("id")
  ON DELETE CASCADE ON UPDATE CASCADE;
