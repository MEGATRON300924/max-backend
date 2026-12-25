import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { Router } from 'express';
import { z } from 'zod';
import { prisma } from '../lib/prisma.js';
import { requireAuth } from '../middleware/auth.js';
import { ApiError } from '../middleware/errors.js';
import type { AuthenticatedRequest } from '../types/auth.js';
import { resolveEcosystemUser } from '../services/user.service.js';
import { requireSchoolMembership, type SchoolRole } from '../services/school-access.service.js';
import { env } from '../config/env.js';
import { publicSchoolLogoUrl } from '../services/school-settings.service.js';
import { buildSchoolInvitationUrl, sendSchoolInvitationEmail } from '../services/school-invitation-email.service.js';

const router = Router();
router.use(requireAuth);

const idSchema = z.string().uuid();
const inviteRoleSchema = z.enum(['ADMIN', 'TEACHER', 'STUDENT', 'STAFF', 'PARENT']);
const schoolNameSchema = z.string().trim().min(2).max(200);
const invitationExpiryMs = 7 * 24 * 60 * 60 * 1000;

export function schoolSlugBase(value: string) {
  return value.toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 70) || 'school';
}

export function hashSchoolInvitationToken(token: string) {
  return createHash('sha256').update(token).digest('hex');
}

function currentPrincipal(req: AuthenticatedRequest) {
  if (!req.auth?.subject) throw new ApiError(401, 'AUTH_REQUIRED', 'A signed-in MAX account is required');
  return req.auth;
}

export function schoolOrganisationAuthHeaders(input: {
  authorization?: string;
  cookie?: string;
  origin?: string;
}): Record<string, string> {
  if (input.authorization) return { Authorization: input.authorization };

  // MAX Auth owns the HttpOnly browser session. When Schools calls the
  // organisation API server-to-server, forward only the Schools access
  // cookie (never the refresh cookie or unrelated browser cookies), together
  // with the exact trusted browser Origin used by MAX Auth to select the
  // Schools OAuth client.
  const trustedOrigin = 'https://schools.max-ai.name.ng';
  if (input.origin !== trustedOrigin) {
    throw new ApiError(401, 'AUTH_REQUIRED', 'A signed-in MAX account is required');
  }

  const accessCookieName = '__Secure-max_schools_access';
  const accessCookie = (input.cookie ?? '').split(';').map((part) => part.trim()).find((part) => {
    const separator = part.indexOf('=');
    return separator > 0 && part.slice(0, separator).trim() === accessCookieName && part.slice(separator + 1).trim().length > 0;
  });
  if (!accessCookie) {
    throw new ApiError(401, 'AUTH_REQUIRED', 'A signed-in MAX account is required');
  }

  return { Cookie: accessCookie, Origin: trustedOrigin };
}

export function validateEducationOrganisation(business: Record<string, unknown>) {
  if (business.role !== 'OWNER') {
    throw new ApiError(403, 'ORGANISATION_OWNER_REQUIRED', 'Only the organisation owner can register a school workspace.');
  }
  if (String(business.businessType ?? '').trim().toUpperCase() !== 'EDUCATION') {
    throw new ApiError(400, 'EDUCATION_ORGANISATION_REQUIRED', 'The selected MAX organisation must be registered as an Education organisation.');
  }
  if (String(business.status ?? '').trim().toUpperCase() !== 'ACTIVE') {
    throw new ApiError(403, 'EDUCATION_ORGANISATION_INACTIVE', 'The selected Education organisation is not active.');
  }
  const verificationStatus = String(business.verificationStatus ?? '').trim().toUpperCase();
  // A school application is itself part of MAX's verification process. Requiring
  // the linked Education organisation to already be VERIFIED would prevent a
  // new school from ever submitting its first application.
  if (!['PENDING', 'VERIFIED'].includes(verificationStatus)) {
    throw new ApiError(403, 'EDUCATION_ORGANISATION_NOT_VERIFIED', 'This Education organisation is not eligible to submit a school application.');
  }
  return business;
}

async function requireEducationOrganisation(businessId: string, req: AuthenticatedRequest) {
  const authHeaders = schoolOrganisationAuthHeaders({
    authorization: req.get('authorization') || undefined,
    cookie: req.get('cookie') || undefined,
    origin: req.get('origin') || undefined
  });

  let response: Response;
  try {
    response = await fetch(`${env.MAX_AUTH_API_URL}/businesses/${encodeURIComponent(businessId)}`, {
      headers: { Accept: 'application/json', ...authHeaders },
      cache: 'no-store'
    });
  } catch {
    throw new ApiError(503, 'ORGANISATION_LOOKUP_UNAVAILABLE', 'MAX Organisation services are temporarily unavailable. Please try again.');
  }

  const payload = await response.json().catch(() => ({})) as {
    data?: { business?: Record<string, unknown> };
    business?: Record<string, unknown>;
    error?: { message?: string };
    message?: string;
  };
  const business = payload.data?.business ?? payload.business;
  if (!response.ok || !business) {
    throw new ApiError(response.status === 401 ? 401 : 403, 'ORGANISATION_ACCESS_DENIED', 'This MAX Account does not have access to the selected organisation.');
  }
  return validateEducationOrganisation(business);
}

function requireSchoolVerificationAdmin(req: AuthenticatedRequest) {
  const claims = currentPrincipal(req).claims;
  const scopes = Array.isArray(claims.scopes) ? claims.scopes : [];
  const roles = Array.isArray(claims.roles) ? claims.roles : [];
  const platformRole = typeof claims.platform_role === 'string' ? claims.platform_role : '';
  const authUser = claims.user && typeof claims.user === 'object' ? claims.user as Record<string, unknown> : {};
  const allowed = authUser.isAdmin === true || scopes.includes('schools:verify') || roles.some((role) => ['MAX_ADMIN', 'SUPER_ADMIN'].includes(String(role).toUpperCase())) || ['MAX_ADMIN', 'SUPER_ADMIN'].includes(platformRole.toUpperCase());
  if (!allowed) throw new ApiError(403, 'SCHOOL_VERIFICATION_ADMIN_REQUIRED', 'A MAX platform administrator is required to review school applications');
}

async function requireSchoolRole(schoolId: string, req: AuthenticatedRequest, roles: SchoolRole[], allowPending = false) {
  const principal = currentPrincipal(req);
  const membership = await requireSchoolMembership(schoolId, principal.subject, roles);
  const school = await prisma.school.findFirst({
    where: { id: schoolId, ...(allowPending ? { status: { in: ['ACTIVE', 'PENDING_REVIEW'] } } : { status: 'ACTIVE' }) },
    select: { id: true, name: true, slug: true, status: true, deploymentMode: true, settings: true }
  });
  if (!school) throw new ApiError(404, 'SCHOOL_NOT_FOUND', 'This school is unavailable');
  return { principal, membership, school };
}

router.get('/', async (req: AuthenticatedRequest, res, next) => {
  try {
    const principal = currentPrincipal(req);
    const memberships = await prisma.schoolMembership.findMany({
      where: { authSubject: principal.subject, status: 'ACTIVE', school: { status: 'ACTIVE' } },
      orderBy: { createdAt: 'asc' },
      select: {
        id: true, role: true, status: true, createdAt: true,
        school: { select: { id: true, name: true, slug: true, status: true, deploymentMode: true, settings: true } }
      }
    });
    res.json({ data: memberships.map((membership) => {
      const { settings, ...school } = membership.school;
      const organisation = settings && typeof settings === 'object' && !Array.isArray(settings)
        ? (settings as Record<string, unknown>).organisation ?? null
        : null;
      return { ...membership, school: { ...school, organisation, logoUrl: publicSchoolLogoUrl(settings) } };
    }) });
  } catch (error) { next(error); }
});

router.get('/applications/mine', async (req: AuthenticatedRequest, res, next) => {
  try {
    const principal = currentPrincipal(req);
    const applications = await prisma.school.findMany({
      where: { memberships: { some: { authSubject: principal.subject, role: 'OWNER' } } },
      orderBy: { createdAt: 'desc' },
      select: { id: true, name: true, slug: true, status: true, applicationContactEmail: true, applicationWebsite: true, applicationAddress: true, institutionType: true, verificationDocumentUrl: true, reviewNotes: true, reviewedAt: true, createdAt: true }
    });
    res.json({ data: applications });
  } catch (error) { next(error); }
});

router.get('/applications/pending', async (req: AuthenticatedRequest, res, next) => {
  try {
    requireSchoolVerificationAdmin(req);
    const applications = await prisma.school.findMany({
      where: { status: 'PENDING_REVIEW' },
      orderBy: { createdAt: 'asc' },
      select: { id: true, name: true, slug: true, applicationContactEmail: true, applicationWebsite: true, applicationAddress: true, institutionType: true, verificationDocumentUrl: true, createdAt: true }
    });
    res.json({ data: applications });
  } catch (error) { next(error); }
});

router.post('/', async (req: AuthenticatedRequest, res, next) => {
  try {
    const input = z.object({
      name: schoolNameSchema,
      contactEmail: z.string().trim().email().max(255),
      website: z.string().trim().url().max(500).optional().or(z.literal('')),
      address: z.string().trim().min(5).max(300),
      institutionType: z.string().trim().min(2).max(80),
      verificationDocumentUrl: z.string().trim().url().max(1000),
      businessId: z.string().uuid()
    }).parse(req.body);
    const principal = currentPrincipal(req);
    const organisation = await requireEducationOrganisation(input.businessId, req);
    await resolveEcosystemUser(principal);
    const school = await prisma.$transaction(async (tx) => {
      const created = await tx.school.create({
        data: {
          name: input.name,
          slug: schoolSlugBase(input.name) + '-' + randomUUID().slice(0, 8),
          status: 'PENDING_REVIEW',
          submittedBySubject: principal.subject,
          applicationContactEmail: input.contactEmail,
          applicationWebsite: input.website || null,
          applicationAddress: input.address,
          institutionType: input.institutionType,
          verificationDocumentUrl: input.verificationDocumentUrl,
          settings: {
            organisation: {
              provider: 'MAX_AUTH',
              businessId: String(organisation.id),
              businessReference: String(organisation.businessId ?? ''),
              displayName: String(organisation.displayName ?? input.name),
              businessType: 'EDUCATION'
            }
          }
        }
      });
      await tx.schoolMembership.create({
        data: { schoolId: created.id, authSubject: principal.subject, role: 'OWNER', status: 'ACTIVE' }
      });
      await tx.schoolAuditEvent.create({
        data: { schoolId: created.id, actorSubject: principal.subject, action: 'school.created', metadata: { name: created.name } }
      });
      return created;
    });
    res.status(201).json({ data: { id: school.id, name: school.name, slug: school.slug, status: school.status, role: 'OWNER', organisation: { id: String(organisation.id), displayName: String(organisation.displayName ?? input.name), role: 'OWNER', verificationStatus: String(organisation.verificationStatus ?? 'PENDING') } } });
  } catch (error) { next(error); }
});

router.post('/:schoolId/join-links', async (req: AuthenticatedRequest, res, next) => {
  try {
    const schoolId = idSchema.parse(req.params.schoolId);
    const input = z.object({ maxUses: z.number().int().min(1).max(10000).default(500) }).parse(req.body ?? {});
    const { principal, school } = await requireSchoolRole(schoolId, req, ['OWNER', 'ADMIN'], true);
    const token = randomBytes(32).toString('base64url');
    const expiresAt = new Date(Date.now() + 90 * 24 * 60 * 60 * 1000);
    const joinLink = await prisma.schoolJoinLink.create({
      data: {
        schoolId, tokenHash: hashSchoolInvitationToken(token),
        createdBySubject: principal.subject, expiresAt, maxUses: input.maxUses
      },
      select: { id: true, expiresAt: true, maxUses: true, useCount: true, createdAt: true }
    });
    await prisma.schoolAuditEvent.create({
      data: { schoolId, actorSubject: principal.subject, action: 'join_link.created', metadata: { joinLinkId: joinLink.id, maxUses: input.maxUses, expiresAt } }
    });
    res.status(201).json({ data: { ...joinLink, token, school: { id: school.id, name: school.name, slug: school.slug }, role: 'STUDENT' } });
  } catch (error) { next(error); }
});

router.post('/join/:token', async (req: AuthenticatedRequest, res, next) => {
  try {
    const input = z.object({ token: z.string().min(32).max(256) }).parse({ token: req.params.token });
    const principal = currentPrincipal(req);
    if (!principal.email) throw new ApiError(403, 'ACCOUNT_EMAIL_REQUIRED', 'Add an email address to your MAX Account before joining a school');
    const user = await resolveEcosystemUser(principal);
    const link = await prisma.schoolJoinLink.findUnique({
      where: { tokenHash: hashSchoolInvitationToken(input.token) },
      include: { school: { select: { id: true, name: true, slug: true, status: true } } }
    });
    if (!link || link.revokedAt || link.expiresAt <= new Date()) {
      throw new ApiError(404, 'SCHOOL_JOIN_LINK_INVALID', 'This school joining link is invalid, expired or revoked');
    }
    if (link.school.status !== 'ACTIVE') throw new ApiError(410, 'SCHOOL_NOT_APPROVED', 'This school is awaiting MAX verification and is not accepting students yet');
    const existing = await prisma.schoolMembership.findUnique({
      where: { schoolId_authSubject: { schoolId: link.schoolId, authSubject: principal.subject } }
    });
    if (existing?.status === 'ACTIVE') throw new ApiError(409, 'SCHOOL_MEMBERSHIP_EXISTS', 'Your MAX Account already belongs to this school');
    const joined = await prisma.$transaction(async (tx) => {
      const claimed = await tx.schoolJoinLink.updateMany({
        where: {
          id: link.id, revokedAt: null, expiresAt: { gt: new Date() },
          OR: [{ maxUses: null }, { useCount: { lt: link.maxUses ?? 0 } }]
        },
        data: { useCount: { increment: 1 } }
      });
      if (claimed.count !== 1) throw new ApiError(410, 'SCHOOL_JOIN_LINK_LIMIT_REACHED', 'This school joining link has reached its usage limit or expired');
      const membership = await tx.schoolMembership.upsert({
        where: { schoolId_authSubject: { schoolId: link.schoolId, authSubject: principal.subject } },
        create: { schoolId: link.schoolId, authSubject: principal.subject, role: 'STUDENT', status: 'ACTIVE' },
        update: { role: 'STUDENT', status: 'ACTIVE' }
      });
      await tx.studentProfile.upsert({
        where: { membershipId: membership.id },
        create: { membershipId: membership.id },
        update: {}
      });
      await tx.schoolAuditEvent.create({
        data: { schoolId: link.schoolId, actorSubject: principal.subject, action: 'student.joined_via_link', targetMembershipId: membership.id, metadata: { joinLinkId: link.id } }
      });
      return membership;
    });
    res.status(200).json({ data: { school: link.school, membership: { id: joined.id, role: joined.role, status: joined.status }, accountId: user.id } });
  } catch (error) { next(error); }
});

router.post('/invitations/accept', async (req: AuthenticatedRequest, res, next) => {
  try {
    const input = z.object({ token: z.string().min(32).max(256) }).parse(req.body);
    const principal = currentPrincipal(req);
    const user = await resolveEcosystemUser(principal);
    const invitation = await prisma.schoolInvitation.findUnique({
      where: { tokenHash: hashSchoolInvitationToken(input.token) },
      include: { school: { select: { id: true, name: true, status: true } } }
    });
    if (!invitation || invitation.status !== 'PENDING') {
      throw new ApiError(404, 'INVITATION_NOT_FOUND', 'This invitation is invalid, expired, or has already been used');
    }
    if (invitation.expiresAt <= new Date()) {
      await prisma.schoolInvitation.update({ where: { id: invitation.id }, data: { status: 'EXPIRED' } });
      throw new ApiError(410, 'INVITATION_EXPIRED', 'This school invitation has expired');
    }
    if (invitation.school.status !== 'ACTIVE') throw new ApiError(410, 'SCHOOL_UNAVAILABLE', 'This school is not accepting invitations');
    const emailMatches = Boolean(invitation.email && principal.email &&
      invitation.email.toLowerCase() === principal.email.toLowerCase());
    const usernameMatches = Boolean(invitation.username && principal.username &&
      invitation.username.toLowerCase() === principal.username.toLowerCase());
    if (!emailMatches && !usernameMatches) {
      throw new ApiError(403, 'INVITATION_ACCOUNT_MISMATCH', 'Sign in with the MAX Account whose email address or username received this invitation');
    }
    const existing = await prisma.schoolMembership.findUnique({
      where: { schoolId_authSubject: { schoolId: invitation.schoolId, authSubject: principal.subject } }
    });
    if (existing?.status === 'ACTIVE') throw new ApiError(409, 'SCHOOL_MEMBERSHIP_EXISTS', 'This MAX account already belongs to the school');

    const membership = await prisma.$transaction(async (tx) => {
      const claimed = await tx.schoolInvitation.updateMany({
        where: { id: invitation.id, status: 'PENDING', expiresAt: { gt: new Date() } },
        data: { status: 'ACCEPTED', acceptedAt: new Date() }
      });
      if (claimed.count !== 1) throw new ApiError(409, 'INVITATION_ALREADY_USED', 'This invitation has already been accepted or revoked');
      const joined = await tx.schoolMembership.upsert({
        where: { schoolId_authSubject: { schoolId: invitation.schoolId, authSubject: principal.subject } },
        create: {
          schoolId: invitation.schoolId, authSubject: principal.subject,
          role: invitation.intendedRole, status: 'ACTIVE'
        },
        update: { role: invitation.intendedRole, status: 'ACTIVE' }
      });
      if (invitation.intendedRole === 'STUDENT') {
        await tx.studentProfile.upsert({
          where: { membershipId: joined.id },
          create: { membershipId: joined.id },
          update: {}
        });
      } else if (invitation.intendedRole === 'TEACHER') {
        await tx.teacherProfile.upsert({
          where: { membershipId: joined.id },
          create: { membershipId: joined.id },
          update: {}
        });
      }
      await tx.schoolAuditEvent.create({
        data: { schoolId: invitation.schoolId, actorSubject: principal.subject, action: 'invitation.accepted', targetMembershipId: joined.id, metadata: { invitationId: invitation.id, role: invitation.intendedRole } }
      });
      return joined;
    });
    res.status(200).json({
      data: { school: invitation.school, membership: { id: membership.id, role: membership.role, status: membership.status }, accountId: user.id }
    });
  } catch (error) { next(error); }
});

router.post('/:schoolId/review', async (req: AuthenticatedRequest, res, next) => {
  try {
    requireSchoolVerificationAdmin(req);
    const schoolId = idSchema.parse(req.params.schoolId);
    const input = z.object({ decision: z.enum(['APPROVE', 'REJECT']), notes: z.string().trim().max(2000).optional() }).parse(req.body);
    const principal = currentPrincipal(req);
    const existing = await prisma.school.findUnique({ where: { id: schoolId }, select: { id: true, status: true } });
    if (!existing || existing.status !== 'PENDING_REVIEW') throw new ApiError(409, 'SCHOOL_APPLICATION_NOT_PENDING', 'Only pending school applications can be reviewed');
    const school = await prisma.school.update({
      where: { id: schoolId },
      data: { status: input.decision === 'APPROVE' ? 'ACTIVE' : 'REJECTED', reviewNotes: input.notes || null, reviewedAt: new Date(), reviewedBySubject: principal.subject },
      select: { id: true, name: true, status: true, reviewNotes: true, reviewedAt: true }
    });
    res.json({ data: school });
  } catch (error) { next(error); }
});

router.get('/:schoolId', async (req: AuthenticatedRequest, res, next) => {
  try {
    const schoolId = idSchema.parse(req.params.schoolId);
    const { membership, school } = await requireSchoolRole(schoolId, req, ['OWNER', 'ADMIN', 'TEACHER', 'STUDENT', 'STAFF', 'PARENT']);
    const { settings, ...publicSchool } = school;
    const student = membership.role === 'STUDENT'
      ? await prisma.studentProfile.findUnique({
          where: { membershipId: membership.id },
          select: {
            studentNumber: true,
            matriculationNumber: true,
            classroom: { select: { id: true, name: true, department: true } }
          }
        })
      : null;
    res.json({ data: {
      ...publicSchool,
      logoUrl: publicSchoolLogoUrl(settings),
      membership: { id: membership.id, role: membership.role, status: membership.status },
      ...(membership.role === 'STUDENT' ? {
        student: {
          studentNumber: student?.studentNumber ?? null,
          matriculationNumber: student?.matriculationNumber ?? null,
          department: student?.classroom?.department ?? null,
          classroom: student?.classroom ? { id: student.classroom.id, name: student.classroom.name } : null
        }
      } : {})
    } });
  } catch (error) { next(error); }
});

router.post('/:schoolId/invitations', async (req: AuthenticatedRequest, res, next) => {
  try {
    const schoolId = idSchema.parse(req.params.schoolId);
    const input = z.object({
      email: z.string().trim().email().max(255).optional(),
      username: z.preprocess(
        value => typeof value === 'string' ? value.trim().replace(/^@/, '') : value,
        z.string().min(3).max(32).regex(/^[a-zA-Z0-9_.]+$/)
      ).optional(),
      role: inviteRoleSchema
    }).refine(value => Boolean(value.email) !== Boolean(value.username), {
      message: 'Provide exactly one recipient: email or MAX username'
    }).parse(req.body);
    const { principal, membership } = await requireSchoolRole(schoolId, req, ['OWNER', 'ADMIN', 'TEACHER'], true);
    if (membership.role === 'TEACHER' && input.role !== 'STUDENT') {
      throw new ApiError(403, 'INVITATION_ROLE_NOT_ALLOWED', 'Teachers can invite students to their school');
    }
    const school = await prisma.school.findFirst({
      where: { id: schoolId, status: 'ACTIVE' },
      select: { name: true }
    });
    if (!school) throw new ApiError(404, 'SCHOOL_NOT_FOUND', 'This school is unavailable');
    const email = input.email?.toLowerCase();
    const username = input.username?.replace(/^@/, '').toLowerCase();
    const recipient = email ? { email } : { username };
    const token = randomBytes(32).toString('base64url');
    const invitation = await prisma.$transaction(async (tx) => {
      await tx.schoolInvitation.updateMany({
        where: { schoolId, ...recipient, status: 'PENDING' },
        data: { status: 'REVOKED' }
      });
      const created = await tx.schoolInvitation.create({
        data: {
          schoolId, email: email ?? null, username: username ?? null,
          intendedRole: input.role, tokenHash: hashSchoolInvitationToken(token),
          invitedBySubject: principal.subject, expiresAt: new Date(Date.now() + invitationExpiryMs)
        },
        select: { id: true, email: true, username: true, intendedRole: true, status: true, expiresAt: true, createdAt: true }
      });
      await tx.schoolAuditEvent.create({
        data: { schoolId, actorSubject: principal.subject, action: 'invitation.created', metadata: { invitationId: created.id, role: input.role, recipientType: email ? 'email' : 'username' } }
      });
      return created;
    });
    // The raw token is returned once; only its SHA-256 hash is stored.
    // Email delivery is delegated to MAX Auth so MAX Schools reuses the
    // existing verified Resend sender and never handles provider credentials.
    const inviteUrl = buildSchoolInvitationUrl(token);
    const emailDelivery = email
      ? await sendSchoolInvitationEmail({
          invitationId: invitation.id,
          invitedBySubject: principal.subject,
          recipientEmail: email,
          schoolName: school.name,
          intendedRole: input.role,
          token,
          expiresAt: invitation.expiresAt
        })
      : { status: 'not_applicable' as const };
    res.status(201).json({ data: { ...invitation, token, inviteUrl, emailDelivery } });
  } catch (error) { next(error); }
});

router.get('/:schoolId/members', async (req: AuthenticatedRequest, res, next) => {
  try {
    const schoolId = idSchema.parse(req.params.schoolId);
    await requireSchoolRole(schoolId, req, ['OWNER', 'ADMIN']);
    const includeInactive = req.query.includeInactive === 'true';
    const members = await prisma.schoolMembership.findMany({
      where: { schoolId, status: includeInactive ? { in: ['ACTIVE', 'LEFT'] } : 'ACTIVE' },
      orderBy: [{ role: 'asc' }, { createdAt: 'asc' }],
      select: {
        id: true, role: true, status: true, createdAt: true,
        user: { select: { authSubject: true, email: true, displayName: true, avatarUrl: true } },
        student: { select: { id: true, studentNumber: true, matriculationNumber: true, classroomId: true } },
        teacher: { select: { id: true, staffNumber: true, department: true } }
      }
    });
    res.json({ data: members });
  } catch (error) { next(error); }
});

router.get('/:schoolId/academic-years', async (req: AuthenticatedRequest, res, next) => {
  try {
    const schoolId = idSchema.parse(req.params.schoolId);
    await requireSchoolRole(schoolId, req, ['OWNER', 'ADMIN', 'TEACHER', 'STUDENT']);
    const years = await prisma.academicYear.findMany({
      where: { schoolId },
      orderBy: [{ startDate: 'desc' }, { createdAt: 'desc' }]
    });
    res.json({ data: years });
  } catch (error) { next(error); }
});

router.post('/:schoolId/academic-years', async (req: AuthenticatedRequest, res, next) => {
  try {
    const schoolId = idSchema.parse(req.params.schoolId);
    const input = z.object({
      name: z.string().trim().min(2).max(100),
      startDate: z.coerce.date(),
      endDate: z.coerce.date(),
      status: z.enum(['PLANNED', 'ACTIVE', 'COMPLETED']).default('PLANNED')
    }).refine(value => value.endDate > value.startDate, { message: 'End date must be after start date' }).parse(req.body);
    await requireSchoolRole(schoolId, req, ['OWNER', 'ADMIN']);
    const year = await prisma.academicYear.create({
      data: { schoolId, name: input.name, startDate: input.startDate, endDate: input.endDate, status: input.status }
    });
    res.status(201).json({ data: year });
  } catch (error) { next(error); }
});

router.get('/:schoolId/classrooms', async (req: AuthenticatedRequest, res, next) => {
  try {
    const schoolId = idSchema.parse(req.params.schoolId);
    const { membership } = await requireSchoolRole(schoolId, req, ['OWNER', 'ADMIN', 'TEACHER', 'STUDENT']);
    const where = membership.role === 'STUDENT'
      ? { schoolId, studentProfiles: { some: { membershipId: membership.id } } }
      : { schoolId };
    const classrooms = await prisma.classroom.findMany({
      where,
      orderBy: [{ gradeLevel: 'asc' }, { name: 'asc' }],
      include: {
        academicYear: { select: { id: true, name: true, status: true } },
        _count: { select: { studentProfiles: true, classSubjects: true } },
        classSubjects: { include: { subject: { select: { id: true, code: true, name: true, gradeLevel: true } } } }
      }
    });
    res.json({ data: classrooms });
  } catch (error) { next(error); }
});

router.post('/:schoolId/classrooms', async (req: AuthenticatedRequest, res, next) => {
  try {
    const schoolId = idSchema.parse(req.params.schoolId);
    const input = z.object({
      academicYearId: idSchema,
      name: z.string().trim().min(1).max(120),
      gradeLevel: z.string().trim().max(80).optional(),
      section: z.string().trim().max(80).optional(),
      department: z.string().trim().max(120).optional()
    }).parse(req.body);
    await requireSchoolRole(schoolId, req, ['OWNER', 'ADMIN', 'TEACHER']);
    const year = await prisma.academicYear.findFirst({ where: { id: input.academicYearId, schoolId } });
    if (!year) throw new ApiError(404, 'ACADEMIC_YEAR_NOT_FOUND', 'The selected academic year does not belong to this school');
    const classroom = await prisma.classroom.create({
      data: { schoolId, academicYearId: input.academicYearId, name: input.name, gradeLevel: input.gradeLevel, section: input.section, department: input.department }
    });
    res.status(201).json({ data: classroom });
  } catch (error) { next(error); }
});

router.get('/:schoolId/subjects', async (req: AuthenticatedRequest, res, next) => {
  try {
    const schoolId = idSchema.parse(req.params.schoolId);
    await requireSchoolRole(schoolId, req, ['OWNER', 'ADMIN', 'TEACHER', 'STUDENT']);
    const subjects = await prisma.subject.findMany({
      where: { schoolId },
      orderBy: [{ gradeLevel: 'asc' }, { name: 'asc' }],
      include: { _count: { select: { classSubjects: true } } }
    });
    res.json({ data: subjects });
  } catch (error) { next(error); }
});

router.post('/:schoolId/subjects', async (req: AuthenticatedRequest, res, next) => {
  try {
    const schoolId = idSchema.parse(req.params.schoolId);
    const input = z.object({
      name: z.string().trim().min(1).max(120),
      code: z.string().trim().max(40).optional(),
      gradeLevel: z.string().trim().max(80).optional()
    }).parse(req.body);
    await requireSchoolRole(schoolId, req, ['OWNER', 'ADMIN', 'TEACHER']);
    const subject = await prisma.subject.create({ data: { schoolId, ...input } });
    res.status(201).json({ data: subject });
  } catch (error) { next(error); }
});

router.post('/:schoolId/classrooms/:classroomId/subjects', async (req: AuthenticatedRequest, res, next) => {
  try {
    const schoolId = idSchema.parse(req.params.schoolId);
    const classroomId = idSchema.parse(req.params.classroomId);
    const input = z.object({ subjectId: idSchema, teacherSubject: z.string().trim().min(1).optional() }).parse(req.body);
    await requireSchoolRole(schoolId, req, ['OWNER', 'ADMIN', 'TEACHER']);
    const [classroom, subject] = await Promise.all([
      prisma.classroom.findFirst({ where: { id: classroomId, schoolId }, select: { id: true } }),
      prisma.subject.findFirst({ where: { id: input.subjectId, schoolId }, select: { id: true } })
    ]);
    if (!classroom || !subject) throw new ApiError(404, 'CLASS_SUBJECT_NOT_FOUND', 'The classroom or subject was not found in this school');
    if (input.teacherSubject) {
      await requireSchoolMembership(schoolId, input.teacherSubject, ['OWNER', 'ADMIN', 'TEACHER']);
    }
    const link = await prisma.classroomSubject.upsert({
      where: { classroomId_subjectId: { classroomId, subjectId: input.subjectId } },
      create: { classroomId, subjectId: input.subjectId, teacherSubject: input.teacherSubject },
      update: { teacherSubject: input.teacherSubject }
    });
    res.status(201).json({ data: link });
  } catch (error) { next(error); }
});

router.put('/:schoolId/classrooms/:classroomId/students/:membershipId', async (req: AuthenticatedRequest, res, next) => {
  try {
    const schoolId = idSchema.parse(req.params.schoolId);
    const classroomId = idSchema.parse(req.params.classroomId);
    const membershipId = idSchema.parse(req.params.membershipId);
    await requireSchoolRole(schoolId, req, ['OWNER', 'ADMIN', 'TEACHER']);
    const [classroom, student] = await Promise.all([
      prisma.classroom.findFirst({ where: { id: classroomId, schoolId }, select: { id: true } }),
      prisma.schoolMembership.findFirst({ where: { id: membershipId, schoolId, role: 'STUDENT', status: 'ACTIVE' }, select: { id: true } })
    ]);
    if (!classroom || !student) throw new ApiError(404, 'CLASS_ENROLMENT_TARGET_NOT_FOUND', 'The classroom or active student membership was not found');
    const profile = await prisma.studentProfile.upsert({
      where: { membershipId },
      create: { membershipId, classroomId },
      update: { classroomId }
    });
    res.json({ data: profile });
  } catch (error) { next(error); }
});

export const schoolsRouter = router;
