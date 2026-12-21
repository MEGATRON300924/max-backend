import { createHash, randomUUID } from 'node:crypto';
import { Router } from 'express';
import { z } from 'zod';
import type { Prisma } from '@prisma/client';
import { prisma } from '../lib/prisma.js';
import { requireAuth } from '../middleware/auth.js';
import { ApiError } from '../middleware/errors.js';
import type { AuthenticatedRequest } from '../types/auth.js';
import { resolveEcosystemUser } from '../services/user.service.js';
import { requireSchoolMembership } from '../services/school-access.service.js';
import { logger } from '../config/logger.js';
import { notifySchoolSuggestionAdmins } from '../services/school-suggestion-notification.service.js';
import { publicSchoolLogoUrl } from '../services/school-settings.service.js';

const router = Router();
router.use(requireAuth);

const idSchema = z.string().uuid();
const defaultFields = [
  { key: 'fullName', label: 'Full name', type: 'text', required: true, maxLength: 200, matchAttribute: undefined },
  { key: 'schoolId', label: 'School ID', type: 'text', required: true, maxLength: 100, matchAttribute: 'schoolIdentifier' },
  { key: 'schoolEmail', label: 'School email', type: 'email', required: false, maxLength: 255, matchAttribute: 'schoolEmail' },
  { key: 'matriculationNumber', label: 'Matriculation number', type: 'text', required: false, maxLength: 100, matchAttribute: 'matriculationNumber' }
] as const;

const fieldSchema = z.object({
  key: z.string().trim().min(1).max(40).regex(/^[a-zA-Z][a-zA-Z0-9_]*$/),
  label: z.string().trim().min(1).max(80),
  type: z.enum(['text', 'email', 'select', 'date']),
  required: z.boolean().default(false),
  helpText: z.string().trim().max(240).optional(),
  maxLength: z.number().int().min(1).max(500).optional(),
  matchAttribute: z.enum(['schoolIdentifier', 'schoolEmail', 'matriculationNumber']).optional(),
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
  const matchAttributes = form.fields.flatMap(field => field.matchAttribute ? [field.matchAttribute] : []);
  if (new Set(matchAttributes).size !== matchAttributes.length) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Each roster matching attribute may be assigned to only one field', path: ['fields'] });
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

type MembershipField = { key: string; label: string; type: 'text' | 'email' | 'select' | 'date'; required: boolean; maxLength?: number; matchAttribute?: 'schoolIdentifier' | 'schoolEmail' | 'matriculationNumber'; options?: readonly string[] };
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

router.get('/membership/directory', async (req: AuthenticatedRequest, res, next) => {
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
      select: { id: true, name: true, slug: true, applicationAddress: true, institutionType: true, settings: true }
    });
    res.json({ data: schools.map(({ settings, ...school }) => ({ ...school, logoUrl: publicSchoolLogoUrl(settings) })), pagination: { offset: cursor, limit: 20, hasMore: schools.length === 20 } });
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
      const matching = Object.fromEntries(form.fields.flatMap(field => field.matchAttribute && answers[field.key]
        ? [[field.matchAttribute, answers[field.key]]] : []));
      const application = await prisma.schoolMembershipApplication.create({
        data: {
          schoolId, authSubject: principal.subject, applicantName, answers,
          schoolIdentifier: matching.schoolIdentifier?.toLowerCase() ?? null,
          schoolEmail: matching.schoolEmail?.toLowerCase() ?? null,
          matriculationNumber: matching.matriculationNumber?.toLowerCase() ?? null
        },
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
      if (input.decision === 'APPROVE') {
        const rosterCount = await tx.schoolRosterEntry.count({ where: { schoolId } });
        if (rosterCount > 0) {
          const identifiers = [
            ...(application.schoolIdentifier ? [{ schoolIdentifier: application.schoolIdentifier }] : []),
            ...(application.schoolEmail ? [{ schoolEmail: application.schoolEmail.toLowerCase() }] : []),
            ...(application.matriculationNumber ? [{ matriculationNumber: application.matriculationNumber }] : [])
          ];
          const rosterMatch = identifiers.length ? await tx.schoolRosterEntry.findFirst({
            where: { schoolId, OR: identifiers }, select: { id: true }
          }) : null;
          if (!rosterMatch) {
            throw new ApiError(409, 'SCHOOL_ROSTER_MATCH_REQUIRED', 'This school requires applicants to match an imported roster record before approval');
          }
        }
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
          create: {
            membershipId: membership.id,
            studentNumber: application.schoolIdentifier ?? application.matriculationNumber ?? null,
            matriculationNumber: application.matriculationNumber ?? null
          },
          update: {
            ...(application.schoolIdentifier || application.matriculationNumber
              ? { studentNumber: application.schoolIdentifier ?? application.matriculationNumber }
              : {}),
            ...(application.matriculationNumber
              ? { matriculationNumber: application.matriculationNumber }
              : {})
          }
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
      location: z.string().trim().max(300).optional(),
      address: z.string().trim().max(300).optional(),
      website: z.string().trim().url().max(500).optional(),
      officialEmail: z.string().trim().email().max(255).optional(),
      phone: z.string().trim().min(5).max(40).optional(),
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
      data: { ...input, location: input.location || input.address || 'Not provided', address: input.address || input.location || null, suggestedBySubject: principal.subject },
      select: { id: true, schoolName: true, location: true, address: true, phone: true, requestOutreach: true, status: true, createdAt: true }
    });
    const notification = await notifySchoolSuggestionAdmins({
      suggestionId: suggestion.id,
      schoolName: suggestion.schoolName,
      address: suggestion.address || suggestion.location,
      phone: suggestion.phone || undefined,
      website: input.website,
      schoolEmail: input.officialEmail,
      explanation: input.explanation,
      requesterName: principal.name,
      requesterEmail: principal.email,
      requesterSubject: principal.subject,
      submittedAt: suggestion.createdAt
    });
    const updatedSuggestion = await prisma.schoolSuggestion.update({
      where: { id: suggestion.id },
      data: {
        adminNotifiedAt: notification.status === 'sent' ? new Date() : null,
        notifyError: notification.status === 'sent' ? null : notification.error
      },
      select: { id: true, schoolName: true, location: true, address: true, phone: true, requestOutreach: true, status: true, createdAt: true, adminNotifiedAt: true, notifyError: true }
    });
    res.status(201).json({ data: { ...updatedSuggestion, notificationStatus: notification.status } });
  } catch (error) { next(error); }
});


function requirePlatformSchoolAdmin(req: AuthenticatedRequest) {
  const claims = principalOf(req).claims;
  const scopes = Array.isArray(claims.scopes) ? claims.scopes : [];
  const roles = Array.isArray(claims.roles) ? claims.roles : [];
  const platformRole = typeof claims.platform_role === 'string' ? claims.platform_role : '';
  const authUser = claims.user && typeof claims.user === 'object' ? claims.user as Record<string, unknown> : {};
  const allowed = authUser.isAdmin === true || scopes.includes('schools:verify') ||
    roles.some(role => ['MAX_ADMIN', 'SUPER_ADMIN'].includes(String(role).toUpperCase())) ||
    ['MAX_ADMIN', 'SUPER_ADMIN'].includes(platformRole.toUpperCase());
  if (!allowed) throw new ApiError(403, 'SCHOOL_VERIFICATION_ADMIN_REQUIRED', 'A MAX platform administrator is required to review school suggestions');
}

router.get('/suggestions/pending', async (req: AuthenticatedRequest, res, next) => {
  try {
    requirePlatformSchoolAdmin(req);
    const suggestions = await prisma.schoolSuggestion.findMany({
      where: { status: { in: ['PENDING', 'CONTACT_REQUESTED'] } },
      orderBy: { createdAt: 'asc' },
      select: {
        id: true, schoolName: true, location: true, website: true, officialEmail: true,
        contactName: true, phone: true, address: true, explanation: true, requestOutreach: true, status: true, createdAt: true, adminNotifiedAt: true, notifyError: true,
        user: { select: { username: true, displayName: true } }
      }
    });
    res.json({ data: suggestions });
  } catch (error) { next(error); }
});

router.post('/suggestions/:suggestionId/notify', async (req: AuthenticatedRequest, res, next) => {
  try {
    requirePlatformSchoolAdmin(req);
    const suggestionId = idSchema.parse(req.params.suggestionId);
    const suggestion = await prisma.schoolSuggestion.findUnique({
      where: { id: suggestionId },
      include: { user: { select: { displayName: true, email: true } } }
    });
    if (!suggestion) throw new ApiError(404, 'SCHOOL_SUGGESTION_NOT_FOUND', 'This school suggestion was not found');
    if (suggestion.adminNotifiedAt) {
      throw new ApiError(409, 'SCHOOL_SUGGESTION_ALREADY_NOTIFIED', 'The administrators have already been notified about this suggestion');
    }

    const notification = await notifySchoolSuggestionAdmins({
      suggestionId: suggestion.id,
      schoolName: suggestion.schoolName,
      address: suggestion.address || suggestion.location,
      phone: suggestion.phone || undefined,
      website: suggestion.website || undefined,
      schoolEmail: suggestion.officialEmail || undefined,
      explanation: suggestion.explanation || undefined,
      requesterName: suggestion.user.displayName || undefined,
      requesterEmail: suggestion.user.email || undefined,
      requesterSubject: suggestion.suggestedBySubject,
      submittedAt: suggestion.createdAt
    });
    const updated = await prisma.schoolSuggestion.update({
      where: { id: suggestion.id },
      data: {
        adminNotifiedAt: notification.status === 'sent' ? new Date() : null,
        notifyError: notification.status === 'sent' ? null : notification.error
      },
      select: { id: true, adminNotifiedAt: true, notifyError: true }
    });
    res.json({ data: { ...updated, notificationStatus: notification.status } });
  } catch (error) { next(error); }
});


router.patch('/suggestions/:suggestionId', async (req: AuthenticatedRequest, res, next) => {
  try {
    const principal = principalOf(req);
    requirePlatformSchoolAdmin(req);
    const suggestionId = idSchema.parse(req.params.suggestionId);
    const input = z.object({
      status: z.enum(['CONTACT_REQUESTED', 'CONTACTED', 'REGISTERED', 'DECLINED']),
      notes: z.string().trim().max(2000).optional()
    }).parse(req.body);
    const suggestion = await prisma.schoolSuggestion.findUnique({ where: { id: suggestionId } });
    if (!suggestion) throw new ApiError(404, 'SCHOOL_SUGGESTION_NOT_FOUND', 'This school suggestion was not found');
    if (suggestion.status === 'DECLINED' || suggestion.status === 'REGISTERED') {
      throw new ApiError(409, 'SCHOOL_SUGGESTION_CLOSED', 'This school suggestion has already been closed');
    }
    if (input.status === 'CONTACT_REQUESTED' && !suggestion.requestOutreach) {
      throw new ApiError(400, 'OUTREACH_NOT_REQUESTED', 'The requester did not ask MAX to contact this school');
    }
    const updated = await prisma.schoolSuggestion.update({
      where: { id: suggestionId },
      data: {
        status: input.status, reviewNotes: input.notes ?? null,
        reviewedBySubject: principal.subject, reviewedAt: new Date()
      },
      select: { id: true, schoolName: true, status: true, reviewNotes: true, reviewedAt: true }
    });
    res.json({ data: updated });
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


const rosterMappingSchema = z.object({
  fullName: z.string().trim().min(1).max(100),
  schoolIdentifier: z.string().trim().min(1).max(100),
  schoolEmail: z.string().trim().max(100).optional(),
  matriculationNumber: z.string().trim().max(100).optional()
});

export function parseSchoolRosterCsv(csvText: string) {
  if (Buffer.byteLength(csvText, 'utf8') > 2_000_000) {
    throw new ApiError(413, 'ROSTER_FILE_TOO_LARGE', 'CSV imports are limited to 2 MB');
  }
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let quoted = false;
  for (let i = 0; i < csvText.length; i += 1) {
    const char = csvText[i];
    if (quoted) {
      if (char === '"' && csvText[i + 1] === '"') { field += '"'; i += 1; }
      else if (char === '"') quoted = false;
      else field += char;
    } else if (char === '"' && field.length === 0) {
      quoted = true;
    } else if (char === ',') {
      row.push(field); field = '';
    } else if (char === '\n') {
      row.push(field); rows.push(row); row = []; field = '';
      if (rows.length > 5001) throw new ApiError(413, 'ROSTER_TOO_MANY_ROWS', 'CSV imports are limited to 5,000 data rows');
    } else if (char !== '\r') {
      field += char;
      if (field.length > 2000) throw new ApiError(400, 'ROSTER_FIELD_TOO_LONG', 'A CSV cell exceeds the 2,000 character limit');
    }
  }
  if (quoted) throw new ApiError(400, 'ROSTER_CSV_INVALID', 'The CSV contains an unclosed quoted field');
  if (field.length || row.length) { row.push(field); rows.push(row); }
  const nonEmptyRows = rows.filter(values => values.some(value => value.trim() !== ''));
  if (nonEmptyRows.length < 2) throw new ApiError(400, 'ROSTER_CSV_EMPTY', 'Include a header row and at least one student row');
  const headerRow = nonEmptyRows[0] ?? [];
  const headers = headerRow.map((value, index) => (index === 0 ? value.replace(/^\uFEFF/, '') : value).trim());
  if (headers.some(header => !header) || new Set(headers).size !== headers.length) {
    throw new ApiError(400, 'ROSTER_HEADERS_INVALID', 'CSV headers must be non-empty and unique');
  }
  return { headers, rows: nonEmptyRows.slice(1) };
}

function prepareRosterRows(csvText: string, mapping: z.infer<typeof rosterMappingSchema>) {
  const parsed = parseSchoolRosterCsv(csvText);
  const requiredHeaders = [mapping.fullName, mapping.schoolIdentifier];
  const optionalHeaders = [mapping.schoolEmail, mapping.matriculationNumber].filter(Boolean) as string[];
  for (const header of [...requiredHeaders, ...optionalHeaders]) {
    if (!parsed.headers.includes(header)) throw new ApiError(400, 'ROSTER_COLUMN_NOT_FOUND', `The mapped CSV column "${header}" was not found`);
  }
  const indexes = Object.fromEntries(parsed.headers.map((header, index) => [header, index]));
  const valid: Array<{ fullName: string; schoolIdentifier: string; schoolEmail: string | null; matriculationNumber: string | null; importKey: string }> = [];
  const errors: Array<{ row: number; reason: string }> = [];
  const seen = new Set<string>();
  for (let i = 0; i < parsed.rows.length; i += 1) {
    const values = parsed.rows[i] ?? [];
    const get = (header?: string) => {
      if (!header) return '';
      const index = indexes[header];
      return index === undefined ? '' : (values[index] ?? '').trim();
    };
    const fullName = get(mapping.fullName);
    const schoolIdentifier = get(mapping.schoolIdentifier);
    const schoolEmail = get(mapping.schoolEmail) || null;
    const matriculationNumber = get(mapping.matriculationNumber) || null;
    if (!fullName || !schoolIdentifier) {
      errors.push({ row: i + 2, reason: 'Full name and school ID are required' });
      continue;
    }
    if (schoolEmail && !z.string().email().safeParse(schoolEmail).success) {
      errors.push({ row: i + 2, reason: 'School email is invalid' });
      continue;
    }
    if (fullName.length > 200 || schoolIdentifier.length > 100 || (schoolEmail?.length ?? 0) > 255 || (matriculationNumber?.length ?? 0) > 100) {
      errors.push({ row: i + 2, reason: 'A field exceeds the supported length for this school roster' });
      continue;
    }
    const identity = schoolIdentifier.trim().toLowerCase();
    const importKey = createHash('sha256').update(identity).digest('hex');
    if (seen.has(importKey)) {
      errors.push({ row: i + 2, reason: 'Duplicate student record in this CSV' });
      continue;
    }
    seen.add(importKey);
    valid.push({ fullName, schoolIdentifier, schoolEmail, matriculationNumber, importKey });
  }
  return { valid, errors, totalRows: parsed.rows.length };
}

router.post('/:schoolId/roster/import/preview', async (req: AuthenticatedRequest, res, next) => {
  try {
    const schoolId = idSchema.parse(req.params.schoolId);
    await requireSchoolMembership(schoolId, principalOf(req).subject, ['OWNER', 'ADMIN']);
    const input = z.object({ csvText: z.string().min(1).max(2_000_000), mapping: rosterMappingSchema }).parse(req.body);
    const result = prepareRosterRows(input.csvText, input.mapping);
    res.json({
      data: {
        totalRows: result.totalRows,
        validRows: result.valid.length,
        invalidRows: result.errors.length,
        errors: result.errors.slice(0, 100),
        sample: result.valid.slice(0, 20).map(({ importKey: _key, ...entry }) => entry)
      }
    });
  } catch (error) { next(error); }
});

router.post('/:schoolId/roster/import', async (req: AuthenticatedRequest, res, next) => {
  try {
    const principal = principalOf(req);
    const schoolId = idSchema.parse(req.params.schoolId);
    await requireSchoolMembership(schoolId, principal.subject, ['OWNER', 'ADMIN']);
    const input = z.object({ csvText: z.string().min(1).max(2_000_000), mapping: rosterMappingSchema }).parse(req.body);
    const result = prepareRosterRows(input.csvText, input.mapping);
    if (!result.valid.length) throw new ApiError(400, 'ROSTER_NO_VALID_ROWS', 'No valid student records were found to import');
    const importBatchId = randomUUID();
    const created = await prisma.schoolRosterEntry.createMany({
      data: result.valid.map(entry => ({
        id: randomUUID(), schoolId, importBatchId, importedBySubject: principal.subject, ...entry,
        schoolIdentifier: entry.schoolIdentifier.toLowerCase(),
        schoolEmail: entry.schoolEmail?.toLowerCase() ?? null,
        matriculationNumber: entry.matriculationNumber?.toLowerCase() ?? null
      })),
      skipDuplicates: true
    });
    res.status(201).json({
      data: {
        importBatchId, totalRows: result.totalRows, validRows: result.valid.length,
        importedRows: created.count, skippedDuplicates: result.valid.length - created.count,
        invalidRows: result.errors.length, errors: result.errors.slice(0, 100)
      }
    });
  } catch (error) { next(error); }
});

router.get('/:schoolId/roster/summary', async (req: AuthenticatedRequest, res, next) => {
  try {
    const schoolId = idSchema.parse(req.params.schoolId);
    await requireSchoolMembership(schoolId, principalOf(req).subject, ['OWNER', 'ADMIN']);
    const [total, latestBatch] = await Promise.all([
      prisma.schoolRosterEntry.count({ where: { schoolId } }),
      prisma.schoolRosterEntry.findFirst({ where: { schoolId }, orderBy: { createdAt: 'desc' }, select: { importBatchId: true, createdAt: true } })
    ]);
    res.json({ data: { totalRecords: total, latestImport: latestBatch } });
  } catch (error) { next(error); }
});

export const schoolMembershipRouter = router;
