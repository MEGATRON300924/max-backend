CREATE TABLE "max_backend"."guest_chat_sessions" (
  "id" UUID NOT NULL,
  "token_hash" VARCHAR(64) NOT NULL,
  "ip_hash" VARCHAR(64) NOT NULL,
  "message_count" INTEGER NOT NULL DEFAULT 0,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "last_seen_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "expires_at" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "guest_chat_sessions_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "guest_chat_sessions_token_hash_key" ON "max_backend"."guest_chat_sessions"("token_hash");
CREATE INDEX "guest_chat_sessions_ip_hash_created_at_idx" ON "max_backend"."guest_chat_sessions"("ip_hash", "created_at");
CREATE INDEX "guest_chat_sessions_expires_at_idx" ON "max_backend"."guest_chat_sessions"("expires_at");
