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

function principal(req: AuthenticatedRequest) {
  if (!req.auth?.subject) throw new ApiError(401, 'AUTH_REQUIRED', 'A signed-in MAX account is required');
  return req.auth;
}

async function activeSchool(schoolId: string) {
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

export function schoolAnnouncementVisibilityFilter(role: string, classroomId?: string, assignedClassroomIds: string[] = []): Prisma.SchoolAnnouncementWhereInput {
  if (role === 'STUDENT') return { status: 'PUBLISHED', OR: [{ audience: 'SCHOOL' }, { audience: 'CLASSROOM', classroomId }] };
  if (role === 'TEACHER') return { status: 'PUBLISHED', OR: [{ audience: 'SCHOOL' }, { audience: 'CLASSROOM', classroomId: { in: assignedClassroomIds } }] };
  return { status: 'PUBLISHED' };
}

async function audit(req: AuthenticatedRequest, action: string, announcementId: string, schoolId: string, metadata: Record<string, unknown> = {}) {
  const user = await resolveEcosystemUser(principal(req));
  await recordAuditEvent({
    userId: user.id, correlationId: req.header('x-correlation-id') || undefined,
    eventType: 'school.announcement', action, resourceType: 'school_announcement',
    resourceId: announcementId, status: 'success', metadata: { schoolId, ...metadata }
  });
}

async function enforceCreateRateLimit(membershipId: string) {
  const now = new Date();
  const windowStart = new Date(now);
  windowStart.setMinutes(0, 0, 0);
  const row = await prisma.schoolCollaborationRateLimit.upsert({
    where: { membershipId_action_windowStart: { membershipId, action: 'announcement.create', windowStart } },
    create: { membershipId, action: 'announcement.create', windowStart, requestCount: 1 },
    update: { requestCount: { increment: 1 } },
    select: { requestCount: true }
  });
  if (row.requestCount > 20) throw new ApiError(429, 'ANNOUNCEMENT_RATE_LIMITED', 'You have reached the announcement creation limit. Try again later.');
}

router.post('/:schoolId/announcements', async (req: AuthenticatedRequest, res, next) => {
  try {
    const schoolId = uuid.parse(req.params.schoolId);
    const membership = await requireSchoolMembership(schoolId, principal(req).subject, ['OWNER', 'ADMIN', 'TEACHER']);
    await activeSchool(schoolId);
    const input = z.object({
      title: z.string().trim().min(2).max(200),
      content: z.string().trim().min(1).max(10000),
      audience: z.enum(['SCHOOL', 'CLASSROOM']),
      classroomId: uuid.optional()
    }).strict().superRefine((value, ctx) => {
      if (value.audience === 'SCHOOL' && value.classroomId) ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'School-wide announcements cannot specify a classroom', path: ['classroomId'] });
      if (value.audience === 'CLASSROOM' && !value.classroomId) ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Classroom announcements require a classroomId', path: ['classroomId'] });
    }).parse(req.body);
    if (input.classroomId && !await prisma.classroom.findFirst({ where: { id: input.classroomId, schoolId }, select: { id: true } })) throw new ApiError(400, 'ANNOUNCEMENT_CLASSROOM_INVALID', 'The classroom must belong to this school');
    if (membership.role === 'TEACHER') {
      if (!input.classroomId) throw new ApiError(403, 'TEACHER_CLASSROOM_ANNOUNCEMENT_ONLY', 'Teachers can publish announcements only to classrooms they teach');
      const assignment = await prisma.schoolTeachingAssignment.findFirst({ where: { schoolId, classroomId: input.classroomId, teacherMembershipId: membership.id }, select: { id: true } });
      if (!assignment) throw new ApiError(403, 'TEACHING_ASSIGNMENT_REQUIRED', 'You are not assigned to this classroom');
    }
    await enforceCreateRateLimit(membership.id);
    const announcement = await prisma.schoolAnnouncement.create({
      data: { schoolId, authorMembershipId: membership.id, classroomId: input.classroomId, title: input.title, content: input.content, audience: input.audience }
    });
    res.status(201).json({ data: announcement });
  } catch (error) { next(error); }
});

router.get('/:schoolId/announcements', async (req: AuthenticatedRequest, res, next) => {
  try {
    const schoolId = uuid.parse(req.params.schoolId);
    const membership = await requireSchoolMembership(schoolId, principal(req).subject, ['OWNER', 'ADMIN', 'TEACHER', 'STUDENT', 'STAFF']);
    await activeSchool(schoolId);
    let filter: Prisma.SchoolAnnouncementWhereInput;
    if (membership.role === 'STUDENT') {
      const classroomId = await studentClassroom(schoolId, membership.id);
      filter = schoolAnnouncementVisibilityFilter(membership.role, classroomId);
    } else if (membership.role === 'TEACHER') {
      const assignments = await prisma.schoolTeachingAssignment.findMany({ where: { schoolId, teacherMembershipId: membership.id }, select: { classroomId: true } });
      filter = schoolAnnouncementVisibilityFilter(membership.role, undefined, [...new Set(assignments.map(item => item.classroomId))]);
    } else {
      filter = schoolAnnouncementVisibilityFilter(membership.role);
    }
    const announcements = await prisma.schoolAnnouncement.findMany({
      where: { schoolId, ...filter }, orderBy: { publishedAt: 'desc' }, take: 100,
      include: { author: { select: { id: true, role: true, user: { select: { username: true, displayName: true, avatarUrl: true } } } }, classroom: { select: { id: true, name: true } } }
    });
    res.json({ data: announcements });
  } catch (error) { next(error); }
});

router.put('/:schoolId/announcements/:announcementId', async (req: AuthenticatedRequest, res, next) => {
  try {
    const schoolId = uuid.parse(req.params.schoolId), announcementId = uuid.parse(req.params.announcementId);
    const membership = await requireSchoolMembership(schoolId, principal(req).subject, ['OWNER', 'ADMIN', 'TEACHER']);
    await activeSchool(schoolId);
    const input = z.object({ title: z.string().trim().min(2).max(200), content: z.string().trim().min(1).max(10000) }).strict().parse(req.body);
    const announcement = await prisma.schoolAnnouncement.findFirst({ where: { id: announcementId, schoolId }, select: { id: true, status: true, authorMembershipId: true, classroomId: true } });
    if (!announcement) throw new ApiError(404, 'ANNOUNCEMENT_NOT_FOUND', 'This announcement is unavailable');
    if (announcement.status !== 'DRAFT') throw new ApiError(409, 'ANNOUNCEMENT_NOT_DRAFT', 'Only draft announcements can be edited');
    if (membership.role === 'TEACHER') {
      if (announcement.authorMembershipId !== membership.id || !announcement.classroomId) throw new ApiError(403, 'ANNOUNCEMENT_AUTHOR_REQUIRED', 'Only the author can edit this classroom announcement');
      const assigned = await prisma.schoolTeachingAssignment.findFirst({ where: { schoolId, classroomId: announcement.classroomId, teacherMembershipId: membership.id }, select: { id: true } });
      if (!assigned) throw new ApiError(403, 'TEACHING_ASSIGNMENT_REQUIRED', 'You are no longer assigned to this classroom');
    }
    const updated = await prisma.schoolAnnouncement.update({ where: { id: announcementId }, data: input });
    res.json({ data: updated });
  } catch (error) { next(error); }
});

router.post('/:schoolId/announcements/:announcementId/publish', async (req: AuthenticatedRequest, res, next) => {
  try {
    const schoolId = uuid.parse(req.params.schoolId), announcementId = uuid.parse(req.params.announcementId);
    const membership = await requireSchoolMembership(schoolId, principal(req).subject, ['OWNER', 'ADMIN', 'TEACHER']);
    await activeSchool(schoolId);
    const announcement = await prisma.schoolAnnouncement.findFirst({
      where: { id: announcementId, schoolId },
      select: { id: true, title: true, content: true, audience: true, classroomId: true, authorMembershipId: true, status: true }
    });
    if (!announcement) throw new ApiError(404, 'ANNOUNCEMENT_NOT_FOUND', 'This announcement is unavailable');
    if (announcement.status !== 'DRAFT') throw new ApiError(409, 'ANNOUNCEMENT_NOT_DRAFT', 'Only draft announcements can be published');
    if (membership.role === 'TEACHER') {
      if (announcement.authorMembershipId !== membership.id || !announcement.classroomId) throw new ApiError(403, 'ANNOUNCEMENT_AUTHOR_REQUIRED', 'Teachers can publish only their own classroom announcements');
      const assigned = await prisma.schoolTeachingAssignment.findFirst({ where: { schoolId, classroomId: announcement.classroomId, teacherMembershipId: membership.id }, select: { id: true } });
      if (!assigned) throw new ApiError(403, 'TEACHING_ASSIGNMENT_REQUIRED', 'You are no longer assigned to this classroom');
    }
    const targetClassroomId = announcement.classroomId;
    if (announcement.audience === 'CLASSROOM' && !targetClassroomId) throw new ApiError(500, 'ANNOUNCEMENT_SCOPE_INVALID', 'Classroom announcement is missing its classroom scope');
    const recipients = announcement.audience === 'SCHOOL'
      ? await prisma.schoolMembership.findMany({ where: { schoolId, status: 'ACTIVE', role: { in: ['OWNER', 'ADMIN', 'TEACHER', 'STUDENT', 'STAFF'] } }, select: { id: true } })
      : await prisma.schoolMembership.findMany({
          where: {
            schoolId, status: 'ACTIVE',
            OR: [
              { role: { in: ['OWNER', 'ADMIN'] } },
              { role: 'STUDENT', student: { classroomId: targetClassroomId! } },
              { role: 'TEACHER', teachingAssignments: { some: { schoolId, classroomId: targetClassroomId! } } }
            ]
          },
          select: { id: true }
        });
    const publishedAt = new Date();
    const published = await prisma.$transaction(async tx => {
      const row = await tx.schoolAnnouncement.update({ where: { id: announcementId }, data: { status: 'PUBLISHED', publishedAt } });
      if (recipients.length) {
        await tx.schoolNotification.createMany({
          data: recipients.map(recipient => ({
            schoolId, membershipId: recipient.id, announcementId, type: 'ANNOUNCEMENT' as const,
            title: announcement.title, body: announcement.content.slice(0, 500)
          })),
          skipDuplicates: true
        });
      }
      return row;
    });
    await audit(req, 'announcement.published', announcementId, schoolId, { audience: announcement.audience, recipientCount: recipients.length });
    res.json({ data: { announcement: published, notificationCount: recipients.length } });
  } catch (error) { next(error); }
});

router.post('/:schoolId/announcements/:announcementId/archive', async (req: AuthenticatedRequest, res, next) => {
  try {
    const schoolId = uuid.parse(req.params.schoolId), announcementId = uuid.parse(req.params.announcementId);
    const membership = await requireSchoolMembership(schoolId, principal(req).subject, ['OWNER', 'ADMIN', 'TEACHER']);
    await activeSchool(schoolId);
    const announcement = await prisma.schoolAnnouncement.findFirst({ where: { id: announcementId, schoolId }, select: { id: true, status: true, authorMembershipId: true, classroomId: true } });
    if (!announcement) throw new ApiError(404, 'ANNOUNCEMENT_NOT_FOUND', 'This announcement is unavailable');
    if (announcement.status !== 'PUBLISHED') throw new ApiError(409, 'ANNOUNCEMENT_NOT_PUBLISHED', 'Only published announcements can be archived');
    if (membership.role === 'TEACHER') {
      if (announcement.authorMembershipId !== membership.id || !announcement.classroomId) throw new ApiError(403, 'ANNOUNCEMENT_AUTHOR_REQUIRED', 'Only the author can archive this classroom announcement');
      const assigned = await prisma.schoolTeachingAssignment.findFirst({ where: { schoolId, classroomId: announcement.classroomId, teacherMembershipId: membership.id }, select: { id: true } });
      if (!assigned) throw new ApiError(403, 'TEACHING_ASSIGNMENT_REQUIRED', 'You are no longer assigned to this classroom');
    }
    const archived = await prisma.schoolAnnouncement.update({ where: { id: announcementId }, data: { status: 'ARCHIVED', archivedAt: new Date() } });
    await audit(req, 'announcement.archived', announcementId, schoolId);
    res.json({ data: archived });
  } catch (error) { next(error); }
});

router.get('/:schoolId/notifications', async (req: AuthenticatedRequest, res, next) => {
  try {
    const schoolId = uuid.parse(req.params.schoolId);
    const membership = await requireSchoolMembership(schoolId, principal(req).subject, ['OWNER', 'ADMIN', 'TEACHER', 'STUDENT', 'STAFF']);
    await activeSchool(schoolId);
    const unreadOnly = z.enum(['true', 'false']).optional().parse(req.query.unreadOnly);
    const notifications = await prisma.schoolNotification.findMany({
      where: { schoolId, membershipId: membership.id, ...(unreadOnly === 'true' ? { readAt: null } : {}) },
      orderBy: { createdAt: 'desc' }, take: 100,
      include: { announcement: { select: { id: true, audience: true, classroomId: true, status: true } } }
    });
    res.json({ data: notifications });
  } catch (error) { next(error); }
});

router.patch('/:schoolId/notifications/:notificationId/read', async (req: AuthenticatedRequest, res, next) => {
  try {
    const schoolId = uuid.parse(req.params.schoolId), notificationId = uuid.parse(req.params.notificationId);
    const membership = await requireSchoolMembership(schoolId, principal(req).subject, ['OWNER', 'ADMIN', 'TEACHER', 'STUDENT', 'STAFF']);
    await activeSchool(schoolId);
    const updated = await prisma.schoolNotification.updateMany({
      where: { id: notificationId, schoolId, membershipId: membership.id, readAt: null },
      data: { readAt: new Date() }
    });
    if (!updated.count) {
      const existing = await prisma.schoolNotification.findFirst({ where: { id: notificationId, schoolId, membershipId: membership.id }, select: { id: true, readAt: true } });
      if (!existing) throw new ApiError(404, 'NOTIFICATION_NOT_FOUND', 'This notification is unavailable');
      res.json({ data: existing });
      return;
    }
    const notification = await prisma.schoolNotification.findFirst({ where: { id: notificationId, schoolId, membershipId: membership.id } });
    res.json({ data: notification });
  } catch (error) { next(error); }
});

export const schoolAnnouncementsRouter = router;
