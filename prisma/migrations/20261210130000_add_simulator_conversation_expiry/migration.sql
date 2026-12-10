ALTER TABLE "max_backend"."conversations" ADD COLUMN "expires_at" TIMESTAMP(3);
CREATE INDEX "conversations_expires_at_idx" ON "max_backend"."conversations"("expires_at");
