import { Router, raw } from 'express';
import { z } from 'zod';
import type { Prisma } from '@prisma/client';
import { prisma } from '../lib/prisma.js';
import { requireAuth } from '../middleware/auth.js';
import { ApiError } from '../middleware/errors.js';
import type { AuthenticatedRequest } from '../types/auth.js';
import { requireSchoolMembership } from '../services/school-access.service.js';
import { resolveEcosystemUser } from '../services/user.service.js';
import { recordAuditEvent } from '../services/audit.service.js';
import { saveCloudFile, readSchoolAssignmentAttachmentFile, deleteCloudFile } from '../services/cloud.service.js';
import { maxAuthService } from '../services/max-auth.service.js';

const router = Router();
router.use(requireAuth);
const uuid = z.string().uuid();

type TeachingScope = { classroomId: string; subjectId: string };
export function schoolAssignmentVisibilityFilter(role: string, classroomId?: string, teachingScopes: TeachingScope[] = []): Prisma.SchoolAssignmentWhereInput {
  return {
    ...(classroomId ? { classroomId } : {}),
    ...(role === 'STUDENT' ? { status: 'PUBLISHED' } : {}),
    ...(role === 'TEACHER' ? { OR: teachingScopes.map(scope => ({ classroomId: scope.classroomId, subjectId: scope.subjectId })) } : {})
  };
}
const principal = (req: AuthenticatedRequest) => {
  if (!req.auth?.subject) throw new ApiError(401, 'AUTH_REQUIRED', 'A signed-in MAX account is required');
  return req.auth;
};
async function ensureActiveSchool(schoolId: string) {
  const school = await prisma.school.findFirst({ where: { id: schoolId, status: 'ACTIVE' }, select: { id: true } });
  if (!school) throw new ApiError(404, 'SCHOOL_NOT_FOUND', 'This school is unavailable');
}
async function studentClassroom(schoolId: string, membershipId: string) {
  const profile = await prisma.studentProfile.findFirst({
    where: { membershipId, membership: { schoolId, role: 'STUDENT', status: 'ACTIVE' } },
    select: { classroomId: true }
  });
  if (!profile?.classroomId) throw new ApiError(403, 'STUDENT_CLASSROOM_REQUIRED', 'You are not enrolled in an active classroom');
  return profile.classroomId;
}
async function ensureTeachingAssignment(schoolId: string, classroomId: string, subjectId: string, membershipId: string) {
  const assignment = await prisma.schoolTeachingAssignment.findFirst({
    where: { schoolId, classroomId, subjectId, teacherMembershipId: membershipId }, select: { id: true }
  });
  if (!assignment) throw new ApiError(403, 'TEACHING_ASSIGNMENT_REQUIRED', 'You are not assigned to this classroom and subject');
}
async function audit(req: AuthenticatedRequest, action: string, resourceId: string, schoolId: string, metadata: Record<string, unknown> = {}) {
  const user = await resolveEcosystemUser(principal(req));
  await recordAuditEvent({
    userId: user.id, correlationId: req.header('x-correlation-id') || undefined,
    eventType: 'school.assessment', action, resourceType: 'school_assignment',
    resourceId, status: 'success', metadata: { schoolId, ...metadata }
  });
}

router.post('/:schoolId/assignments', async (req: AuthenticatedRequest, res, next) => {
  try {
    const schoolId = uuid.parse(req.params.schoolId);
    const auth = principal(req);
    const membership = await requireSchoolMembership(schoolId, auth.subject, ['OWNER', 'ADMIN', 'TEACHER']);
    await ensureActiveSchool(schoolId);
    const input = z.object({
      classroomId: uuid, subjectId: uuid, title: z.string().trim().min(2).max(200),
      instructions: z.string().trim().min(1).max(30000), dueAt: z.string().datetime().optional(),
      maxScore: z.number().finite().positive().max(999999).optional()
    }).strict().parse(req.body);
    const [classroom, subject] = await Promise.all([
      prisma.classroom.findFirst({ where: { id: input.classroomId, schoolId }, select: { id: true } }),
      prisma.subject.findFirst({ where: { id: input.subjectId, schoolId }, select: { id: true } })
    ]);
    if (!classroom || !subject) throw new ApiError(400, 'ASSIGNMENT_SCOPE_INVALID', 'Classroom and subject must belong to this school');
    if (membership.role === 'TEACHER') await ensureTeachingAssignment(schoolId, input.classroomId, input.subjectId, membership.id);
    const assignment = await prisma.schoolAssignment.create({ data: {
      schoolId, classroomId: input.classroomId, subjectId: input.subjectId, authorMembershipId: membership.id,
      title: input.title, instructions: input.instructions, dueAt: input.dueAt ? new Date(input.dueAt) : undefined,
      maxScore: input.maxScore === undefined ? undefined : String(input.maxScore)
    } });
    res.status(201).json({ data: assignment });
  } catch (error) { next(error); }
});

router.get('/:schoolId/assignments', async (req: AuthenticatedRequest, res, next) => {
  try {
    const schoolId = uuid.parse(req.params.schoolId);
    const auth = principal(req);
    const membership = await requireSchoolMembership(schoolId, auth.subject, ['OWNER', 'ADMIN', 'TEACHER', 'STUDENT']);
    await ensureActiveSchool(schoolId);
    const classroomId = membership.role === 'STUDENT' ? await studentClassroom(schoolId, membership.id) : (req.query.classroomId ? uuid.parse(req.query.classroomId) : undefined);
    if (classroomId && !await prisma.classroom.findFirst({ where: { id: classroomId, schoolId }, select: { id: true } })) throw new ApiError(404, 'CLASSROOM_NOT_FOUND', 'This classroom is unavailable');
    const teachingScopes = membership.role === 'TEACHER'
      ? await prisma.schoolTeachingAssignment.findMany({
          where: { schoolId, teacherMembershipId: membership.id, ...(classroomId ? { classroomId } : {}) },
          select: { classroomId: true, subjectId: true }
        })
      : [];
    const assignments = await prisma.schoolAssignment.findMany({
      where: { schoolId, ...schoolAssignmentVisibilityFilter(membership.role, classroomId, teachingScopes) },
      orderBy: [{ dueAt: 'asc' }, { createdAt: 'desc' }], take: 100,
      include: {
        subject: { select: { id: true, name: true } },
        classroom: { select: { id: true, name: true } },
        attachments: { include: { cloudFile: { select: { id: true, originalName: true, mimeType: true, sizeBytes: true } } }, orderBy: { createdAt: 'asc' } }
      }
    });
    res.json({ data: assignments.map(({ attachments, ...assignment }) => ({
      ...assignment,
      attachments: attachments.map(({ id, cloudFile, createdAt }) => ({
        id, name: cloudFile.originalName, mimeType: cloudFile.mimeType, sizeBytes: Number(cloudFile.sizeBytes), createdAt,
        downloadPath: `/api/v1/schools/${schoolId}/assignments/${assignment.id}/attachments/${id}`
      }))
    })) });
  } catch (error) { next(error); }
});

router.put('/:schoolId/assignments/:assignmentId/attachments/upload', raw({ type: '*/*', limit: '25mb' }), async (req: AuthenticatedRequest, res, next) => {
  try {
    const schoolId = uuid.parse(req.params.schoolId), assignmentId = uuid.parse(req.params.assignmentId);
    const auth = principal(req);
    const membership = await requireSchoolMembership(schoolId, auth.subject, ['OWNER', 'ADMIN', 'TEACHER']);
    await ensureActiveSchool(schoolId);
    const assignment = await prisma.schoolAssignment.findFirst({ where: { id: assignmentId, schoolId }, select: { id: true, classroomId: true, subjectId: true } });
    if (!assignment) throw new ApiError(404, 'ASSIGNMENT_NOT_FOUND', 'This assignment was not found');
    if (membership.role === 'TEACHER') await ensureTeachingAssignment(schoolId, assignment.classroomId, assignment.subjectId, membership.id);
    if (!Buffer.isBuffer(req.body)) throw new ApiError(400, 'ASSIGNMENT_ATTACHMENT_BODY_REQUIRED', 'Upload the file as a binary request body');
    const filename = z.string().trim().min(1).max(255).parse(req.query.filename);
    const mimeType = z.string().trim().min(1).max(255).default('application/octet-stream').parse(req.query.mimeType ?? 'application/octet-stream');
    const user = await resolveEcosystemUser(auth);
    const entitlement = await maxAuthService.subscriptionEntitlements<{ tier?: string }>(auth.subject);
    const file = await saveCloudFile(user.id, entitlement.tier, auth.subject, { originalName: filename, mimeType, content: req.body });
    try {
      await prisma.cloudFile.update({ where: { id: file.id }, data: { expiresAt: null } });
      const attachment = await prisma.schoolAssignmentAttachment.create({
        data: { assignmentId, cloudFileId: file.id, uploadedByMembershipId: membership.id },
        include: { cloudFile: { select: { originalName: true, mimeType: true, sizeBytes: true } } }
      });
      res.status(201).json({ data: {
        id: attachment.id, name: attachment.cloudFile.originalName, mimeType: attachment.cloudFile.mimeType,
        sizeBytes: Number(attachment.cloudFile.sizeBytes), createdAt: attachment.createdAt
      } });
    } catch (error) {
      await deleteCloudFile(user.id, file.id).catch(() => undefined);
      throw error;
    }
  } catch (error) { next(error); }
});

router.get('/:schoolId/assignments/:assignmentId/attachments/:attachmentId', async (req: AuthenticatedRequest, res, next) => {
  try {
    const schoolId = uuid.parse(req.params.schoolId), assignmentId = uuid.parse(req.params.assignmentId), attachmentId = uuid.parse(req.params.attachmentId);
    const auth = principal(req);
    const membership = await requireSchoolMembership(schoolId, auth.subject, ['OWNER', 'ADMIN', 'TEACHER', 'STUDENT']);
    await ensureActiveSchool(schoolId);
    const assignment = await prisma.schoolAssignment.findFirst({ where: { id: assignmentId, schoolId }, select: { id: true, classroomId: true, subjectId: true, status: true } });
    if (!assignment) throw new ApiError(404, 'ASSIGNMENT_NOT_FOUND', 'This assignment was not found');
    if (membership.role === 'STUDENT') {
      const classroomId = await studentClassroom(schoolId, membership.id);
      if (assignment.status !== 'PUBLISHED' || assignment.classroomId !== classroomId) {
        throw new ApiError(404, 'ASSIGNMENT_ATTACHMENT_NOT_FOUND', 'This assignment attachment is unavailable');
      }
    } else if (membership.role === 'TEACHER') {
      await ensureTeachingAssignment(schoolId, assignment.classroomId, assignment.subjectId, membership.id);
    }
    const { file, content } = await readSchoolAssignmentAttachmentFile(schoolId, assignmentId, attachmentId);
    res.setHeader('Cache-Control', 'private, no-store');
    res.type(file.mimeType);
    res.setHeader('Content-Length', String(content.length));
    res.setHeader('Content-Disposition', `attachment; filename="${file.originalName.replace(/["\\r\\n]/g, '')}"`);
    res.send(content);
  } catch (error) { next(error); }
});


router.post('/:schoolId/assignments/:assignmentId/publish', async (req: AuthenticatedRequest, res, next) => {
  try {
    const schoolId = uuid.parse(req.params.schoolId), assignmentId = uuid.parse(req.params.assignmentId);
    const auth = principal(req);
    const membership = await requireSchoolMembership(schoolId, auth.subject, ['OWNER', 'ADMIN', 'TEACHER']);
    await ensureActiveSchool(schoolId);
    const assignment = await prisma.schoolAssignment.findFirst({ where: { id: assignmentId, schoolId }, select: { id: true, status: true, authorMembershipId: true, classroomId: true, subjectId: true } });
    if (!assignment) throw new ApiError(404, 'ASSIGNMENT_NOT_FOUND', 'This assignment is unavailable');
    if (assignment.status !== 'DRAFT') throw new ApiError(409, 'ASSIGNMENT_NOT_DRAFT', 'Only draft assignments can be published');
    if (membership.role === 'TEACHER') {
      if (assignment.authorMembershipId !== membership.id) throw new ApiError(403, 'ASSIGNMENT_AUTHOR_REQUIRED', 'Only the author can publish this assignment');
      await ensureTeachingAssignment(schoolId, assignment.classroomId, assignment.subjectId, membership.id);
    }
    const published = await prisma.schoolAssignment.update({ where: { id: assignmentId }, data: { status: 'PUBLISHED', publishedAt: new Date() } });
    await audit(req, 'assignment.published', assignmentId, schoolId, { classroomId: assignment.classroomId, subjectId: assignment.subjectId });
    res.json({ data: published });
  } catch (error) { next(error); }
});

router.put('/:schoolId/assignments/:assignmentId/submission', async (req: AuthenticatedRequest, res, next) => {
  try {
    const schoolId = uuid.parse(req.params.schoolId), assignmentId = uuid.parse(req.params.assignmentId);
    const auth = principal(req);
    const membership = await requireSchoolMembership(schoolId, auth.subject, ['STUDENT']);
    await ensureActiveSchool(schoolId);
    const classroomId = await studentClassroom(schoolId, membership.id);
    const assignment = await prisma.schoolAssignment.findFirst({ where: { id: assignmentId, schoolId, classroomId, status: 'PUBLISHED' }, select: { id: true } });
    if (!assignment) throw new ApiError(404, 'ASSIGNMENT_NOT_AVAILABLE', 'This published assignment is unavailable');
    const input = z.object({ answerText: z.string().trim().min(1).max(50000) }).strict().parse(req.body);
    const existing = await prisma.schoolSubmission.findUnique({ where: { assignmentId_studentMembershipId: { assignmentId, studentMembershipId: membership.id } } });
    if (existing && !['DRAFT', 'RETURNED'].includes(existing.status)) throw new ApiError(409, 'SUBMISSION_LOCKED', 'This submission is locked until the teacher returns it');
    const submission = existing
      ? await prisma.schoolSubmission.update({ where: { id: existing.id }, data: { answerText: input.answerText, status: 'DRAFT', score: null, feedback: null, gradedAt: null, gradedByMembershipId: null } })
      : await prisma.schoolSubmission.create({ data: { assignmentId, studentMembershipId: membership.id, answerText: input.answerText } });
    res.status(existing ? 200 : 201).json({ data: submission });
  } catch (error) { next(error); }
});

router.post('/:schoolId/assignments/:assignmentId/submit', async (req: AuthenticatedRequest, res, next) => {
  try {
    const schoolId = uuid.parse(req.params.schoolId), assignmentId = uuid.parse(req.params.assignmentId);
    const auth = principal(req);
    const membership = await requireSchoolMembership(schoolId, auth.subject, ['STUDENT']);
    await ensureActiveSchool(schoolId);
    const classroomId = await studentClassroom(schoolId, membership.id);
    const assignment = await prisma.schoolAssignment.findFirst({ where: { id: assignmentId, schoolId, classroomId, status: 'PUBLISHED' }, select: { id: true } });
    if (!assignment) throw new ApiError(404, 'ASSIGNMENT_NOT_AVAILABLE', 'This published assignment is unavailable');
    const submission = await prisma.schoolSubmission.findUnique({ where: { assignmentId_studentMembershipId: { assignmentId, studentMembershipId: membership.id } } });
    if (!submission || !['DRAFT', 'RETURNED'].includes(submission.status)) throw new ApiError(409, 'SUBMISSION_NOT_READY', 'Save a draft or wait for the teacher to return your previous submission');
    const saved = await prisma.schoolSubmission.update({ where: { id: submission.id }, data: { status: 'SUBMITTED', submittedAt: new Date(), score: null, feedback: null, gradedAt: null, gradedByMembershipId: null } });
    await audit(req, 'submission.submitted', assignmentId, schoolId, { submissionId: saved.id });
    res.json({ data: saved });
  } catch (error) { next(error); }
});

router.get('/:schoolId/my-submissions', async (req: AuthenticatedRequest, res, next) => {
  try {
    const schoolId = uuid.parse(req.params.schoolId), auth = principal(req);
    const membership = await requireSchoolMembership(schoolId, auth.subject, ['STUDENT']);
    await ensureActiveSchool(schoolId);
    const submissions = await prisma.schoolSubmission.findMany({
      where: { studentMembershipId: membership.id, assignment: { schoolId, status: 'PUBLISHED' } },
      orderBy: { updatedAt: 'desc' }, take: 100,
      include: { assignment: { select: { id: true, title: true, dueAt: true, maxScore: true, classroomId: true, subject: { select: { name: true } } } } }
    });
    res.json({ data: submissions });
  } catch (error) { next(error); }
});

router.get('/:schoolId/assignments/:assignmentId/submissions', async (req: AuthenticatedRequest, res, next) => {
  try {
    const schoolId = uuid.parse(req.params.schoolId), assignmentId = uuid.parse(req.params.assignmentId);
    const auth = principal(req);
    const membership = await requireSchoolMembership(schoolId, auth.subject, ['OWNER', 'ADMIN', 'TEACHER']);
    await ensureActiveSchool(schoolId);
    const assignment = await prisma.schoolAssignment.findFirst({ where: { id: assignmentId, schoolId }, select: { id: true, classroomId: true, subjectId: true } });
    if (!assignment) throw new ApiError(404, 'ASSIGNMENT_NOT_FOUND', 'This assignment is unavailable');
    if (membership.role === 'TEACHER') await ensureTeachingAssignment(schoolId, assignment.classroomId, assignment.subjectId, membership.id);
    const submissions = await prisma.schoolSubmission.findMany({
      where: { assignmentId, assignment: { schoolId } }, orderBy: { submittedAt: 'asc' }, take: 200,
      include: { student: { select: { id: true, user: { select: { displayName: true, username: true } } } } }
    });
    res.json({ data: submissions });
  } catch (error) { next(error); }
});

router.patch('/:schoolId/submissions/:submissionId/grade', async (req: AuthenticatedRequest, res, next) => {
  try {
    const schoolId = uuid.parse(req.params.schoolId), submissionId = uuid.parse(req.params.submissionId);
    const auth = principal(req);
    const membership = await requireSchoolMembership(schoolId, auth.subject, ['OWNER', 'ADMIN', 'TEACHER']);
    await ensureActiveSchool(schoolId);
    const input = z.object({
      score: z.number().finite().min(0).max(999999).optional(),
      feedback: z.string().trim().max(5000).optional(),
      returnToStudent: z.boolean().default(false)
    }).strict().refine(v => v.returnToStudent || v.score !== undefined, 'A score is required unless returning the submission').parse(req.body);
    const submission = await prisma.schoolSubmission.findFirst({
      where: { id: submissionId, assignment: { schoolId } },
      select: { id: true, status: true, assignmentId: true, assignment: { select: { classroomId: true, subjectId: true, maxScore: true } } }
    });
    if (!submission) throw new ApiError(404, 'SUBMISSION_NOT_FOUND', 'This submission is unavailable');
    if (!['SUBMITTED', 'GRADED'].includes(submission.status)) throw new ApiError(409, 'SUBMISSION_NOT_MARKABLE', 'Only submitted work can be marked');
    if (membership.role === 'TEACHER') await ensureTeachingAssignment(schoolId, submission.assignment.classroomId, submission.assignment.subjectId, membership.id);
    if (input.score !== undefined && submission.assignment.maxScore !== null && input.score > Number(submission.assignment.maxScore)) throw new ApiError(400, 'SCORE_EXCEEDS_MAXIMUM', 'The score cannot exceed the assignment maximum');
    const saved = await prisma.schoolSubmission.update({
      where: { id: submissionId },
      data: {
        score: input.returnToStudent ? null : (input.score === undefined ? undefined : String(input.score)),
        feedback: input.feedback, status: input.returnToStudent ? 'RETURNED' : 'GRADED',
        gradedAt: new Date(), gradedByMembershipId: membership.id
      }
    });
    await audit(req, input.returnToStudent ? 'submission.returned' : 'submission.graded', submission.assignmentId, schoolId, { submissionId, score: input.score ?? null });
    res.json({ data: saved });
  } catch (error) { next(error); }
});

export const schoolAssessmentsRouter = router;
