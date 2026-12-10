# Max Code monthly usage integration

MAX Backend reserves a Max Code request with MAX Auth before processing a message sent with `codingMode: true`.

## Request lifecycle

1. Authenticate the MAX user and resolve the linked MAX Auth subject.
2. Validate the conversation, attachments and cloud files.
3. Call MAX Auth `POST /api/v1/internal/users/:userId/max-code/usage/consume` with the service token, `x-max-user-id`, and a UUID idempotency key.
4. If MAX Auth denies entitlement or reports the monthly allowance exhausted, stop before creating the user message or starting AI generation.
5. Process the coding request using the bounded Max Code system instructions.
6. Keep the request charged after a successful response.
7. If MAX fails after reservation and before the response is persisted, call the matching `/release` endpoint. The MAX Auth ledger makes release idempotent.

## Allowances configured in MAX Auth

- Add-on: 100 coding requests per month.
- Standalone: 500 coding requests per month.
- Max One included: 1,000 coding requests per month.

These requests are separate from ordinary conversation message limits. The MAX Backend does not own or cache Max Code allowance counters.

## Scope restrictions

Max Code supports bounded coding assistance, debugging, explanation, refactoring, tests, and small targeted changes. It does not authorize full project ZIP generation, large autonomous GitHub tasks, multi-hour coding workflows, or APK/mobile/desktop compilation and large app builds.

## Operational requirements

- Set the same `MAX_AUTH_SERVICE_TOKEN` in MAX Backend and MAX Auth.
- Ensure `MAX_AUTH_INTERNAL_URL` points to the MAX Auth `/api/v1/internal` base.
- Do not expose the internal usage endpoints to browser clients.
- Never release a request because the user dislikes the answer; release only when MAX itself fails to complete processing.
