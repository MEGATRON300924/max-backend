# MAX School API

These endpoints extend the merged MAX Education foundation in MAX Backend. All endpoints require a valid MAX Auth bearer token and are mounted under `/api/v1/schools`.

## School membership

- `GET /` — list the authenticated account's active school memberships.
- `POST /` — create a school; the authenticated account becomes its OWNER.
- `GET /:schoolId` — read a school the account actively belongs to.
- `GET /:schoolId/members` — OWNER/ADMIN only; list active members and their school profiles.

## Invitations

- `POST /:schoolId/invitations` — OWNER/ADMIN can invite ADMIN, TEACHER, STUDENT, STAFF or PARENT; TEACHER can invite STUDENT only.
  - Body: `{ "email": "student@example.com", "role": "STUDENT" }`
  - The response includes a one-time raw `token` for secure sharing. Only its SHA-256 digest is stored.
  - Invitations expire after seven days. A new invitation for the same email revokes any older pending invitation.
- `POST /invitations/accept` — accept using `{ "token": "..." }`. The signed-in MAX account email must match the invitation email. A Student or Teacher profile is provisioned automatically.

The API currently returns a shareable token; delivery through MAX notifications/email is a separate integration and is not claimed to be active.

## Academic structure

- `POST /:schoolId/academic-years` — OWNER/ADMIN create an academic year.
  - Body: `{ "name": "2026/2027", "startDate": "2026-09-01", "endDate": "2027-07-31" }`
- `GET /:schoolId/classrooms` — OWNER/ADMIN/TEACHER can list school classrooms; STUDENT sees only their enrolled classroom.
- `POST /:schoolId/classrooms` — OWNER/ADMIN/TEACHER create a classroom.
- `POST /:schoolId/subjects` — OWNER/ADMIN/TEACHER create a subject.
- `POST /:schoolId/classrooms/:classroomId/subjects` — link a school subject to a classroom and optionally assign a teacher membership by authenticated subject.
- `PUT /:schoolId/classrooms/:classroomId/students/:membershipId` — OWNER/ADMIN/TEACHER enrol an active student in a classroom.

## Security boundaries

- The school role is always read from the active membership associated with the verified MAX Auth principal; client-supplied roles are never trusted.
- All classroom and subject lookups are scoped to the school in the URL.
- Invitation tokens are single-use, expire, and are stored as hashes.
- Parent classroom access is intentionally not exposed until explicit parent-to-student linking and permissions are implemented.
- This API does not yet include assignment publishing, document extraction, grading, student group projects, or teacher dashboards. Those are subsequent implementation slices.


## Teaching, lessons and learning materials

All endpoints below are mounted under `/api/v1/schools` and require an active school membership.

- `POST /:schoolId/teaching-assignments` — OWNER/ADMIN assign an active TEACHER membership to a classroom + subject pair. Body: `{ "classroomId": "...", "subjectId": "...", "teacherMembershipId": "..." }`. All three records are verified against the same school.
- `POST /:schoolId/lessons` — OWNER/ADMIN/TEACHER create a draft lesson. Teachers must have an explicit teaching assignment for that classroom and subject. Body: `{ "classroomId": "...", "subjectId": "...", "title": "...", "summary": "...", "content": "..." }`.
- `GET /:schoolId/lessons?classroomId=...` — school staff can list lessons; STUDENT membership is restricted to its enrolled classroom and PUBLISHED lessons only.
- `POST /:schoolId/lessons/:lessonId/publish` — authoring teacher or OWNER/ADMIN publishes a draft. Publishing is audited. Published lessons are immutable in this initial slice.
- `POST /:schoolId/lessons/:lessonId/materials` — add TEXT or HTTPS LINK material to a draft lesson. Material changes are blocked after publication.

File uploads are intentionally not enabled in this slice: school materials must not accept arbitrary URLs, personal MAX Cloud file IDs, or unverified storage objects. A later slice will integrate an explicit school-owned MAX Cloud object workflow.


## Assignments, submissions and marking

All endpoints require an active membership and are mounted under `/api/v1/schools`.

- `POST /:schoolId/assignments` — OWNER/ADMIN/TEACHER create a draft assignment. Body: `{ "classroomId": "...", "subjectId": "...", "title": "...", "instructions": "...", "dueAt": "2026-12-20T12:00:00.000Z", "maxScore": 100 }`. Teachers must have an explicit teaching assignment for the exact classroom + subject.
- `GET /:schoolId/assignments?classroomId=...` — staff list assignments within their access; STUDENT sees only PUBLISHED assignments for their enrolled classroom; TEACHER sees only assigned classroom/subject pairs.
- `POST /:schoolId/assignments/:assignmentId/publish` — authoring teacher or OWNER/ADMIN publishes a draft.
- `PUT /:schoolId/assignments/:assignmentId/submission` — STUDENT saves or revises their own draft/returned response. Body: `{ "answerText": "..." }`.
- `POST /:schoolId/assignments/:assignmentId/submit` — STUDENT submits their saved response. A submitted response is locked until the teacher returns it.
- `GET /:schoolId/my-submissions` — STUDENT reads only their own submissions and feedback.
- `GET /:schoolId/assignments/:assignmentId/submissions` — OWNER/ADMIN or the teacher assigned to that exact classroom + subject can inspect submissions.
- `PATCH /:schoolId/submissions/:submissionId/grade` — OWNER/ADMIN or assigned teacher marks or returns submitted work. Body: `{ "score": 85, "feedback": "Good work", "returnToStudent": false }`. A score cannot exceed the assignment maximum. Set `returnToStudent: true` to request revisions without assigning a grade.

One submission record is maintained per student per assignment. Submission timestamps are retained for deadline review; this slice accepts late submissions and does not silently reject work after the due date. Attachments and MAX Cloud upload integration are deferred until school-owned file authorization is available.


## Class announcements and school notifications

All routes are mounted under `/api/v1/schools` and require a valid MAX Auth bearer token plus an active membership in the school.

- `POST /:schoolId/announcements` — OWNER/ADMIN create school-wide or classroom announcement drafts; TEACHER can create drafts only for a classroom to which they have an explicit teaching assignment. Body: `{ "title": "Exam timetable", "content": "The timetable is available...", "audience": "CLASSROOM", "classroomId": "uuid" }`. Use `audience: "SCHOOL"` and omit classroomId for a school-wide announcement.
- `GET /:schoolId/announcements` — list published announcements visible to the caller. STUDENT sees school-wide announcements and announcements for their enrolled classroom only. TEACHER sees school-wide announcements and those for classrooms where they have an explicit teaching assignment. OWNER/ADMIN/STAFF can view all published announcements in their school.
- `PUT /:schoolId/announcements/:announcementId` — author can edit a draft; OWNER/ADMIN can edit any draft. Published and archived announcements are immutable.
- `POST /:schoolId/announcements/:announcementId/publish` — authoring TEACHER or OWNER/ADMIN publishes a draft. A notification is created for each eligible active school member in the same transaction. Classroom notifications target enrolled students, assigned teachers, and school OWNER/ADMIN memberships. School-wide notifications target active OWNER/ADMIN/TEACHER/STUDENT/STAFF memberships; PARENT is excluded until guardian-to-student linking is implemented.
- `POST /:schoolId/announcements/:announcementId/archive` — authoring TEACHER or OWNER/ADMIN archives a published announcement.
- `GET /:schoolId/notifications` — return only the authenticated membership's notifications, newest first; supports `?unreadOnly=true`.
- `PATCH /:schoolId/notifications/:notificationId/read` — mark only the caller's notification as read.

Announcement creation is rate-limited per membership. Notification records are school-scoped and cannot be read or marked read by another member. Publishing and archiving are audited. This first notification slice creates in-app notifications for announcements; email, push delivery, assignment reminders and submission-feedback notifications are not yet implemented.


## Versioned quizzes and assessment attempts

All endpoints are mounted under `/api/v1/schools`. Quiz authoring is limited to OWNER/ADMIN and teachers with an explicit classroom + subject assignment. Students can access only the current published quiz version in their server-resolved classroom.

- `POST /:schoolId/quizzes` — create a quiz and its first draft version. Body: `{ "classroomId": "...", "subjectId": "...", "title": "...", "instructions": "...", "timeLimitSeconds": 1800 }`.
- `GET /:schoolId/quizzes` — list quizzes within the caller's school/classroom/teaching scope. Student responses include published questions and options but never correct-option IDs or expected answers.
- `POST /:schoolId/quizzes/:quizId/versions` — create a new draft version. Previously published versions and attempts remain unchanged.
- `POST /:schoolId/quizzes/:quizId/versions/:versionId/questions` — add a question to a draft version. MULTIPLE_CHOICE requires options and a correctOptionId; SHORT_ANSWER is manually reviewed. Question answer keys are stored server-side and are never included in student question payloads.
- `POST /:schoolId/quizzes/:quizId/versions/:versionId/publish` — publish a non-empty draft version and make it the current student-visible version. Previous current versions become SUPERSEDED and remain available for historical attempts.
- `POST /:schoolId/quizzes/:quizId/versions/:versionId/attempts` — a student starts one attempt for the current published version. A unique constraint prevents a second attempt on that version.
- `PUT /:schoolId/quiz-attempts/:attemptId/answers/:questionId` — save an answer while the attempt is in progress.
- `POST /:schoolId/quiz-attempts/:attemptId/submit` — submit and automatically grade MULTIPLE_CHOICE questions only. SHORT_ANSWER questions remain pending teacher review.
- `GET /:schoolId/my-quiz-attempts` — student reads only their own attempts, scores and feedback.
- `GET /:schoolId/quizzes/:quizId/versions/:versionId/attempts` — assigned teacher or OWNER/ADMIN reviews attempts; this staff response includes answer keys.
- `PATCH /:schoolId/quiz-attempts/:attemptId/answers/:questionId/review` — teacher/OWNER/ADMIN scores a SHORT_ANSWER response and may add feedback. Objective answers cannot be manually overridden through this endpoint.

Published versions are immutable. A changed quiz must be created as a new version. Automatic grading is intentionally limited to exact multiple-choice option matching; no AI grading is performed. The timeLimitSeconds value is enforced by the server when saving answers; after expiry, further answer edits are rejected and the student must submit to finalize the attempt. Automatic submission at expiry is not part of this initial slice.
