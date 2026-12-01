import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import type { Request } from 'express';
import { z } from 'zod';
import { env } from '../config/env.js';
import { prisma } from '../lib/prisma.js';
import { ApiError } from '../middleware/errors.js';

export const NGN_PLANS = {
  STUDENT: { name: 'MAX Student', amountKobo: 100000 },
  PLUS: { name: 'MAX Plus', amountKobo: 250000 },
  PRO: { name: 'MAX Pro', amountKobo: 500000 },
  ULTRA: { name: 'MAX Ultra', amountKobo: 1000000 },
  ONE: { name: 'MAX One', amountKobo: 1500000 }
} as const;

export type PaidPlan = keyof typeof NGN_PLANS;
export type BillingInterval = 'monthly';

const checkoutInput = z.object({
  plan: z.enum(['STUDENT', 'PLUS', 'PRO', 'ULTRA', 'ONE']),
  interval: z.literal('monthly').default('monthly')
});

function requireSecret() {
  if (!env.PAYSTACK_SECRET_KEY) {
    throw new ApiError(503, 'PAYSTACK_NOT_CONFIGURED', 'Paystack is not configured yet');
  }
  return env.PAYSTACK_SECRET_KEY;
}

function planCodeFor(plan: PaidPlan) {
  const codes: Record<PaidPlan, string | undefined> = {
    STUDENT: env.PAYSTACK_PLAN_CODE_STUDENT_MONTHLY,
    PLUS: env.PAYSTACK_PLAN_CODE_PLUS_MONTHLY,
    PRO: env.PAYSTACK_PLAN_CODE_PRO_MONTHLY,
    ULTRA: env.PAYSTACK_PLAN_CODE_ULTRA_MONTHLY,
    ONE: env.PAYSTACK_PLAN_CODE_ONE_MONTHLY
  };
  const code = codes[plan];
  if (!code) throw new ApiError(503, 'PAYSTACK_PLAN_NOT_CONFIGURED', 'This subscription plan is not configured for Paystack yet');
  return code;
}

async function paystackRequest<T>(path: string, init: RequestInit = {}): Promise<T> {
  const response = await fetch(`https://api.paystack.co${path}`, {
    ...init,
    headers: {
      Authorization: `Bearer ${requireSecret()}`,
      Accept: 'application/json',
      'Content-Type': 'application/json',
      ...init.headers
    },
    signal: AbortSignal.timeout(12000)
  });
  const body = await response.json().catch(() => null) as { status?: boolean; message?: string; data?: T } | null;
  if (!response.ok || body?.status !== true || body.data === undefined) {
    throw new ApiError(502, 'PAYSTACK_UPSTREAM_ERROR', 'Paystack could not complete the payment request');
  }
  return body.data;
}

export async function initializePaystackCheckout(authSubject: string, email: string | undefined, input: unknown) {
  const parsed = checkoutInput.parse(input);
  if (!email) throw new ApiError(400, 'ACCOUNT_EMAIL_REQUIRED', 'Add a verified email address to your MAX Auth account before subscribing');
  const plan = parsed.plan;
  const details = NGN_PLANS[plan];
  const reference = `MAX-${randomUUID().replace(/-/g, '')}`;
  const payment = await prisma.billingPayment.create({
    data: {
      authSubject,
      email,
      plan,
      interval: parsed.interval,
      amountKobo: details.amountKobo,
      currency: 'NGN',
      providerReference: reference,
      status: 'PENDING'
    }
  });

  try {
    const data = await paystackRequest<{
      authorization_url: string;
      access_code: string;
      reference: string;
    }>('/transaction/initialize', {
      method: 'POST',
      body: JSON.stringify({
        email,
        amount: details.amountKobo,
        currency: 'NGN',
        reference,
        plan: planCodeFor(plan),
        callback_url: env.PAYSTACK_CALLBACK_URL || undefined,
        metadata: {
          max_user_id: authSubject,
          max_plan: plan,
          max_interval: parsed.interval,
          payment_id: payment.id,
          custom_fields: [
            { display_name: 'MAX subscription', variable_name: 'max_subscription', value: details.name }
          ]
        }
      })
    });
    await prisma.billingPayment.update({
      where: { id: payment.id },
      data: { checkoutUrl: data.authorization_url }
    });
    return { authorizationUrl: data.authorization_url, accessCode: data.access_code, reference: data.reference };
  } catch (error) {
    await prisma.billingPayment.update({ where: { id: payment.id }, data: { status: 'INITIALIZATION_FAILED' } });
    throw error;
  }
}

async function verifyTransaction(reference: string) {
  return paystackRequest<{
    status: string;
    reference: string;
    amount: number;
    currency: string;
    paid_at?: string;
    customer?: { customer_code?: string; email?: string };
    subscription?: { subscription_code?: string };
    metadata?: Record<string, unknown>;
  }>(`/transaction/verify/${encodeURIComponent(reference)}`);
}

async function applySuccessfulPayment(reference: string) {
  const payment = await prisma.billingPayment.findUnique({ where: { providerReference: reference } });
  if (!payment || payment.status === 'SUCCESS') return;
  const verified = await verifyTransaction(reference);
  if (verified.status !== 'success'
    || verified.reference !== reference
    || verified.amount !== payment.amountKobo
    || verified.currency !== 'NGN') {
    throw new ApiError(400, 'PAYMENT_VERIFICATION_FAILED', 'Paystack transaction did not match the expected MAX subscription payment');
  }

  const now = verified.paid_at ? new Date(verified.paid_at) : new Date();
  const end = new Date(now);
  end.setMonth(end.getMonth() + 1);
  const metadataUser = verified.metadata?.max_user_id;
  if (typeof metadataUser !== 'string' || metadataUser !== payment.authSubject) {
    throw new ApiError(400, 'PAYMENT_OWNER_MISMATCH', 'The payment could not be matched to its MAX account');
  }

  await prisma.$transaction([
    prisma.billingPayment.update({
      where: { id: payment.id },
      data: { status: 'SUCCESS', paidAt: now }
    }),
    prisma.billingSubscription.upsert({
      where: { authSubject: payment.authSubject },
      create: {
        authSubject: payment.authSubject,
        email: payment.email,
        plan: payment.plan,
        interval: payment.interval,
        status: 'ACTIVE',
        provider: 'PAYSTACK',
        providerSubscriptionCode: verified.subscription?.subscription_code,
        providerCustomerCode: verified.customer?.customer_code,
        currentPeriodStart: now,
        currentPeriodEnd: end
      },
      update: {
        email: payment.email,
        plan: payment.plan,
        interval: payment.interval,
        status: 'ACTIVE',
        provider: 'PAYSTACK',
        providerSubscriptionCode: verified.subscription?.subscription_code,
        providerCustomerCode: verified.customer?.customer_code,
        currentPeriodStart: now,
        currentPeriodEnd: end,
        cancelAtPeriodEnd: false
      }
    })
  ]);
}

export async function verifyPaystackCheckout(authSubject: string, reference: string) {
  const payment = await prisma.billingPayment.findFirst({
    where: { authSubject, providerReference: reference }
  });
  if (!payment) throw new ApiError(404, 'PAYMENT_NOT_FOUND', 'Payment reference was not found for this MAX account');
  if (payment.status !== 'SUCCESS') await applySuccessfulPayment(reference);
  const updated = await prisma.billingPayment.findUnique({ where: { id: payment.id } });
  return { reference, status: updated?.status ?? payment.status };
}

export function verifyPaystackWebhook(req: Request) {
  const rawBody = (req as Request & { rawBody?: Buffer }).rawBody;
  if (!rawBody) return false;

  // Current Paystack signing-secret format: timestamped HMAC over t.<timestamp>.<raw body>.
  const modernHeader = req.header('paystack-signature');
  if (modernHeader && env.PAYSTACK_WEBHOOK_SECRET) {
    const parts = new Map<string, string[]>();
    for (const part of modernHeader.split(',')) {
      const separator = part.indexOf('=');
      if (separator < 1) continue;
      const key = part.slice(0, separator).trim();
      const value = part.slice(separator + 1).trim();
      parts.set(key, [...(parts.get(key) ?? []), value]);
    }
    const timestamp = Number(parts.get('t')?.[0]);
    if (!Number.isFinite(timestamp) || Math.abs(Math.floor(Date.now() / 1000) - timestamp) > 300) return false;
    const signed = Buffer.concat([Buffer.from('t.' + timestamp + '.', 'utf8'), rawBody]);
    const expected = createHmac('sha512', env.PAYSTACK_WEBHOOK_SECRET).update(signed).digest('hex');
    const signatures = parts.get('v1') ?? [];
    return signatures.some((entry) => {
      const separator = entry.indexOf(':');
      const candidate = separator >= 0 ? entry.slice(separator + 1) : entry;
      const supplied = Buffer.from(candidate, 'utf8');
      const expectedBuffer = Buffer.from(expected, 'utf8');
      return supplied.length === expectedBuffer.length && timingSafeEqual(supplied, expectedBuffer);
    });
  }

  // Backward-compatible signature while the account still sends X-Paystack-Signature.
  const legacyHeader = req.header('x-paystack-signature');
  if (!legacyHeader || !env.PAYSTACK_SECRET_KEY) return false;
  const expected = createHmac('sha512', env.PAYSTACK_SECRET_KEY).update(rawBody).digest('hex');
  const supplied = Buffer.from(legacyHeader, 'utf8');
  const expectedBuffer = Buffer.from(expected, 'utf8');
  return supplied.length === expectedBuffer.length && timingSafeEqual(supplied, expectedBuffer);
}

export async function handlePaystackWebhook(req: Request) {
  if (!verifyPaystackWebhook(req)) throw new ApiError(401, 'INVALID_PAYSTACK_SIGNATURE', 'Paystack webhook signature is invalid');
  const event = req.body as { event?: string; data?: { reference?: string; subscription_code?: string; subscription?: { subscription_code?: string } } };
  if (event.event === 'charge.success' && typeof event.data?.reference === 'string') {
    await applySuccessfulPayment(event.data.reference);
  } else if (event.event === 'invoice.payment_failed') {
    const code = event.data?.subscription?.subscription_code ?? event.data?.subscription_code;
    if (code) await prisma.billingSubscription.updateMany({ where: { providerSubscriptionCode: code }, data: { status: 'PAST_DUE' } });
  } else if (event.event === 'subscription.disable') {
    const code = event.data?.subscription_code;
    if (code) await prisma.billingSubscription.updateMany({ where: { providerSubscriptionCode: code }, data: { status: 'CANCELED', cancelAtPeriodEnd: false } });
  } else if (event.event === 'subscription.not_renew') {
    const code = event.data?.subscription_code;
    if (code) await prisma.billingSubscription.updateMany({ where: { providerSubscriptionCode: code }, data: { cancelAtPeriodEnd: true } });
  }
  return { received: true };
}

export async function getPaystackSubscription(authSubject: string) {
  return prisma.billingSubscription.findUnique({
    where: { authSubject },
    select: {
      plan: true, interval: true, status: true, currentPeriodStart: true,
      currentPeriodEnd: true, cancelAtPeriodEnd: true, provider: true
    }
  });
}
