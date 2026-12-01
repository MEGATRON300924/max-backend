# MAX Education Foundation

Status: Architecture / implementation kickoff
Branch: feat/max-education-foundation
Last reviewed: 2026-12-01

## Goals

Build MAX Student and MAX School as modules in the existing MAX AI Ecosystem, not a separate backend. Reuse MAX Auth identity, MAX Backend services, MAX Chat, MAX Cloud storage provider, and MAX notifications where appropriate.

Confirmed product decisions:
- Student identities: both existing MAX accounts and school-provisioned invitations; account claiming links to the canonical MAX Auth identity.
- School deployment: integrated and standalone modes. Standalone should initially be configuration/isolation around the same codebase, not a fork or duplicated backend.
- Teaching behaviour: adaptive guided learning. MAX guides first and escalates explanations when students are stuck. Assignment-level teacher policies govern permissible assistance.
- Students retain personal MAX accounts and files; school memberships and academic records are separately controlled.

## Repository audit findings

### MAX Auth
- SubscriptionTier enum already contains STUDENT.
- Auth has user, session, subscriptions, invitations, business memberships, and notification functionality.
- Do not create a second identity provider or use a school role as a subscription tier.

### MAX Backend
- Prisma uses PostgreSQL schema `max_backend` and multi-schema support.
- `EcosystemUser` represents MAX Auth subjects and has existing relations for cloud files, conversations, audit events and notifications/events.
- Express routes are mounted centrally in `src/app.ts`.
- Prisma migrations are stored in `prisma/migrations`; backend startup runs `prisma migrate deploy`.
- Existing authenticated API and service patterns should be reused; school endpoints must derive the authenticated identity server-side.

### MAX Cloud
- Existing `CloudFile` and storage provider abstraction should be reused.
- Current `cloud.service.ts` tier quota map does not include STUDENT, so STUDENT currently falls back to the FREE quota (100 MiB).
- Avoid embedding future entitlements in a hard-coded tier map. A student storage entitlement should be resolved through a centralized entitlement policy. Personal, school-owned, and assignment storage must be logically distinguished; school-provided files must not become personal ownership.

### MAX Chat
- Existing MAX Chat is the student-facing surface to extend with Study/Assignments.
- Legacy `api/chat.js` is retired (410); use the authenticated MAX Backend conversation flow.

## Scope of the first implementation slice

This kickoff documentation is deliberately non-destructive. No production database, schema, auth or quota code is changed until the migration shape and entitlement ownership are verified.

Next code slice:
1. Add school foundation Prisma models in `max_backend`: School, SchoolMembership, SchoolInvitation, AcademicYear, Classroom, Subject, StudentProfile, TeacherProfile.
2. Add additive migration with foreign keys, unique constraints, and indexes.
3. Establish tenant scoping helpers and tests before routes.
4. Add an entitlement resolver for student storage/AI limits, then update Cloud quota resolution only after the existing subscription source is confirmed.
5. Add school API routes and tests.
6. Add assignment models and teacher-configurable AI assistance policy in a subsequent slice.

## Proposed initial data model

- School: id, name, slug, status, deploymentMode, settings, createdAt, updatedAt.
- SchoolMembership: id, schoolId, authSubject, role, status, createdAt, updatedAt. Unique school + auth subject. Membership role is independent of MAX Auth subscription tier.
- SchoolInvitation: id, schoolId, email, intendedRole, tokenHash, expiresAt, acceptedAt, invitedBySubject, status, timestamps. Store only hashed invite tokens.
- AcademicYear: id, schoolId, name, startDate, endDate, status.
- Classroom: id, schoolId, academicYearId, name, gradeLevel, section, timestamps.
- Subject: id, schoolId, code, name, gradeLevel, timestamps.
- ClassroomSubject: classroomId, subjectId, teacher membership reference, timestamps.
- StudentProfile: id, schoolId, membershipId, studentNumber (nullable, unique within school), classroomId (nullable), profile fields kept minimal.
- TeacherProfile: id, schoolId, membershipId, staffNumber (nullable, unique within school), profile fields kept minimal.

The actual schema should prefer stable auth-subject identifiers aligned with the existing EcosystemUser.authSubject model and avoid creating cross-database foreign keys to MAX Auth.

## Tenant-security requirements

- Every school-owned query must include the schoolId derived from the authenticated membership, not a client-supplied unchecked tenant identifier.
- Validate role and membership status for every request.
- No school may read another school's records.
- Audit administrative actions.
- Parent/student permissions must be explicit and least-privilege.
- Never expose private MAX conversations to teachers or administrators.
- Student personal files must remain separate from school-managed material.
- Invitation tokens must be single-use, expiring and stored hashed.
- Account linking must verify the invitee's identity.

## Decisions still requiring repository-level verification

- Exact current MAX Auth subscription lookup and entitlement APIs.
- Backend Prisma schema migration strategy and deploy environments.
- MAX Cloud storage-provider capabilities for school-owned object prefixes/ownership.
- MAX Chat routing/UI pattern for adding a Study workspace.
- Current MAX notification API shape.
- Parent consent / minors' account flows and legal/privacy review.

## Rollout

1. Build foundation models and migration in a feature branch.
2. Add tenant authorization tests and membership/invitation services.
3. Implement school admin APIs.
4. Implement assignment delivery.
5. Integrate assignment-aware adaptive learning.
6. Add storage entitlements.
7. Pilot with one school; do not enable broad production access until isolation and permissions tests pass.
