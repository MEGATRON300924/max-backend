# MAX Schools Teaching & Learning — Implementation Contract

Status: Approved implementation contract; first delivery slice
Date: 2026-12-12
Branch: feat/schools-teaching-learning-contracts

This document defines the additive API and data contract for teacher-led learning workflows. It does not change or close any existing pull request.

## Architecture boundaries

- MAX Auth remains the identity provider. All endpoints require the existing verified MAX Auth bearer principal.
- MAX Backend owns school-scoped academic records, content, assignments, submissions, quiz attempts and authorization.
- MAX Teachers is the teacher/admin client.
- MAX Chat is the student-facing client. Student UI changes are coordinated separately; this contract is the shared backend interface.
- MAX Cloud remains the file-storage provider. School-owned resources must be represented by backend-owned metadata and access checks; do not make a school resource a student's personal file.
- Do not expose private MAX conversations, memories or personal files to teachers or school administrators.

## Delivery order

1. Lessons and learning materials (teacher creates/drafts/publishes; enrolled students read published content).
2. Assignments and submissions (teacher publishes instructions and deadline; students submit; teacher reviews).
3. Quizzes and attempts (teacher authors questions; student attempts; deterministic grading only for objective question types).
4. Teacher feedback and class announcements.
5. Progress summaries based only on school learning records. No authoritative academic gradebook in this slice.

## Data model contract

All tables live in PostgreSQL schema `max_backend`, use UUID primary keys, created/updated timestamps, school-scoped indexes, and explicit foreign keys. Model names below are logical names; final Prisma naming must follow existing schema conventions.

### Lesson
- id, schoolId, classroomId, subjectId (nullable), title, summary (nullable), body (structured JSON/text), status DRAFT | PUBLISHED | ARCHIVED, publishedAt (nullable), createdByMembershipId, timestamps.
- A lesson belongs to one school and one classroom. classroomId and subjectId must be verified to belong to the same school.
- Only active OWNER/ADMIN/TEACHER memberships may create/update/publish. Students may read PUBLISHED lessons only when enrolled in the lesson's classroom.
- Teachers must only manage lessons in classrooms they are authorised to teach. Existing ClassroomSubject.teacherSubject is a legacy text field, not a trustworthy membership relation; add an explicit classroom-teacher assignment relation before enforcing per-teacher classroom scoping. Until then, school policy must be explicit and admin-controlled rather than trusting a client-supplied teacher ID.

### LearningMaterial
- id, schoolId, lessonId (nullable), classroomId, title, description (nullable), resourceType LINK | FILE | TEXT, externalUrl (nullable), cloudFileId (nullable), textContent (nullable), status DRAFT | PUBLISHED | ARCHIVED, createdByMembershipId, timestamps.
- Exactly one resource payload is valid for LINK, FILE or TEXT. Validate URLs; do not accept arbitrary storage URLs as proof of ownership.
- FILE resources reference a MAX Cloud file identifier and must be checked through a backend storage ownership/permission adapter before access or download URL issuance.
- Students can access only PUBLISHED resources in their active classroom.

### Assignment (next slice)
- id, schoolId, classroomId, subjectId (nullable), lessonId (nullable), title, instructions, opensAt, dueAt (nullable), status DRAFT | PUBLISHED | CLOSED | ARCHIVED, maxPoints (nullable), aiAssistancePolicy GUIDED_ONLY | EXPLANATIONS_ALLOWED | DISABLED, createdByMembershipId, publishedAt, timestamps.
- AI policy is metadata for MAX Chat integration; it must not silently be treated as an enforcement mechanism until the chat request pipeline consumes it.

### AssignmentSubmission (next slice)
- id, schoolId, assignmentId, studentMembershipId, textResponse (nullable), submittedAt, status SUBMITTED | RETURNED | REVIEWED, feedback (nullable), reviewedByMembershipId (nullable), reviewedAt (nullable), timestamps.
- Unique assignmentId + studentMembershipId unless a later version introduces explicit resubmission attempts.
- Submission and feedback access is limited to the student and authorised teaching staff for that classroom.
- Do not expose a student's submission to other students.

### Quiz and QuizAttempt (following slice)
- Quiz question definitions must be versioned on publish so edits cannot change the marking of an existing attempt.
- Objective answer keys remain server-side; never send correct answers in the student quiz payload before submission.
- Subjective questions require teacher review; no fabricated auto-grades.

## API contract

Base: `/api/v1/schools/:schoolId`. All responses use the existing `{ data: ... }` envelope and existing ApiError conventions.

### Lessons
- `GET /classrooms/:classroomId/lessons` — teacher sees authorised lessons; student sees PUBLISHED lessons for their enrolled classroom.
- `POST /classrooms/:classroomId/lessons` — teacher creates DRAFT.
- `GET /lessons/:lessonId` — scoped read; students only see PUBLISHED.
- `PATCH /lessons/:lessonId` — teacher edits DRAFT; published content changes require an explicit new version workflow.
- `POST /lessons/:lessonId/publish` — teacher publishes.
- `POST /lessons/:lessonId/archive` — teacher archives.

### Learning materials
- `GET /classrooms/:classroomId/materials`
- `POST /classrooms/:classroomId/materials`
- `PATCH /materials/:materialId`
- `POST /materials/:materialId/publish`
- `POST /materials/:materialId/archive`

### Assignment and submission (next slice)
- `GET/POST /classrooms/:classroomId/assignments`
- `GET/PATCH /assignments/:assignmentId`
- `POST /assignments/:assignmentId/publish`
- `POST /assignments/:assignmentId/submissions` (student)
- `GET /assignments/:assignmentId/submissions` (authorised teacher)
- `GET /submissions/:submissionId` (student owner or authorised teacher)
- `POST /submissions/:submissionId/review` (authorised teacher)

## Mandatory authorization rules

1. Resolve the principal from requireAuth; never accept authSubject, membershipId, role or schoolId as an authority claim from the request body.
2. Verify active school membership on every request and verify school status is ACTIVE.
3. Resolve classroom, subject, lesson, material, assignment and submission with schoolId in the same database query.
4. Students derive classroom access from their active StudentProfile; a client-supplied classroom ID is only a selector and must match that profile.
5. Teacher classroom scope must come from an explicit server-side classroom-teacher assignment or an admin-managed school policy. Do not trust the existing free-text teacherSubject.
6. Students can read only published materials and lessons, and can read/write only their own submissions and quiz attempts.
7. Publishing, archiving, grading/reviewing and permission changes must create audit events with actor membership and resource IDs, never sensitive content.
8. Use transactions for publish/review state transitions and unique constraints for duplicate submissions.
9. Validate request bodies with strict Zod schemas, reject unknown fields, cap text and list sizes, and rate-limit write endpoints.
10. No grade-sharing API or parent access is included. Academic records and guardian consent remain a separately gated project.

## Required tests before production

- Role matrix: OWNER, ADMIN, TEACHER, STUDENT, STAFF, PARENT.
- Cross-school IDOR attempts for every resource route.
- Student cannot read DRAFT/ARCHIVED content or another classroom's content.
- Student cannot create/publish teacher resources or review submissions.
- Teacher cannot access an unrelated school or unassigned classroom once assignment scoping is implemented.
- Invalid school/classroom/subject/lesson combinations are rejected.
- File access checks reject foreign or personal-only Cloud files.
- Duplicate submission race creates at most one active submission.
- Published content immutability/version behavior is tested.
- Audit records are written for publish/archive/review actions.
- Existing schools and collaboration tests remain green.

## First code PR acceptance criteria

The first implementation PR must add Lesson and LearningMaterial Prisma models, additive SQL migration, role-checked routes and route tests. It must not implement assignment grading, quizzes, notifications, gradebooks or storage access by accepting raw URLs. Update docs/education/API.md and plan.txt in that PR. Run Prisma format/validate, TypeScript typecheck and all tests before marking ready for review.
