import { Router } from 'express';
import { z } from 'zod';
import type { Prisma } from '@prisma/client';
import { prisma } from '../lib/prisma.js';
import { requireAuth } from '../middleware/auth.js';
import { ApiError } from '../middleware/errors.js';
import type { AuthenticatedRequest } from '../types/auth.js';
import { resolveEcosystemUser } from '../services/user.service.js';
import { requireSchoolMembership } from '../services/school-access.service.js';

const router = Router();
router.use(requireAuth);

const idSchema = z.string().uuid();
const defaultFields = [
  { key: 'fullName', label: 'Full name', type: 'text', required: true, maxLength: 200 },
  { key: 'schoolId', label: 'School ID', type: 'text', required: true, maxLength: 100 },
  { key: 'schoolEmail', label: 'School email', type: 'email', required: false, maxLength: 255 },
  { key: 'matriculationNumber', label: 'Matriculation number', type: 'text', required: false, maxLength: 100 }
] as const;

const fieldSchema = z.object({
  key: z.string().trim().min(1).max(40).regex(/^[a-zA-Z][a-zA-Z0-9_]*$/),
  label: z.string().trim().min(1).max(80),
  type: z.enum(['text', 'email', 'select', 'date']),
  required: z.boolean().default(false),
  helpText: z.string().trim().max(240).optional(),
  maxLength: z.number().int().min(1).max(500).optional(),
  options: z.array(z.string().trim().min(1).max(100)).max(50).optional()
}).superRefine((field, ctx) => {
  if (field.type === 'select' && (!field.options || field.options.length < 1)) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Select fields must include at least one option', path: ['options'] });
  }
  if (field.type !== 'select' && field.options?.length) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Only select fields may include options', path: ['options'] });
  }
});

const formSchema = z.object({
  title: z.string().trim().min(2).max(100).default('School membership application'),
  description: z.string().trim().max(500).optional(),
  fields: z.array(fieldSchema).min(1).max(12)
}).superRefine((form, ctx) => {
  const keys = form.fields.map(field => field.key);
  if (new Set(keys).size !== keys.length) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Form field keys must be unique', path: ['fields'] });
  }
});

function principalOf(req: AuthenticatedRequest) {
  if (!req.auth?.subject) throw new ApiError(401, 'AUTH_REQUIRED', 'A signed-in MAX account is required');
  return req.auth;
}

export function defaultSchoolMembershipForm() {
  return { title: 'School membership application', description: 'Provide the details requested by your school.', fields: defaultFields };
}

function getMembershipForm(settings: Prisma.JsonValue | null | undefined) {
  if (!settings || typeof settings !== 'object' || Array.isArray(settings)) return defaultSchoolMembershipForm();
  const raw = (settings as Prisma.JsonObject).membershipForm;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return defaultSchoolMembershipForm();
  const parsed = formSchema.safeParse(raw);
  return parsed.success ? parsed.data : defaultSchoolMembershipForm();
}

type MembershipField = { key: string; label: string; type: 'text' | 'email' | 'select' | 'date'; required: boolean; maxLength?: number; options?: readonly string[] };
type MembershipForm = { title: string; description?: string; fields: readonly MembershipField[] };

export function validateSchoolMembershipAnswers(
  form: MembershipForm,
  rawAnswers: Record<string, unknown>
) {
  const allowed = new Set(form.fields.map(field => field.key));
  for (const key of Object.keys(rawAnswers)) {
    if (!allowed.has(key)) throw new ApiError(400, 'UNKNOWN_MEMBERSHIP_FIELD', 'The application contains an unsupported field');
  }
  const answers: Record<string, string> = {};
  for (const field of form.fields) {
    const raw = rawAnswers[field.key];
    const value = typeof raw === 'string' ? raw.trim() : raw == null ? '' : String(raw).trim();
    if (!value) {
      if (field.required) throw new ApiError(400, 'MEMBERSHIP_FIELD_REQUIRED', `${field.label} is required`);
      continue;
    }
    if (value.length > (field.maxLength ?? 500)) {
      throw new ApiError(400, 'MEMBERSHIP_FIELD_TOO_LONG', `${field.label} is too long`);
    }
    if (field.type === 'email' && !z.string().email().safeParse(value).success) {
      throw new ApiError(400, 'MEMBERSHIP_FIELD_INVALID', `${field.label} must be a valid email address`);
    }
    if (field.type === 'date' && !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
      throw new ApiError(400, 'MEMBERSHIP_FIELD_INVALID', `${field.label} must be a date in YYYY-MM-DD format`);
    }
    if (field.type === 'select' && !field.options?.includes(value)) {
      throw new ApiError(400, 'MEMBERSHIP_FIELD_INVALID', `Choose a valid option for ${field.label}`);
    }
    answers[field.key] = value;
  }
  return answers;
}

function schoolSettings(value: Prisma.JsonValue | null): Prisma.JsonObject {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Prisma.JsonObject
    : {};
}

router.get('/directory', async (req: AuthenticatedRequest, res, next) => {
  try {
    principalOf(req);
    const query = z.string().trim().max(100).optional().parse(req.query.q);
    const cursor = z.coerce.number().int().min(0).max(10000).default(0).parse(req.query.offset);
    const schools = await prisma.school.findMany({
      where: {
        status: 'ACTIVE',
        ...(query ? { name: { contains: query, mode: 'insensitive' } } : {})
      },
      orderBy: { name: 'asc' },
      skip: cursor,
      take: 20,
      select: { id: true, name: true, slug: true, applicationAddress: true, institutionType: true }
    });
    res.json({ data: schools, pagination: { offset: cursor, limit: 20, hasMore: schools.length === 20 } });
  } catch (error) { next(error); }
});

router.get('/:schoolId/membership-form', async (req: AuthenticatedRequest, res, next) => {
  try {
    principalOf(req);
    const schoolId = idSchema.parse(req.params.schoolId);
    const school = await prisma.school.findFirst({
      where: { id: schoolId, status: 'ACTIVE' },
      select: { id: true, name: true, settings: true }
    });
    if (!school) throw new ApiError(404, 'SCHOOL_NOT_FOUND', 'This school is not available');
    res.json({ data: { school: { id: school.id, name: school.name }, form: getMembershipForm(school.settings) } });
  } catch (error) { next(error); }
});

router.put('/:schoolId/membership-form', async (req: AuthenticatedRequest, res, next) => {
  try {
    const schoolId = idSchema.parse(req.params.schoolId);
    await requireSchoolMembership(schoolId, principalOf(req).subject, ['OWNER', 'ADMIN']);
    const form = formSchema.parse(req.body);
    const school = await prisma.school.findFirst({ where: { id: schoolId, status: 'ACTIVE' }, select: { id: true, settings: true } });
    if (!school) throw new ApiError(404, 'SCHOOL_NOT_FOUND', 'This school is not available');
    const updated = await prisma.school.update({
      where: { id: schoolId },
      data: { settings: { ...schoolSettings(school.settings), membershipForm: form } as Prisma.InputJsonValue },
      select: { id: true, name: true, updatedAt: true }
    });
    res.json({ data: { school: updated, form } });
  } catch (error) { next(error); }
});

router.post('/:schoolId/membership-applications', async (req: AuthenticatedRequest, res, next) => {
  try {
    const principal = principalOf(req);
    const schoolId = idSchema.parse(req.params.schoolId);
    const input = z.object({ answers: z.record(z.string(), z.unknown()) }).parse(req.body);
    const school = await prisma.school.findFirst({
      where: { id: schoolId, status: 'ACTIVE' },
      select: { id: true, name: true, settings: true }
    });
    if (!school) throw new ApiError(404, 'SCHOOL_NOT_FOUND', 'This school is not accepting membership applications');
    const existingMembership = await prisma.schoolMembership.findUnique({
      where: { schoolId_authSubject: { schoolId, authSubject: principal.subject } },
      select: { status: true }
    });
    if (existingMembership?.status === 'ACTIVE') {
      throw new ApiError(409, 'SCHOOL_MEMBERSHIP_EXISTS', 'Your MAX account already belongs to this school');
    }
    if (existingMembership?.status === 'SUSPENDED') {
      throw new ApiError(403, 'SCHOOL_MEMBERSHIP_SUSPENDED', 'Contact your school administrator about this membership');
    }
    const form = getMembershipForm(school.settings);
    const answers = validateSchoolMembershipAnswers(form, input.answers);
    const user = await resolveEcosystemUser(principal);
    const applicantName = answers.fullName || principal.name || principal.username || 'MAX Account holder';
    try {
      const application = await prisma.schoolMembershipApplication.create({
        data: { schoolId, authSubject: principal.subject, applicantName, answers },
        select: { id: true, schoolId: true, status: true, applicantName: true, createdAt: true }
      });
      await prisma.auditEvent.create({
        data: {
          userId: user.id, eventType: 'SCHOOL_MEMBERSHIP_APPLICATION', action: 'SUBMIT',
          resourceType: 'school_membership_application', resourceId: application.id, status: 'SUCCESS',
          metadata: { schoolId }
        }
      });
      res.status(201).json({ data: { ...application, school: { id: school.id, name: school.name } } });
    } catch (error) {
      if (error && typeof error === 'object' && 'code' in error && error.code === 'P2002') {
        throw new ApiError(409, 'SCHOOL_APPLICATION_PENDING', 'You already have a pending application for this school');
      }
      throw error;
    }
  } catch (error) { next(error); }
});

router.get('/membership-applications/mine', async (req: AuthenticatedRequest, res, next) => {
  try {
    const principal = principalOf(req);
    const applications = await prisma.schoolMembershipApplication.findMany({
      where: { authSubject: principal.subject },
      orderBy: { createdAt: 'desc' },
      select: {
        id: true, status: true, applicantName: true, reviewNotes: true, reviewedAt: true, createdAt: true,
        school: { select: { id: true, name: true, slug: true } }
      }
    });
    res.json({ data: applications });
  } catch (error) { next(error); }
});

router.get('/:schoolId/membership-applications', async (req: AuthenticatedRequest, res, next) => {
  try {
    const schoolId = idSchema.parse(req.params.schoolId);
    await requireSchoolMembership(schoolId, principalOf(req).subject, ['OWNER', 'ADMIN']);
    const status = z.enum(['PENDING', 'APPROVED', 'REJECTED', 'WITHDRAWN']).optional().parse(req.query.status);
    const applications = await prisma.schoolMembershipApplication.findMany({
      where: { schoolId, ...(status ? { status } : {}) },
      orderBy: { createdAt: 'asc' },
      select: {
        id: true, applicantName: true, answers: true, requestedRole: true, status: true,
        reviewNotes: true, reviewedAt: true, createdAt: true,
        user: { select: { username: true, displayName: true, avatarUrl: true } }
      }
    });
    res.json({ data: applications });
  } catch (error) { next(error); }
});

router.patch('/:schoolId/membership-applications/:applicationId', async (req: AuthenticatedRequest, res, next) => {
  try {
    const principal = principalOf(req);
    const schoolId = idSchema.parse(req.params.schoolId);
    const applicationId = idSchema.parse(req.params.applicationId);
    await requireSchoolMembership(schoolId, principal.subject, ['OWNER', 'ADMIN']);
    const input = z.object({
      decision: z.enum(['APPROVE', 'REJECT']),
      notes: z.string().trim().max(2000).optional()
    }).parse(req.body);
    const reviewed = await prisma.$transaction(async tx => {
      const application = await tx.schoolMembershipApplication.findFirst({
        where: { id: applicationId, schoolId, status: 'PENDING' }
      });
      if (!application) throw new ApiError(404, 'PENDING_APPLICATION_NOT_FOUND', 'This pending membership application was not found');
      const schoolState = await tx.school.findUnique({ where: { id: schoolId }, select: { status: true } });
      if (input.decision === 'APPROVE' && schoolState?.status !== 'ACTIVE') {
        throw new ApiError(409, 'SCHOOL_NOT_ACCEPTING_MEMBERS', 'This school is not currently accepting new members');
      }
      const existing = await tx.schoolMembership.findUnique({
        where: { schoolId_authSubject: { schoolId, authSubject: application.authSubject } }
      });
      if (input.decision === 'APPROVE' && existing?.status === 'SUSPENDED') {
        throw new ApiError(409, 'SCHOOL_MEMBERSHIP_SUSPENDED', 'A suspended membership cannot be reactivated through an application');
      }
      const claimed = await tx.schoolMembershipApplication.updateMany({
        where: { id: applicationId, schoolId, status: 'PENDING' },
        data: {
          status: input.decision === 'APPROVE' ? 'APPROVED' : 'REJECTED',
          reviewNotes: input.notes ?? null, reviewedBySubject: principal.subject, reviewedAt: new Date()
        }
      });
      if (claimed.count !== 1) throw new ApiError(409, 'APPLICATION_ALREADY_REVIEWED', 'This application has already been reviewed');
      let membership = null;
      if (input.decision === 'APPROVE') {
        membership = await tx.schoolMembership.upsert({
          where: { schoolId_authSubject: { schoolId, authSubject: application.authSubject } },
          create: { schoolId, authSubject: application.authSubject, role: 'STUDENT', status: 'ACTIVE' },
          update: { role: 'STUDENT', status: 'ACTIVE' }
        });
        await tx.studentProfile.upsert({
          where: { membershipId: membership.id },
          create: { membershipId: membership.id },
          update: {}
        });
      }
      return { applicationId, status: input.decision === 'APPROVE' ? 'APPROVED' : 'REJECTED', membershipId: membership?.id ?? null };
    });
    res.json({ data: reviewed });
  } catch (error) { next(error); }
});

router.post('/suggestions', async (req: AuthenticatedRequest, res, next) => {
  try {
    const principal = principalOf(req);
    const input = z.object({
      schoolName: z.string().trim().min(2).max(200),
      location: z.string().trim().min(2).max(300),
      website: z.string().trim().url().max(500).optional(),
      officialEmail: z.string().trim().email().max(255).optional(),
      contactName: z.string().trim().max(200).optional(),
      explanation: z.string().trim().max(2000).optional(),
      requestOutreach: z.boolean().default(false)
    }).parse(req.body);
    await resolveEcosystemUser(principal);
    const duplicate = await prisma.schoolSuggestion.findFirst({
      where: {
        suggestedBySubject: principal.subject, status: 'PENDING',
        schoolName: { equals: input.schoolName, mode: 'insensitive' }
      },
      select: { id: true }
    });
    if (duplicate) throw new ApiError(409, 'SCHOOL_SUGGESTION_PENDING', 'You already have a pending suggestion for this school');
    const suggestion = await prisma.schoolSuggestion.create({
      data: { ...input, suggestedBySubject: principal.subject },
      select: { id: true, schoolName: true, location: true, requestOutreach: true, status: true, createdAt: true }
    });
    res.status(201).json({ data: suggestion });
  } catch (error) { next(error); }
});

router.get('/suggestions/mine', async (req: AuthenticatedRequest, res, next) => {
  try {
    const principal = principalOf(req);
    const suggestions = await prisma.schoolSuggestion.findMany({
      where: { suggestedBySubject: principal.subject },
      orderBy: { createdAt: 'desc' },
      select: { id: true, schoolName: true, location: true, requestOutreach: true, status: true, reviewNotes: true, createdAt: true, reviewedAt: true }
    });
    res.json({ data: suggestions });
  } catch (error) { next(error); }
});

export const schoolMembershipRouter = router;
