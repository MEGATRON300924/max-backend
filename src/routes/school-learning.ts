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
const id = z.string().uuid();

export function schoolLessonVisibilityFilter(role: string, membershipId: string, classroomId?: string): Prisma.SchoolLessonWhereInput {
  return {
    ...(classroomId ? { classroomId } : {}),
    ...(role === 'STUDENT' ? { status: 'PUBLISHED' } : {}),
    ...(role === 'TEACHER' ? { classroom: { teachingAssignments: { some: { teacherMembershipId: membershipId } } } } : {})
  };
}
const principal = (req: AuthenticatedRequest) => {
  if (!req.auth?.subject) throw new ApiError(401, 'AUTH_REQUIRED', 'A signed-in MAX account is required');
  return req.auth;
};
async function activeSchool(schoolId: string) {
  const school = await prisma.school.findFirst({ where: { id: schoolId, status: 'ACTIVE' }, select: { id: true } });
  if (!school) throw new ApiError(404, 'SCHOOL_NOT_FOUND', 'This school is unavailable');
}
async function assignedTeacher(schoolId: string, classroomId: string, subjectId: string, membershipId: string) {
  const assignment = await prisma.schoolTeachingAssignment.findFirst({ where: { schoolId, classroomId, subjectId, teacherMembershipId: membershipId }, select: { id: true } });
  if (!assignment) throw new ApiError(403, 'TEACHING_ASSIGNMENT_REQUIRED', 'You are not assigned to teach this classroom and subject');
}
async function classroomForStudent(schoolId: string, membershipId: string) {
  const profile = await prisma.studentProfile.findFirst({ where: { membershipId, membership: { schoolId, status: 'ACTIVE', role: 'STUDENT' } }, select: { classroomId: true } });
  if (!profile?.classroomId) throw new ApiError(403, 'STUDENT_CLASSROOM_REQUIRED', 'You are not enrolled in an active classroom');
  return profile.classroomId;
}

router.post('/:schoolId/teaching-assignments', async (req: AuthenticatedRequest, res, next) => {
  try {
    const schoolId = id.parse(req.params.schoolId);
    const auth = principal(req);
    await requireSchoolMembership(schoolId, auth.subject, ['OWNER', 'ADMIN']);
    await activeSchool(schoolId);
    const input = z.object({ classroomId: id, subjectId: id, teacherMembershipId: id }).strict().parse(req.body);
    const [classroom, subject, teacher] = await Promise.all([
      prisma.classroom.findFirst({ where: { id: input.classroomId, schoolId }, select: { id: true } }),
      prisma.subject.findFirst({ where: { id: input.subjectId, schoolId }, select: { id: true } }),
      prisma.schoolMembership.findFirst({ where: { id: input.teacherMembershipId, schoolId, role: 'TEACHER', status: 'ACTIVE' }, select: { id: true } })
    ]);
    if (!classroom || !subject || !teacher) throw new ApiError(400, 'TEACHING_ASSIGNMENT_INVALID', 'Classroom, subject and active teacher must all belong to this school');
    const assignment = await prisma.schoolTeachingAssignment.upsert({
      where: { schoolId_classroomId_subjectId_teacherMembershipId: { schoolId, classroomId: input.classroomId, subjectId: input.subjectId, teacherMembershipId: input.teacherMembershipId } },
      create: { schoolId, ...input }, update: {}
    });
    res.status(201).json({ data: assignment });
  } catch (error) { next(error); }
});

router.post('/:schoolId/lessons', async (req: AuthenticatedRequest, res, next) => {
  try {
    const schoolId = id.parse(req.params.schoolId);
    const auth = principal(req);
    const membership = await requireSchoolMembership(schoolId, auth.subject, ['OWNER', 'ADMIN', 'TEACHER']);
    await activeSchool(schoolId);
    const input = z.object({
      classroomId: id, subjectId: id, title: z.string().trim().min(2).max(200),
      summary: z.string().trim().max(1000).optional(), content: z.string().trim().min(1).max(50000)
    }).strict().parse(req.body);
    const [classroom, subject] = await Promise.all([
      prisma.classroom.findFirst({ where: { id: input.classroomId, schoolId }, select: { id: true } }),
      prisma.subject.findFirst({ where: { id: input.subjectId, schoolId }, select: { id: true } })
    ]);
    if (!classroom || !subject) throw new ApiError(400, 'LESSON_SCOPE_INVALID', 'Classroom and subject must belong to this school');
    if (membership.role === 'TEACHER') await assignedTeacher(schoolId, input.classroomId, input.subjectId, membership.id);
    const lesson = await prisma.schoolLesson.create({ data: { schoolId, classroomId: input.classroomId, subjectId: input.subjectId, authorMembershipId: membership.id, title: input.title, summary: input.summary, content: input.content } });
    res.status(201).json({ data: lesson });
  } catch (error) { next(error); }
});

router.get('/:schoolId/lessons', async (req: AuthenticatedRequest, res, next) => {
  try {
    const schoolId = id.parse(req.params.schoolId);
    const auth = principal(req);
    const membership = await requireSchoolMembership(schoolId, auth.subject, ['OWNER', 'ADMIN', 'TEACHER', 'STUDENT']);
    await activeSchool(schoolId);
    const classroomId = membership.role === 'STUDENT' ? await classroomForStudent(schoolId, membership.id) : (req.query.classroomId ? id.parse(req.query.classroomId) : undefined);
    if (classroomId && !await prisma.classroom.findFirst({ where: { id: classroomId, schoolId }, select: { id: true } })) throw new ApiError(404, 'CLASSROOM_NOT_FOUND', 'This classroom is unavailable');
    const lessons = await prisma.schoolLesson.findMany({
      where: { schoolId, ...schoolLessonVisibilityFilter(membership.role, membership.id, classroomId) },
      orderBy: { updatedAt: 'desc' }, take: 100,
      include: { materials: true, subject: { select: { id: true, name: true } }, classroom: { select: { id: true, name: true } } }
    });
    res.json({ data: lessons });
  } catch (error) { next(error); }
});

router.post('/:schoolId/lessons/:lessonId/publish', async (req: AuthenticatedRequest, res, next) => {
  try {
    const schoolId = id.parse(req.params.schoolId);
    const lessonId = id.parse(req.params.lessonId);
    const auth = principal(req);
    const membership = await requireSchoolMembership(schoolId, auth.subject, ['OWNER', 'ADMIN', 'TEACHER']);
    await activeSchool(schoolId);
    const lesson = await prisma.schoolLesson.findFirst({ where: { id: lessonId, schoolId }, select: { id: true, status: true, authorMembershipId: true, classroomId: true, subjectId: true } });
    if (!lesson) throw new ApiError(404, 'LESSON_NOT_FOUND', 'This lesson is unavailable');
    if (lesson.status !== 'DRAFT') throw new ApiError(409, 'LESSON_NOT_DRAFT', 'Only draft lessons can be published');
    if (membership.role === 'TEACHER') {
      if (lesson.authorMembershipId !== membership.id) throw new ApiError(403, 'LESSON_AUTHOR_REQUIRED', 'Only the lesson author can publish this draft');
      await assignedTeacher(schoolId, lesson.classroomId, lesson.subjectId, membership.id);
    }
    const published = await prisma.schoolLesson.update({ where: { id: lessonId }, data: { status: 'PUBLISHED', publishedAt: new Date() }, include: { materials: true } });
    const user = await resolveEcosystemUser(auth);
    await recordAuditEvent({ userId: user.id, correlationId: req.header('x-correlation-id') || undefined, eventType: 'school.learning', action: 'lesson.published', resourceType: 'school_lesson', resourceId: lessonId, status: 'success', metadata: { schoolId, classroomId: lesson.classroomId, subjectId: lesson.subjectId } });
    res.json({ data: published });
  } catch (error) { next(error); }
});

router.post('/:schoolId/lessons/:lessonId/materials', async (req: AuthenticatedRequest, res, next) => {
  try {
    const schoolId = id.parse(req.params.schoolId);
    const lessonId = id.parse(req.params.lessonId);
    const auth = principal(req);
    const membership = await requireSchoolMembership(schoolId, auth.subject, ['OWNER', 'ADMIN', 'TEACHER']);
    await activeSchool(schoolId);
    const input = z.discriminatedUnion('type', [
      z.object({ type: z.literal('TEXT'), title: z.string().trim().min(1).max(200), textContent: z.string().trim().min(1).max(30000) }).strict(),
      z.object({ type: z.literal('LINK'), title: z.string().trim().min(1).max(200), externalUrl: z.string().url().max(2000).refine(value => value.startsWith('https://'), 'Only HTTPS links are accepted') }).strict()
    ]).parse(req.body);
    const lesson = await prisma.schoolLesson.findFirst({ where: { id: lessonId, schoolId }, select: { id: true, classroomId: true, subjectId: true, authorMembershipId: true, status: true } });
    if (!lesson) throw new ApiError(404, 'LESSON_NOT_FOUND', 'This lesson is unavailable');
    if (lesson.status !== 'DRAFT') throw new ApiError(409, 'PUBLISHED_LESSON_IMMUTABLE', 'Materials cannot be changed after a lesson is published');
    if (membership.role === 'TEACHER') {
      if (lesson.authorMembershipId !== membership.id) throw new ApiError(403, 'LESSON_AUTHOR_REQUIRED', 'Only the lesson author can add materials');
      await assignedTeacher(schoolId, lesson.classroomId, lesson.subjectId, membership.id);
    }
    const material = await prisma.schoolLearningMaterial.create({ data: {
      schoolId, classroomId: lesson.classroomId, lessonId, authorMembershipId: membership.id,
      type: input.type, title: input.title,
      ...(input.type === 'TEXT' ? { textContent: input.textContent } : { externalUrl: input.externalUrl })
    } });
    res.status(201).json({ data: material });
  } catch (error) { next(error); }
});

export const schoolLearningRouter = router;
