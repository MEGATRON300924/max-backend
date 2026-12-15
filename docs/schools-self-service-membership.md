# MAX AI for Schools — self-service membership design

**Status:** Approved product design; implementation has not started.

## Product position

Self-service joining is an optional path for existing school communities whose members were not invited, were not added to MAX, or missed an invitation. Existing school-issued invitations remain the primary flow.

MAX AI for Schools is an additional digital learning and collaboration layer. It must coexist with each school's existing SIS, LMS, website, student portal, and online dashboard. A school should not need to replace its existing systems to use MAX.

## Member journey

1. Sign in to an existing MAX account.
2. Choose **Join an organisation** (optional).
3. Search the directory of active, registered MAX schools and select the correct organisation.
4. Complete the school's configured membership form.
5. If the school has no custom form, show the default fields:
   - Full name — required
   - School ID — required
   - School email — optional where unavailable
   - Matriculation number — optional where applicable
6. Submit the application and see its pending/review status.
7. The school OWNER/ADMIN reviews and approves or rejects it.
8. Only approval creates or activates the user's school membership.

A form submission is not proof of identity and must never grant access to school data.

## Organisation not listed

Offer **Suggest a school**. Capture the school name, location, optional website and official school email/contact, plus whether the submitter wants MAX to reach out. Suggestions enter a separate review/contact queue. They do not create a School record or membership automatically.

## Organisation controls

- Configure a constrained custom form (field label, type, required flag, help text, optional validation).
- Manage applications and review evidence.
- Import a roster spreadsheet (CSV first; XLSX after adding a vetted parser).
- Map columns, preview, validate, detect duplicates, report row-level errors, and support idempotent re-import.
- Imported rows are roster matching evidence only. They are not MAX accounts, invitations, or active memberships.

## Security and privacy

- MAX Backend is authoritative for schools, forms, applications, rosters, and membership.
- Use the authenticated MAX Auth subject; do not modify MAX Auth in this workstream.
- School ID, email, matric number and other identifiers are matching attributes, never authentication credentials.
- Prevent identifier/account enumeration. Keep all roster, form and application data tenant-scoped.
- Only authorised school administrators can configure forms, import rosters and review applications.
- Users can view only their own application status and submitted answers.
- Add rate limits, duplicate controls, audit events and appropriate retention for rejected applications and roster PII.
- Preserve current email/username invitations and join-link APIs.

## Implementation sequence

1. Add backend schema, migrations, APIs, validation, rate limits and audit events.
2. Add the optional member discovery/form/suggestion experience and organisation admin settings/review/import UI.
3. Test identity matching, duplicate submissions, tenant isolation, spreadsheet import idempotency, invite compatibility and the complete approval lifecycle.
4. Deploy only after migrations, CI and live end-to-end verification.

## Explicit exclusions

- No automatic school creation from suggestions.
- No automatic membership activation from a public form, email address, school ID, matric number or spreadsheet import.
- No replacement or forced migration of a school's existing dashboard/SIS/LMS.
