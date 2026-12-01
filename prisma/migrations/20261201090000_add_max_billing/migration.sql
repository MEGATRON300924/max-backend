CREATE TABLE IF NOT EXISTS "max_backend"."billing_subscriptions" (
  "id" UUID NOT NULL,
  "auth_subject" TEXT NOT NULL,
  "email" TEXT NOT NULL,
  "plan" TEXT NOT NULL,
  "interval" TEXT NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'ACTIVE',
  "provider" TEXT NOT NULL DEFAULT 'PAYSTACK',
  "provider_subscription_code" TEXT,
  "provider_customer_code" TEXT,
  "current_period_start" TIMESTAMP(3) NOT NULL,
  "current_period_end" TIMESTAMP(3) NOT NULL,
  "cancel_at_period_end" BOOLEAN NOT NULL DEFAULT false,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "billing_subscriptions_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "billing_subscriptions_auth_subject_key" ON "max_backend"."billing_subscriptions"("auth_subject");
CREATE UNIQUE INDEX IF NOT EXISTS "billing_subscriptions_provider_subscription_code_key" ON "max_backend"."billing_subscriptions"("provider_subscription_code");
CREATE INDEX IF NOT EXISTS "billing_subscriptions_status_current_period_end_idx" ON "max_backend"."billing_subscriptions"("status", "current_period_end");

CREATE TABLE IF NOT EXISTS "max_backend"."billing_payments" (
  "id" UUID NOT NULL,
  "auth_subject" TEXT NOT NULL,
  "email" TEXT NOT NULL,
  "plan" TEXT NOT NULL,
  "interval" TEXT NOT NULL,
  "amount_kobo" INTEGER NOT NULL,
  "currency" TEXT NOT NULL DEFAULT 'NGN',
  "provider_reference" TEXT NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'PENDING',
  "checkout_url" TEXT,
  "paid_at" TIMESTAMP(3),
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "billing_payments_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "billing_payments_provider_reference_key" ON "max_backend"."billing_payments"("provider_reference");
CREATE INDEX IF NOT EXISTS "billing_payments_auth_subject_created_at_idx" ON "max_backend"."billing_payments"("auth_subject", "created_at");
CREATE INDEX IF NOT EXISTS "billing_payments_status_created_at_idx" ON "max_backend"."billing_payments"("status", "created_at");
