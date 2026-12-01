# MAX Paystack Integration (Nigeria)

Paystack is the NGN payment provider for Nigerian MAX subscriptions. International subscriptions will be handled separately by Polar.

## Environment variables

Configure these on the MAX backend hosting service. Never expose the secret key to a browser or desktop client.

- `PAYSTACK_SECRET_KEY`: Paystack test secret key during development; live key only after acceptance testing.
- `PAYSTACK_WEBHOOK_SECRET`: current Paystack webhook signing secret (`whsec_...`) from Developers > API configuration. The integration also supports the legacy `x-paystack-signature` while it remains enabled.
- `PAYSTACK_PUBLIC_KEY`: optional client-side key if a future popup integration is used. The current flow uses Paystack's hosted authorization URL.
- `PAYSTACK_CALLBACK_URL`: optional HTTPS URL in the MAX web app to receive the browser redirect.
- `PAYSTACK_PLAN_CODE_STUDENT_MONTHLY`
- `PAYSTACK_PLAN_CODE_PLUS_MONTHLY`
- `PAYSTACK_PLAN_CODE_PRO_MONTHLY`
- `PAYSTACK_PLAN_CODE_ULTRA_MONTHLY`
- `PAYSTACK_PLAN_CODE_ONE_MONTHLY`

Create monthly NGN plans in the Paystack dashboard with these amounts:

| Plan | Amount |
| --- | ---: |
| MAX Student | NGN 1,000 |
| MAX Plus | NGN 2,500 |
| MAX Pro | NGN 5,000 |
| MAX Ultra | NGN 10,000 |
| MAX One | NGN 15,000 |

Copy each resulting `plan_code` into the matching backend environment variable. Free is not a Paystack product. Annual plans are intentionally not enabled in this first pass.

## API routes

All routes are under `/api/v1/pay`.

- `POST /checkout/initialize` (MAX Auth bearer token; body: `{ "plan": "PLUS", "interval": "monthly" }`)
- `GET /checkout/verify/:reference` (MAX Auth bearer token)
- `GET /subscription` (MAX Auth bearer token)
- `POST /webhook` (public Paystack webhook; signature-verified)

The backend owns the plan amount and plan code. Never accept a client-supplied amount, currency, email, account ID, or plan code.

## Paystack dashboard

Set the webhook URL to:

`https://api.max-ai.name.ng/api/v1/pay/webhook`

Enable test mode first. This initial integration verifies the legacy `x-paystack-signature` HMAC-SHA512 header against the raw request body using the test secret key. If Paystack has moved the account to the newer `Paystack-Signature` signing-secret format, implement and configure that format before relying on webhooks.

## Test checklist

1. Use test credentials and test plan codes.
2. Initialize checkout for a test MAX account.
3. Complete a successful test payment.
4. Confirm the webhook is received and signature-verified.
5. Confirm the transaction is independently verified with Paystack before the subscription is activated.
6. Replay the webhook; processing must remain idempotent.
7. Test declined payment and ensure no entitlement is granted.
8. Test failed invoice and cancellation events.
9. Only switch to live credentials after end-to-end tests pass.

## Important rollout limitation

This first pass stores the paid subscription and payment record. The existing MAX entitlement response still needs to be connected to this subscription record, and MAX Auth/other MAX services must consume the same entitlement contract before paid features are enabled in production.
