import { Router } from 'express';
import { z } from 'zod';
import type { Prisma } from '@prisma/client';
import { prisma } from '../lib/prisma.js';
import { requireAuth } from '../middleware/auth.js';
import { ApiError } from '../middleware/errors.js';
import type { AuthenticatedRequest } from '../types/auth.js';
import { requireSchoolMembership } from '../services/school-access.service.js';
import { resolveEcosystemUser } from '../services/user.service.js';
import { recordAuditEvent } from '../services/audit.service.js';

const router = Router();
router.use(requireAuth);
const uuid = z.string().uuid();
const optionsSchema = z.array(z.object({ id: z.string().trim().min(1).max(100), text: z.string().trim().min(1).max(1000) }).strict()).min(2).max(10);

export function gradeMultipleChoice(response: string | null | undefined, correctOptionId: string | null, points: number): number {
  return response !== null && response !== undefined && response === correctOptionId ? points : 0;
}
const cents = (value: number) => Math.round(value * 100);
const scoreFromCents = (value: number) => (value / 100).toFixed(2);

function principal(req: AuthenticatedRequest) {
  if (!req.auth?.subject) throw new ApiError(401, 'AUTH_REQUIRED', 'A signed-in MAX account is required');
  return req.auth;
}
async function activeSchool(schoolId: string) {
  const school = await prisma.school.findFirst({ where: { id: schoolId, status: 'ACTIVE' }, select: { id: true } });
  if (!school) throw new ApiError(404, 'SCHOOL_NOT_FOUND', 'This school is unavailable');
}
async function studentClassroom(schoolId: string, membershipId: string) {
  const profile = await prisma.studentProfile.findFirst({ where: { membershipId, membership: { schoolId, role: 'STUDENT', status: 'ACTIVE' } }, select: { classroomId: true } });
  if (!profile?.classroomId) throw new ApiError(403, 'STUDENT_CLASSROOM_REQUIRED', 'You are not enrolled in an active classroom');
  return profile.classroomId;
}
async function teachingScope(schoolId: string, classroomId: string, subjectId: string, membershipId: string) {
  const row = await prisma.schoolTeachingAssignment.findFirst({ where: { schoolId, classroomId, subjectId, teacherMembershipId: membershipId }, select: { id: true } });
  if (!row) throw new ApiError(403, 'TEACHING_ASSIGNMENT_REQUIRED', 'You are not assigned to this classroom and subject');
}
async function audit(req: AuthenticatedRequest, action: string, resourceId: string, schoolId: string, metadata: Record<string, unknown> = {}) {
  const user = await resolveEcosystemUser(principal(req));
  await recordAuditEvent({ userId: user.id, correlationId: req.header('x-correlation-id') || undefined, eventType: 'school.quiz', action, resourceType: 'school_quiz', resourceId, status: 'success', metadata: { schoolId, ...metadata } });
}
router.post('/:schoolId/quizzes', async (req: AuthenticatedRequest, res, next) => {
  try {
    const schoolId = uuid.parse(req.params.schoolId);
    const membership = await requireSchoolMembership(schoolId, principal(req).subject, ['OWNER', 'ADMIN', 'TEACHER']);
    await activeSchool(schoolId);
    const input = z.object({ classroomId: uuid, subjectId: uuid, title: z.string().trim().min(2).max(200), instructions: z.string().trim().max(2000).optional(), timeLimitSeconds: z.number().int().min(30).max(86400).optional() }).strict().parse(req.body);
    const [classroom, subject] = await Promise.all([
      prisma.classroom.findFirst({ where: { id: input.classroomId, schoolId }, select: { id: true } }),
      prisma.subject.findFirst({ where: { id: input.subjectId, schoolId }, select: { id: true } })
    ]);
    if (!classroom || !subject) throw new ApiError(400, 'QUIZ_SCOPE_INVALID', 'Classroom and subject must belong to this school');
    if (membership.role === 'TEACHER') await teachingScope(schoolId, input.classroomId, input.subjectId, membership.id);
    const quiz = await prisma.schoolQuiz.create({ data: {
      schoolId, classroomId: input.classroomId, subjectId: input.subjectId, authorMembershipId: membership.id, title: input.title,
      versions: { create: { versionNumber: 1, instructions: input.instructions, timeLimitSeconds: input.timeLimitSeconds } }
    }, include: { versions: true } });
    res.status(201).json({ data: quiz });
  } catch (error) { next(error); }
});

router.get('/:schoolId/quizzes', async (req: AuthenticatedRequest, res, next) => {
  try {
    const schoolId = uuid.parse(req.params.schoolId), membership = await requireSchoolMembership(schoolId, principal(req).subject, ['OWNER', 'ADMIN', 'TEACHER', 'STUDENT']);
    await activeSchool(schoolId);
    let where: Prisma.SchoolQuizWhereInput = { schoolId, status: { in: ['DRAFT', 'PUBLISHED'] } };
    if (membership.role === 'STUDENT') {
      const classroomId = await studentClassroom(schoolId, membership.id);
      where = { schoolId, classroomId, status: 'PUBLISHED', versions: { some: { status: 'PUBLISHED', isCurrent: true } } };
    } else if (membership.role === 'TEACHER') {
      const scopes = await prisma.schoolTeachingAssignment.findMany({ where: { schoolId, teacherMembershipId: membership.id }, select: { classroomId: true, subjectId: true } });
      where = { ...where, OR: scopes.map(scope => ({ classroomId: scope.classroomId, subjectId: scope.subjectId })) };
    }
    const quizzes = await prisma.schoolQuiz.findMany({
      where, orderBy: { updatedAt: 'desc' }, take: 100,
      include: { classroom: { select: { id: true, name: true } }, subject: { select: { id: true, name: true } },
        versions: { where: membership.role === 'STUDENT' ? { status: 'PUBLISHED', isCurrent: true } : undefined,
          orderBy: { versionNumber: 'desc' }, take: 1,
          select: { id: true, versionNumber: true, status: true, isCurrent: true, instructions: true, timeLimitSeconds: true, publishedAt: true,
            questions: { orderBy: { position: 'asc' }, select: { id: true, position: true, type: true, prompt: true, options: true, points: true, correctOptionId: membership.role === 'STUDENT' ? false : true, expectedAnswer: membership.role === 'STUDENT' ? false : true } } } } }
    });
    res.json({ data: quizzes });
  } catch (error) { next(error); }
});

router.post('/:schoolId/quizzes/:quizId/versions', async (req: AuthenticatedRequest, res, next) => {
  try {
    const schoolId = uuid.parse(req.params.schoolId), quizId = uuid.parse(req.params.quizId);
    const membership = await requireSchoolMembership(schoolId, principal(req).subject, ['OWNER', 'ADMIN', 'TEACHER']);
    await activeSchool(schoolId);
    const quiz = await prisma.schoolQuiz.findFirst({ where: { id: quizId, schoolId }, select: { id: true, authorMembershipId: true, classroomId: true, subjectId: true, status: true } });
    if (!quiz) throw new ApiError(404, 'QUIZ_NOT_FOUND', 'This quiz is unavailable');
    if (membership.role === 'TEACHER') {
      if (quiz.authorMembershipId !== membership.id) throw new ApiError(403, 'QUIZ_AUTHOR_REQUIRED', 'Only the quiz author can create a new version');
      await teachingScope(schoolId, quiz.classroomId, quiz.subjectId, membership.id);
    }
    if (quiz.status === 'ARCHIVED') throw new ApiError(409, 'QUIZ_ARCHIVED', 'Archived quizzes cannot be revised');
    const input = z.object({ instructions: z.string().trim().max(2000).optional(), timeLimitSeconds: z.number().int().min(30).max(86400).optional() }).strict().parse(req.body);
    const latest = await prisma.schoolQuizVersion.findFirst({ where: { quizId }, orderBy: { versionNumber: 'desc' }, select: { versionNumber: true } });
    const version = await prisma.schoolQuizVersion.create({ data: { quizId, versionNumber: (latest?.versionNumber ?? 0) + 1, ...input } });
    res.status(201).json({ data: version });
  } catch (error) { next(error); }
});

router.post('/:schoolId/quizzes/:quizId/versions/:versionId/questions', async (req: AuthenticatedRequest, res, next) => {
  try {
    const schoolId = uuid.parse(req.params.schoolId), quizId = uuid.parse(req.params.quizId), versionId = uuid.parse(req.params.versionId);
    const membership = await requireSchoolMembership(schoolId, principal(req).subject, ['OWNER', 'ADMIN', 'TEACHER']);
    await activeSchool(schoolId);
    const quiz = await prisma.schoolQuiz.findFirst({ where: { id: quizId, schoolId }, select: { id: true, authorMembershipId: true, classroomId: true, subjectId: true } });
    if (!quiz) throw new ApiError(404, 'QUIZ_NOT_FOUND', 'This quiz is unavailable');
    if (membership.role === 'TEACHER') {
      if (quiz.authorMembershipId !== membership.id) throw new ApiError(403, 'QUIZ_AUTHOR_REQUIRED', 'Only the quiz author can edit questions');
      await teachingScope(schoolId, quiz.classroomId, quiz.subjectId, membership.id);
    }
    const version = await prisma.schoolQuizVersion.findFirst({ where: { id: versionId, quizId, status: 'DRAFT' }, select: { id: true } });
    if (!version) throw new ApiError(409, 'QUIZ_VERSION_LOCKED', 'Questions can only be added to a draft version');
    const input = z.object({
      position: z.number().int().positive(), type: z.enum(['MULTIPLE_CHOICE', 'SHORT_ANSWER']),
      prompt: z.string().trim().min(1).max(5000), points: z.number().finite().positive().max(999999),
      options: optionsSchema.optional(), correctOptionId: z.string().trim().min(1).max(100).optional(),
      expectedAnswer: z.string().trim().max(5000).optional()
    }).strict().superRefine((v, ctx) => {
      if (v.type === 'MULTIPLE_CHOICE') {
        if (!v.options || !v.correctOptionId || !v.options.some(o => o.id === v.correctOptionId)) ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Multiple-choice questions require options and a valid correctOptionId' });
        if (v.options && new Set(v.options.map(o => o.id)).size !== v.options.length) ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Option IDs must be unique' });
      }
      if (v.type === 'SHORT_ANSWER' && v.options) ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Short-answer questions cannot have options' });
    }).parse(req.body);
    const question = await prisma.schoolQuizQuestion.create({ data: {
      versionId, position: input.position, type: input.type, prompt: input.prompt, points: String(input.points),
      options: input.options as Prisma.InputJsonValue | undefined,
      correctOptionId: input.correctOptionId, expectedAnswer: input.expectedAnswer
    } });
    res.status(201).json({ data: question });
  } catch (error) { next(error); }
});

router.post('/:schoolId/quizzes/:quizId/versions/:versionId/publish', async (req: AuthenticatedRequest, res, next) => {
  try {
    const schoolId = uuid.parse(req.params.schoolId), quizId = uuid.parse(req.params.quizId), versionId = uuid.parse(req.params.versionId);
    const membership = await requireSchoolMembership(schoolId, principal(req).subject, ['OWNER', 'ADMIN', 'TEACHER']);
    await activeSchool(schoolId);
    const quiz = await prisma.schoolQuiz.findFirst({ where: { id: quizId, schoolId }, select: { id: true, authorMembershipId: true, classroomId: true, subjectId: true } });
    if (!quiz) throw new ApiError(404, 'QUIZ_NOT_FOUND', 'This quiz is unavailable');
    if (membership.role === 'TEACHER') {
      if (quiz.authorMembershipId !== membership.id) throw new ApiError(403, 'QUIZ_AUTHOR_REQUIRED', 'Only the quiz author can publish this version');
      await teachingScope(schoolId, quiz.classroomId, quiz.subjectId, membership.id);
    }
    const version = await prisma.schoolQuizVersion.findFirst({ where: { id: versionId, quizId, status: 'DRAFT' }, include: { questions: true } });
    if (!version) throw new ApiError(409, 'QUIZ_VERSION_LOCKED', 'Only draft versions can be published');
    if (!version.questions.length) throw new ApiError(400, 'QUIZ_EMPTY', 'Add at least one question before publishing');
    const published = await prisma.$transaction(async tx => {
      await tx.schoolQuizVersion.updateMany({ where: { quizId, isCurrent: true }, data: { isCurrent: false, status: 'SUPERSEDED' } });
      const current = await tx.schoolQuizVersion.update({ where: { id: versionId }, data: { status: 'PUBLISHED', isCurrent: true, publishedAt: new Date() } });
      await tx.schoolQuiz.update({ where: { id: quizId }, data: { status: 'PUBLISHED' } });
      return current;
    });
    await audit(req, 'quiz.version.published', quizId, schoolId, { versionId, versionNumber: version.versionNumber });
    res.json({ data: published });
  } catch (error) { next(error); }
});

router.post('/:schoolId/quizzes/:quizId/versions/:versionId/attempts', async (req: AuthenticatedRequest, res, next) => {
  try {
    const schoolId = uuid.parse(req.params.schoolId), quizId = uuid.parse(req.params.quizId), versionId = uuid.parse(req.params.versionId);
    const membership = await requireSchoolMembership(schoolId, principal(req).subject, ['STUDENT']);
    await activeSchool(schoolId);
    const classroomId = await studentClassroom(schoolId, membership.id);
    const version = await prisma.schoolQuizVersion.findFirst({
      where: { id: versionId, quizId, status: 'PUBLISHED', isCurrent: true, quiz: { schoolId, classroomId, status: 'PUBLISHED' } },
      include: { questions: { select: { id: true, position: true, type: true, prompt: true, options: true, points: true } } }
    });
    if (!version) throw new ApiError(404, 'QUIZ_NOT_AVAILABLE', 'This published quiz is unavailable');
    if (!version.questions.length) throw new ApiError(409, 'QUIZ_EMPTY', 'This quiz has no questions');
    const maxScore = version.questions.reduce((sum, q) => sum + Number(q.points), 0);
    try {
      const attempt = await prisma.schoolQuizAttempt.create({ data: { versionId, studentMembershipId: membership.id, maxScore: String(maxScore) } });
      res.status(201).json({ data: { ...attempt, questions: version.questions } });
    } catch (error) {
      if (error && typeof error === 'object' && 'code' in error && error.code === 'P2002') throw new ApiError(409, 'QUIZ_ATTEMPT_EXISTS', 'You have already attempted this quiz version');
      throw error;
    }
  } catch (error) { next(error); }
});

router.put('/:schoolId/quiz-attempts/:attemptId/answers/:questionId', async (req: AuthenticatedRequest, res, next) => {
  try {
    const schoolId = uuid.parse(req.params.schoolId), attemptId = uuid.parse(req.params.attemptId), questionId = uuid.parse(req.params.questionId);
    const membership = await requireSchoolMembership(schoolId, principal(req).subject, ['STUDENT']);
    await activeSchool(schoolId);
    const attempt = await prisma.schoolQuizAttempt.findFirst({ where: { id: attemptId, studentMembershipId: membership.id, version: { quiz: { schoolId } } }, select: { id: true, status: true, versionId: true, startedAt: true, version: { select: { timeLimitSeconds: true } } } });
    if (!attempt) throw new ApiError(404, 'QUIZ_ATTEMPT_NOT_FOUND', 'This attempt is unavailable');
    if (attempt.status !== 'IN_PROGRESS') throw new ApiError(409, 'QUIZ_ATTEMPT_LOCKED', 'Submitted quiz attempts cannot be changed');
    if (attempt.version.timeLimitSeconds && Date.now() > attempt.startedAt.getTime() + attempt.version.timeLimitSeconds * 1000) throw new ApiError(409, 'QUIZ_TIME_EXPIRED', 'The quiz time limit has expired; submit your attempt to finalize it');
    const question = await prisma.schoolQuizQuestion.findFirst({ where: { id: questionId, versionId: attempt.versionId }, select: { id: true } });
    if (!question) throw new ApiError(404, 'QUIZ_QUESTION_NOT_FOUND', 'This question is unavailable');
    const input = z.object({ response: z.string().trim().max(5000) }).strict().parse(req.body);
    const answer = await prisma.schoolQuizAnswer.upsert({
      where: { attemptId_questionId: { attemptId, questionId } },
      create: { attemptId, questionId, response: input.response },
      update: { response: input.response }
    });
    res.json({ data: answer });
  } catch (error) { next(error); }
});

router.post('/:schoolId/quiz-attempts/:attemptId/submit', async (req: AuthenticatedRequest, res, next) => {
  try {
    const schoolId = uuid.parse(req.params.schoolId), attemptId = uuid.parse(req.params.attemptId);
    const membership = await requireSchoolMembership(schoolId, principal(req).subject, ['STUDENT']);
    await activeSchool(schoolId);
    const attempt = await prisma.schoolQuizAttempt.findFirst({
      where: { id: attemptId, studentMembershipId: membership.id, version: { quiz: { schoolId } } },
      include: { version: { include: { questions: { include: { answers: { where: { attemptId } } } } } } }
    });
    if (!attempt) throw new ApiError(404, 'QUIZ_ATTEMPT_NOT_FOUND', 'This attempt is unavailable');
    if (attempt.status !== 'IN_PROGRESS') throw new ApiError(409, 'QUIZ_ATTEMPT_LOCKED', 'This attempt has already been submitted');
    let objectiveScoreCents = 0, hasSubjective = false;
    const submittedAt = new Date();
    const saved = await prisma.$transaction(async tx => {
      for (const q of attempt.version.questions) {
        const existing = q.answers[0];
        if (q.type === 'MULTIPLE_CHOICE') {
          const score = gradeMultipleChoice(existing?.response, q.correctOptionId, Number(q.points));
          objectiveScoreCents += cents(score);
          await tx.schoolQuizAnswer.upsert({
            where: { attemptId_questionId: { attemptId, questionId: q.id } },
            create: { attemptId, questionId: q.id, response: existing?.response ?? null, awardedScore: scoreFromCents(cents(score)) },
            update: { awardedScore: scoreFromCents(cents(score)) }
          });
        } else {
          hasSubjective = true;
          if (!existing) await tx.schoolQuizAnswer.create({ data: { attemptId, questionId: q.id } });
        }
      }
      const status = hasSubjective ? 'SUBMITTED' : 'GRADED';
      return tx.schoolQuizAttempt.update({ where: { id: attemptId }, data: { status, submittedAt, score: scoreFromCents(objectiveScoreCents), gradedAt: hasSubjective ? null : submittedAt } });
    });
    const status = hasSubjective ? 'SUBMITTED' : 'GRADED';
    await audit(req, 'quiz.attempt.submitted', attempt.version.quizId, schoolId, { attemptId, status, objectiveScore: scoreFromCents(objectiveScoreCents) });
    res.json({ data: saved });
  } catch (error) { next(error); }
});

router.get('/:schoolId/my-quiz-attempts', async (req: AuthenticatedRequest, res, next) => {
  try {
    const schoolId = uuid.parse(req.params.schoolId), membership = await requireSchoolMembership(schoolId, principal(req).subject, ['STUDENT']);
    await activeSchool(schoolId);
    const attempts = await prisma.schoolQuizAttempt.findMany({
      where: { studentMembershipId: membership.id, version: { quiz: { schoolId } } },
      orderBy: { startedAt: 'desc' }, take: 100,
      include: { version: { select: { versionNumber: true, quiz: { select: { id: true, title: true } } } },
        answers: { select: { id: true, questionId: true, response: true, awardedScore: true, feedback: true } } }
    });
    res.json({ data: attempts });
  } catch (error) { next(error); }
});

router.get('/:schoolId/quizzes/:quizId/versions/:versionId/attempts', async (req: AuthenticatedRequest, res, next) => {
  try {
    const schoolId = uuid.parse(req.params.schoolId), quizId = uuid.parse(req.params.quizId), versionId = uuid.parse(req.params.versionId);
    const membership = await requireSchoolMembership(schoolId, principal(req).subject, ['OWNER', 'ADMIN', 'TEACHER']);
    await activeSchool(schoolId);
    const quiz = await prisma.schoolQuiz.findFirst({ where: { id: quizId, schoolId }, select: { id: true, classroomId: true, subjectId: true } });
    if (!quiz) throw new ApiError(404, 'QUIZ_NOT_FOUND', 'This quiz is unavailable');
    if (membership.role === 'TEACHER') await teachingScope(schoolId, quiz.classroomId, quiz.subjectId, membership.id);
    const attempts = await prisma.schoolQuizAttempt.findMany({
      where: { versionId, version: { quizId } }, orderBy: { submittedAt: 'asc' }, take: 200,
      include: { student: { select: { id: true, user: { select: { displayName: true, username: true } } } },
        answers: { include: { question: { select: { id: true, position: true, type: true, prompt: true, points: true, correctOptionId: true, expectedAnswer: true } } } } }
    });
    res.json({ data: attempts });
  } catch (error) { next(error); }
});

router.patch('/:schoolId/quiz-attempts/:attemptId/answers/:questionId/review', async (req: AuthenticatedRequest, res, next) => {
  try {
    const schoolId = uuid.parse(req.params.schoolId), attemptId = uuid.parse(req.params.attemptId), questionId = uuid.parse(req.params.questionId);
    const membership = await requireSchoolMembership(schoolId, principal(req).subject, ['OWNER', 'ADMIN', 'TEACHER']);
    await activeSchool(schoolId);
    const input = z.object({ awardedScore: z.number().finite().min(0).max(999999), feedback: z.string().trim().max(2000).optional() }).strict().parse(req.body);
    const answer = await prisma.schoolQuizAnswer.findFirst({
      where: { attemptId, questionId, attempt: { version: { quiz: { schoolId } } } },
      include: {
        question: { select: { type: true, points: true } },
        attempt: { include: { version: { include: { quiz: { select: { id: true, classroomId: true, subjectId: true } } } } } }
      }
    });
    if (!answer) throw new ApiError(404, 'QUIZ_ANSWER_NOT_FOUND', 'This answer is unavailable');
    if (answer.question.type !== 'SHORT_ANSWER') throw new ApiError(400, 'OBJECTIVE_REVIEW_NOT_ALLOWED', 'Multiple-choice answers are graded automatically');
    if (answer.attempt.status !== 'SUBMITTED') throw new ApiError(409, 'QUIZ_ATTEMPT_NOT_REVIEWABLE', 'Only submitted attempts can be reviewed');
    if (input.awardedScore > Number(answer.question.points)) throw new ApiError(400, 'SCORE_EXCEEDS_QUESTION', 'The awarded score cannot exceed the question points');
    if (membership.role === 'TEACHER') await teachingScope(schoolId, answer.attempt.version.quiz.classroomId, answer.attempt.version.quiz.subjectId, membership.id);
    const saved = await prisma.$transaction(async tx => {
      const updated = await tx.schoolQuizAnswer.update({ where: { id: answer.id }, data: { awardedScore: String(input.awardedScore), feedback: input.feedback, reviewedByMembershipId: membership.id, reviewedAt: new Date() } });
      const answers = await tx.schoolQuizAnswer.findMany({ where: { attemptId }, select: { questionId: true, awardedScore: true } });
      const questions = await tx.schoolQuizQuestion.findMany({ where: { versionId: answer.attempt.versionId }, select: { id: true, type: true } });
      const allReviewed = questions.filter(q => q.type === 'SHORT_ANSWER').every(q => answers.some(a => a.questionId === q.id && a.awardedScore !== null));
      const total = answers.reduce((sum, a) => sum + cents(Number(a.awardedScore ?? 0)), 0);
      const attemptUpdate = await tx.schoolQuizAttempt.update({ where: { id: attemptId }, data: { score: scoreFromCents(total), ...(allReviewed ? { status: 'GRADED', gradedAt: new Date() } : {}) } });
      return { answer: updated, attempt: attemptUpdate };
    });
    await audit(req, 'quiz.answer.reviewed', answer.attempt.version.quiz.id, schoolId, { attemptId, questionId, awardedScore: input.awardedScore });
    res.json({ data: saved });
  } catch (error) { next(error); }
});

export const schoolQuizzesRouter = router;
