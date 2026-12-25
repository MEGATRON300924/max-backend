import { createHash, randomBytes, randomUUID } from 'node:crypto';
import type { Prisma } from '@prisma/client';
import { Router } from 'express';
import { z } from 'zod';
import { prisma } from '../lib/prisma.js';
import { requireAuth } from '../middleware/auth.js';
import { ApiError } from '../middleware/errors.js';
import type { AuthenticatedRequest } from '../types/auth.js';
import { requireSchoolMembership } from '../services/school-access.service.js';
import { buildSchoolInvitationUrl, sendSchoolInvitationEmail } from '../services/school-invitation-email.service.js';
import { env } from '../config/env.js';

const router = Router();
router.use(requireAuth);
const idSchema = z.string().uuid();

function principalSubject(req: AuthenticatedRequest) {
  const subject = req.auth?.subject;
  if (!subject) throw new ApiError(401, 'AUTH_REQUIRED', 'A signed-in MAX account is required.');
  return subject;
}

function settingsRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function brandingRecord(settings: Record<string, unknown>) {
  return settingsRecord(settings.branding);
}

async function maxAuthSchoolLogoRequest(userId: string, schoolId: string, action: 'upload-signature' | 'verify' | 'delete', method: 'POST' | 'DELETE', body?: Record<string, unknown>): Promise<Record<string, any>> {
  if (!env.MAX_AUTH_SERVICE_TOKEN) throw new ApiError(503, 'MAX_AUTH_SERVICE_NOT_CONFIGURED', 'MAX Auth secure image storage is not configured.');
  const endpoint = env.MAX_AUTH_INTERNAL_URL.replace(/\/+$/, '') + '/users/' + encodeURIComponent(userId) + '/schools/' + encodeURIComponent(schoolId) + '/logo/' + action;
  let response: Response;
  try {
    response = await fetch(endpoint, {
      method,
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/json',
        'X-MAX-Auth-Service-Token': env.MAX_AUTH_SERVICE_TOKEN,
        'X-MAX-User-Id': userId
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
      signal: AbortSignal.timeout(20000)
    });
  } catch {
    throw new ApiError(503, 'MAX_AUTH_IMAGE_STORAGE_UNAVAILABLE', 'MAX Auth could not be reached to manage the school logo.');
  }
  const payload = await response.json().catch(() => ({})) as any;
  if (!response.ok) throw new ApiError(response.status >= 500 ? 502 : response.status, payload.error?.code || 'MAX_AUTH_IMAGE_STORAGE_FAILED', payload.error?.message || payload.message || 'MAX Auth could not complete the school logo operation.');
  return (payload.data ?? payload) as Record<string, any>;
}

async function writeAudit(input: { schoolId: string; actorSubject: string; action: string; targetMembershipId?: string; metadata?: Record<string, unknown> }) {
  await prisma.schoolAuditEvent.create({
    data: {
      id: randomUUID(),
      schoolId: input.schoolId,
      actorSubject: input.actorSubject,
      action: input.action,
      targetMembershipId: input.targetMembershipId ?? null,
      metadata: input.metadata ? JSON.parse(JSON.stringify(input.metadata)) : undefined
    }
  });
}

router.put('/:schoolId/settings', async (req: AuthenticatedRequest, res, next) => {
  try {
    const schoolId = idSchema.parse(req.params.schoolId);
    const actorSubject = principalSubject(req);
    await requireSchoolMembership(schoolId, actorSubject, ['OWNER', 'ADMIN']);
    const input = z.object({ name: z.string().trim().min(2).max(200) }).parse(req.body);
    const current = await prisma.school.findFirst({ where: { id: schoolId, status: 'ACTIVE' }, select: { id: true, name: true } });
    if (!current) throw new ApiError(404, 'SCHOOL_NOT_FOUND', 'This school is unavailable.');
    const updated = await prisma.school.update({ where: { id: schoolId }, data: { name: input.name }, select: { id: true, name: true, slug: true, updatedAt: true } });
    if (current.name !== input.name) await writeAudit({ schoolId, actorSubject, action: 'school.renamed', metadata: { previousName: current.name, name: input.name } });
    res.json({ data: updated });
  } catch (error) { next(error); }
});

router.post('/:schoolId/logo/upload-signature', async (req: AuthenticatedRequest, res, next) => {
  try {
    const schoolId = idSchema.parse(req.params.schoolId);
    const actorSubject = principalSubject(req);
    await requireSchoolMembership(schoolId, actorSubject, ['OWNER', 'ADMIN']);
    const result = await maxAuthSchoolLogoRequest(actorSubject, schoolId, 'upload-signature', 'POST');
    res.json({ data: result.upload ?? result });
  } catch (error) { next(error); }
});

router.put('/:schoolId/logo', async (req: AuthenticatedRequest, res, next) => {
  try {
    const schoolId = idSchema.parse(req.params.schoolId);
    const actorSubject = principalSubject(req);
    await requireSchoolMembership(schoolId, actorSubject, ['OWNER', 'ADMIN']);
    const input = z.object({
      publicId: z.string().min(1).max(255),
      version: z.number().int().positive(),
      signature: z.string().regex(/^[a-f0-9]{40}$/i)
    }).parse(req.body);
    const verified = await maxAuthSchoolLogoRequest(actorSubject, schoolId, 'verify', 'POST', input);
    const logo = verified.logo ?? verified;
    const school = await prisma.school.findUnique({ where: { id: schoolId }, select: { id: true, name: true, settings: true } });
    if (!school) throw new ApiError(404, 'SCHOOL_NOT_FOUND', 'This school is unavailable.');
    const settings = settingsRecord(school.settings);
    const branding = brandingRecord(settings);
    await prisma.school.update({
      where: { id: schoolId },
      data: { settings: { ...settings, branding: { ...branding, logoUrl: logo.logoUrl, logoPublicId: logo.publicId, logoVersion: logo.version, logoFormat: logo.format } } as Prisma.InputJsonValue }
    });
    await writeAudit({ schoolId, actorSubject, action: 'school.logo_updated', metadata: { format: logo.format, bytes: logo.bytes } });
    res.json({ data: { logoUrl: logo.logoUrl } });
  } catch (error) { next(error); }
});

router.delete('/:schoolId/logo', async (req: AuthenticatedRequest, res, next) => {
  try {
    const schoolId = idSchema.parse(req.params.schoolId);
    const actorSubject = principalSubject(req);
    await requireSchoolMembership(schoolId, actorSubject, ['OWNER', 'ADMIN']);
    const school = await prisma.school.findUnique({ where: { id: schoolId }, select: { id: true, settings: true } });
    if (!school) throw new ApiError(404, 'SCHOOL_NOT_FOUND', 'This school is unavailable.');
    const settings = settingsRecord(school.settings);
    const branding = brandingRecord(settings);
    const publicId = typeof branding.logoPublicId === 'string' ? branding.logoPublicId : null;
    const nextBranding = { ...branding };
    delete nextBranding.logoUrl; delete nextBranding.logoPublicId; delete nextBranding.logoVersion; delete nextBranding.logoFormat;
    if (publicId) await maxAuthSchoolLogoRequest(actorSubject, schoolId, 'delete', 'DELETE', { publicId });
    await prisma.school.update({ where: { id: schoolId }, data: { settings: { ...settings, branding: nextBranding } as Prisma.InputJsonValue } });
    await writeAudit({ schoolId, actorSubject, action: 'school.logo_removed' });
    res.json({ data: { logoUrl: null } });
  } catch (error) { next(error); }
});

router.delete('/:schoolId/members/:membershipId', async (req: AuthenticatedRequest, res, next) => {
  try {
    const schoolId = idSchema.parse(req.params.schoolId);
    const membershipId = idSchema.parse(req.params.membershipId);
    const actorSubject = principalSubject(req);
    await requireSchoolMembership(schoolId, actorSubject, ['OWNER', 'ADMIN']);
    const target = await prisma.schoolMembership.findFirst({
      where: { id: membershipId, schoolId, status: 'ACTIVE', role: 'STUDENT' },
      select: { id: true, authSubject: true }
    });
    if (!target) throw new ApiError(404, 'ACTIVE_STUDENT_NOT_FOUND', 'The active student could not be found in this school.');
    await prisma.$transaction([
      prisma.studentProfile.updateMany({ where: { membershipId }, data: { classroomId: null } }),
      prisma.schoolMembership.update({ where: { id: membershipId }, data: { status: 'LEFT' } }),
      prisma.schoolAuditEvent.create({ data: { id: randomUUID(), schoolId, actorSubject, action: 'student.removed', targetMembershipId: membershipId, metadata: { authSubject: target.authSubject } } })
    ]);
    res.json({ data: { membershipId, status: 'LEFT', accountDeleted: false } });
  } catch (error) { next(error); }
});

router.post('/:schoolId/members/bulk-remove', async (req: AuthenticatedRequest, res, next) => {
  try {
    const schoolId = idSchema.parse(req.params.schoolId);
    const actorSubject = principalSubject(req);
    await requireSchoolMembership(schoolId, actorSubject, ['OWNER', 'ADMIN']);
    const input = z.object({ membershipIds: z.array(idSchema).min(1).max(100) }).parse(req.body);
    const ids = [...new Set(input.membershipIds)];
    const targets = await prisma.schoolMembership.findMany({
      where: { id: { in: ids }, schoolId, status: 'ACTIVE', role: 'STUDENT' },
      select: { id: true }
    });
    if (targets.length !== ids.length) throw new ApiError(400, 'BULK_STUDENT_SELECTION_INVALID', 'Every selected record must be an active student in this school.');
    await prisma.$transaction(async (tx) => {
      await tx.studentProfile.updateMany({ where: { membershipId: { in: ids } }, data: { classroomId: null } });
      await tx.schoolMembership.updateMany({ where: { id: { in: ids }, schoolId, status: 'ACTIVE', role: 'STUDENT' }, data: { status: 'LEFT' } });
      await tx.schoolAuditEvent.create({ data: { id: randomUUID(), schoolId, actorSubject, action: 'students.bulk_removed', metadata: { membershipIds: ids, count: ids.length } } });
    });
    res.json({ data: { removed: ids.length, membershipIds: ids } });
  } catch (error) { next(error); }
});

router.post('/:schoolId/classrooms/:classroomId/students/bulk', async (req: AuthenticatedRequest, res, next) => {
  try {
    const schoolId = idSchema.parse(req.params.schoolId);
    const classroomId = idSchema.parse(req.params.classroomId);
    const actorSubject = principalSubject(req);
    await requireSchoolMembership(schoolId, actorSubject, ['OWNER', 'ADMIN']);
    const input = z.object({ membershipIds: z.array(idSchema).min(1).max(100) }).parse(req.body);
    const ids = [...new Set(input.membershipIds)];
    const classroom = await prisma.classroom.findFirst({ where: { id: classroomId, schoolId }, select: { id: true } });
    if (!classroom) throw new ApiError(404, 'CLASSROOM_NOT_FOUND', 'The selected classroom does not belong to this school.');
    const targets = await prisma.schoolMembership.findMany({
      where: { id: { in: ids }, schoolId, status: 'ACTIVE', role: 'STUDENT' },
      select: { id: true }
    });
    if (targets.length !== ids.length) throw new ApiError(400, 'BULK_STUDENT_SELECTION_INVALID', 'Every selected record must be an active student in this school.');
    await prisma.$transaction(async (tx) => {
      for (const membershipId of ids) {
        await tx.studentProfile.upsert({
          where: { membershipId },
          create: { membershipId, classroomId },
          update: { classroomId }
        });
      }
      await tx.schoolAuditEvent.create({
        data: { schoolId, actorSubject, action: 'students.bulk_assigned', metadata: { membershipIds: ids, classroomId, count: ids.length } }
      });
    });
    res.json({ data: { assigned: ids.length, membershipIds: ids, classroomId } });
  } catch (error) { next(error); }
});

router.post('/:schoolId/members/:membershipId/restore', async (req: AuthenticatedRequest, res, next) => {
  try {
    const schoolId = idSchema.parse(req.params.schoolId);
    const membershipId = idSchema.parse(req.params.membershipId);
    const actorSubject = principalSubject(req);
    await requireSchoolMembership(schoolId, actorSubject, ['OWNER', 'ADMIN']);
    await prisma.$transaction(async (tx) => {
      const result = await tx.schoolMembership.updateMany({
        where: { id: membershipId, schoolId, status: 'LEFT', role: 'STUDENT' },
        data: { status: 'ACTIVE' }
      });
      if (!result.count) throw new ApiError(404, 'REMOVED_STUDENT_NOT_FOUND', 'The removed student could not be found.');
      await tx.studentProfile.upsert({ where: { membershipId }, create: { membershipId }, update: {} });
      await tx.schoolAuditEvent.create({ data: { schoolId, actorSubject, action: 'student.restored', targetMembershipId: membershipId } });
    });
    res.json({ data: { membershipId, status: 'ACTIVE' } });
  } catch (error) { next(error); }
});

router.patch('/:schoolId/members/:membershipId', async (req: AuthenticatedRequest, res, next) => {
  try {
    const schoolId = idSchema.parse(req.params.schoolId);
    const membershipId = idSchema.parse(req.params.membershipId);
    const actorSubject = principalSubject(req);
    await requireSchoolMembership(schoolId, actorSubject, ['OWNER', 'ADMIN']);
    const input = z.object({
      studentNumber: z.string().trim().max(100).optional().nullable(),
      matriculationNumber: z.string().trim().max(100).optional().nullable(),
      classroomId: idSchema.optional().nullable()
    }).strict().parse(req.body);
    const target = await prisma.schoolMembership.findFirst({
      where: { id: membershipId, schoolId, status: 'ACTIVE', role: 'STUDENT' },
      select: { id: true }
    });
    if (!target) throw new ApiError(404, 'ACTIVE_STUDENT_NOT_FOUND', 'The active student could not be found.');
    if (input.classroomId) {
      const classroom = await prisma.classroom.findFirst({ where: { id: input.classroomId, schoolId }, select: { id: true } });
      if (!classroom) throw new ApiError(400, 'CLASSROOM_NOT_IN_SCHOOL', 'Choose a classroom belonging to this school.');
    }
    await prisma.studentProfile.upsert({
      where: { membershipId },
      create: { membershipId, studentNumber: input.studentNumber ?? null, matriculationNumber: input.matriculationNumber ?? null, classroomId: input.classroomId ?? null },
      update: {
        ...(input.studentNumber !== undefined ? { studentNumber: input.studentNumber } : {}),
        ...(input.matriculationNumber !== undefined ? { matriculationNumber: input.matriculationNumber } : {}),
        ...(input.classroomId !== undefined ? { classroomId: input.classroomId } : {})
      }
    });
    await writeAudit({ schoolId, actorSubject, action: 'student.profile_updated', targetMembershipId: membershipId, metadata: input });
    res.json({ data: { membershipId, ...input } });
  } catch (error) { next(error); }
});

router.patch('/:schoolId/members/:membershipId/role', async (req: AuthenticatedRequest, res, next) => {
  try {
    const schoolId = idSchema.parse(req.params.schoolId);
    const membershipId = idSchema.parse(req.params.membershipId);
    const actorSubject = principalSubject(req);
    const actor = await requireSchoolMembership(schoolId, actorSubject, ['OWNER', 'ADMIN']);
    const input = z.object({ role: z.enum(['ADMIN', 'TEACHER', 'STUDENT', 'STAFF', 'PARENT']) }).strict().parse(req.body);
    const target = await prisma.schoolMembership.findFirst({
      where: { id: membershipId, schoolId, status: 'ACTIVE' },
      select: { id: true, role: true }
    });
    if (!target || target.role === 'OWNER') throw new ApiError(404, 'MANAGEABLE_MEMBER_NOT_FOUND', 'This active school member cannot be changed.');
    if (actor.role !== 'OWNER' && (target.role === 'ADMIN' || input.role === 'ADMIN')) {
      throw new ApiError(403, 'OWNER_PERMISSION_REQUIRED', 'Only the school owner can change administrator access.');
    }
    if (target.role === input.role) return res.json({ data: { membershipId, role: target.role } });
    await prisma.$transaction(async (tx) => {
      await tx.schoolMembership.update({ where: { id: membershipId }, data: { role: input.role } });
      if (input.role === 'STUDENT') {
        await tx.studentProfile.upsert({ where: { membershipId }, create: { membershipId }, update: {} });
      } else if (target.role === 'STUDENT') {
        await tx.studentProfile.updateMany({ where: { membershipId }, data: { classroomId: null } });
      }
      if (input.role === 'TEACHER') {
        await tx.teacherProfile.upsert({ where: { membershipId }, create: { membershipId }, update: {} });
      }
      await tx.schoolAuditEvent.create({
        data: {
          id: randomUUID(), schoolId, actorSubject, action: 'member.role_changed', targetMembershipId: membershipId,
          metadata: { previousRole: target.role, role: input.role }
        }
      });
    });
    res.json({ data: { membershipId, role: input.role } });
  } catch (error) { next(error); }
});

router.get('/:schoolId/invitations', async (req: AuthenticatedRequest, res, next) => {
  try {
    const schoolId = idSchema.parse(req.params.schoolId);
    await requireSchoolMembership(schoolId, principalSubject(req), ['OWNER', 'ADMIN']);
    const invitations = await prisma.schoolInvitation.findMany({
      where: { schoolId, status: { in: ['PENDING', 'EXPIRED', 'REVOKED'] } },
      orderBy: { createdAt: 'desc' }, take: 100,
      select: { id: true, email: true, username: true, intendedRole: true, status: true, expiresAt: true, createdAt: true }
    });
    res.json({ data: invitations.map(item => ({ ...item, status: item.status === 'PENDING' && item.expiresAt <= new Date() ? 'EXPIRED' : item.status })) });
  } catch (error) { next(error); }
});

router.delete('/:schoolId/invitations/:invitationId', async (req: AuthenticatedRequest, res, next) => {
  try {
    const schoolId = idSchema.parse(req.params.schoolId);
    const invitationId = idSchema.parse(req.params.invitationId);
    const actorSubject = principalSubject(req);
    await requireSchoolMembership(schoolId, actorSubject, ['OWNER', 'ADMIN']);
    const result = await prisma.schoolInvitation.updateMany({ where: { id: invitationId, schoolId, status: { in: ['PENDING', 'EXPIRED'] } }, data: { status: 'REVOKED' } });
    if (!result.count) throw new ApiError(404, 'PENDING_INVITATION_NOT_FOUND', 'This pending invitation could not be found.');
    await writeAudit({ schoolId, actorSubject, action: 'invitation.revoked', metadata: { invitationId } });
    res.json({ data: { invitationId, status: 'REVOKED' } });
  } catch (error) { next(error); }
});

router.post('/:schoolId/invitations/:invitationId/resend', async (req: AuthenticatedRequest, res, next) => {
  try {
    const schoolId = idSchema.parse(req.params.schoolId);
    const invitationId = idSchema.parse(req.params.invitationId);
    const actorSubject = principalSubject(req);
    await requireSchoolMembership(schoolId, actorSubject, ['OWNER', 'ADMIN']);
    const invitation = await prisma.schoolInvitation.findFirst({
      where: { id: invitationId, schoolId, status: { in: ['PENDING', 'EXPIRED'] } },
      select: { id: true, email: true, username: true, intendedRole: true }
    });
    if (!invitation) throw new ApiError(404, 'PENDING_INVITATION_NOT_FOUND', 'This pending invitation could not be found.');
    const token = randomBytes(32).toString('base64url');
    const expiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);
    await prisma.schoolInvitation.update({ where: { id: invitationId }, data: { tokenHash: createHash('sha256').update(token).digest('hex'), expiresAt, status: 'PENDING' } });
    const school = await prisma.school.findUnique({ where: { id: schoolId }, select: { name: true } });
    if (!school) throw new ApiError(404, 'SCHOOL_NOT_FOUND', 'This school is unavailable.');
    const emailDelivery = invitation.email ? await sendSchoolInvitationEmail({
      invitationId, invitedBySubject: actorSubject, recipientEmail: invitation.email, schoolName: school.name,
      intendedRole: invitation.intendedRole as 'ADMIN' | 'TEACHER' | 'STUDENT' | 'STAFF' | 'PARENT', token, expiresAt
    }) : { status: 'not_applicable' as const };
    await writeAudit({ schoolId, actorSubject, action: 'invitation.resent', metadata: { invitationId, emailDelivery: emailDelivery.status } });
    res.json({ data: { invitationId, expiresAt, inviteUrl: buildSchoolInvitationUrl(token), emailDelivery } });
  } catch (error) { next(error); }
});

router.get('/:schoolId/activity', async (req: AuthenticatedRequest, res, next) => {
  try {
    const schoolId = idSchema.parse(req.params.schoolId);
    await requireSchoolMembership(schoolId, principalSubject(req), ['OWNER', 'ADMIN']);
    const events = await prisma.schoolAuditEvent.findMany({
      where: { schoolId }, orderBy: { createdAt: 'desc' }, take: 100,
      select: { id: true, actorSubject: true, action: true, targetMembershipId: true, metadata: true, createdAt: true }
    });
    res.json({ data: events });
  } catch (error) { next(error); }
});

export const schoolAdminRouter = router;
