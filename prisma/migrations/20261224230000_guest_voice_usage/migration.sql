ALTER TABLE "max_backend"."guest_chat_sessions"
ADD COLUMN "voice_character_count" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN "voice_request_count" INTEGER NOT NULL DEFAULT 0;
