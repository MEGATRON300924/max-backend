import { Router } from 'express';
import { z } from 'zod';
import { prisma } from '../lib/prisma.js';
import { requireAuth } from '../middleware/auth.js';
import { ApiError } from '../middleware/errors.js';
import type { AuthenticatedRequest } from '../types/auth.js';
import { requireSchoolMembership } from '../services/school-access.service.js';

const router = Router();
router.use(requireAuth);
const uuid = z.string().uuid();
const time = z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/);

export function timetableTimesOverlap(startA: string, endA: string, startB: string, endB: string): boolean {
  return startA < endB && endA > startB;
}

export function validateTimetableTimeRange(startTime: string, endTime: string): boolean {
  return time.safeParse(startTime).success && time.safeParse(endTime).success && endTime > startTime;
}

async function ensureActiveSchool(schoolId: string) {
  const school = await prisma.school.findFirst({ where: { id: schoolId, status: 'ACTIVE' }, select: { id: true } });
  if (!school) throw new ApiError(404, 'SCHOOL_NOT_FOUND', 'This school is unavailable');
}

async function assertTimetableReferences(input: {
  schoolId: string; classroomId: string; subjectId: string;
  teacherMembershipId?: string; academicYearId?: string;
}) {
  const [classroom, subjectLink, teacher, teacherScope, academicYear] = await Promise.all([
    prisma.classroom.findFirst({ where: { id: input.classroomId, schoolId: input.schoolId }, select: { id: true } }),
    prisma.classroomSubject.findFirst({
      where: {
        classroomId: input.classroomId,
        subjectId: input.subjectId,
        classroom: { schoolId: input.schoolId },
        subject: { schoolId: input.schoolId }
      },
      select: { id: true }
    }),
    input.teacherMembershipId ? prisma.schoolMembership.findFirst({
      where: { id: input.teacherMembershipId, schoolId: input.schoolId, role: 'TEACHER', status: 'ACTIVE' },
      select: { id: true }
    }) : Promise.resolve(true),
    input.teacherMembershipId ? prisma.schoolTeachingAssignment.findFirst({
      where: {
        schoolId: input.schoolId,
        classroomId: input.classroomId,
        subjectId: input.subjectId,
        teacherMembershipId: input.teacherMembershipId
      },
      select: { id: true }
    }) : Promise.resolve(true),
    input.academicYearId ? prisma.academicYear.findFirst({
      where: { id: input.academicYearId, schoolId: input.schoolId },
      select: { id: true }
    }) : Promise.resolve(true)
  ]);
  if (!classroom) throw new ApiError(404, 'CLASSROOM_NOT_FOUND', 'This classroom is unavailable');
  if (!subjectLink) throw new ApiError(400, 'SUBJECT_NOT_IN_CLASSROOM', 'Choose a subject assigned to this classroom');
  if (!teacher) throw new ApiError(400, 'TIMETABLE_TEACHER_INVALID', 'The selected teacher must have an active teacher membership in this school');
  if (!teacherScope) throw new ApiError(400, 'TIMETABLE_TEACHER_SCOPE_INVALID', 'The selected teacher must be assigned to this classroom and subject');
  if (!academicYear) throw new ApiError(400, 'ACADEMIC_YEAR_INVALID', 'The selected academic year does not belong to this school');
}

async function assertNoTimetableOverlap(input: {
  schoolId: string; classroomId: string; teacherMembershipId?: string | null;
  dayOfWeek: number; startTime: string; endTime: string; excludeId?: string;
}) {
  const existing = await prisma.schoolTimetableEntry.findMany({
    where: {
      schoolId: input.schoolId,
      dayOfWeek: input.dayOfWeek,
      OR: [
        { classroomId: input.classroomId },
        ...(input.teacherMembershipId ? [{ teacherMembershipId: input.teacherMembershipId }] : [])
      ],
      ...(input.excludeId ? { id: { not: input.excludeId } } : {})
    },
    select: { classroomId: true, teacherMembershipId: true, startTime: true, endTime: true }
  });
  const overlaps = existing.filter(entry => timetableTimesOverlap(input.startTime, input.endTime, entry.startTime, entry.endTime));
  if (overlaps.some(entry => entry.classroomId === input.classroomId)) {
    throw new ApiError(409, 'TIMETABLE_ENTRY_OVERLAP', 'This time overlaps another timetable entry for the classroom');
  }
  if (input.teacherMembershipId && overlaps.some(entry => entry.teacherMembershipId === input.teacherMembershipId)) {
    throw new ApiError(409, 'TIMETABLE_TEACHER_OVERLAP', 'The selected teacher is already scheduled in another classroom at this time');
  }
}

router.get('/:schoolId/timetable', async (req: AuthenticatedRequest, res, next) => {
  try {
    const schoolId = uuid.parse(req.params.schoolId);
    const subject = req.auth?.subject;
    if (!subject) throw new ApiError(401, 'AUTH_REQUIRED', 'A signed-in MAX account is required');
    const membership = await requireSchoolMembership(schoolId, subject, ['OWNER', 'ADMIN', 'TEACHER', 'STUDENT']);
    await ensureActiveSchool(schoolId);
    let classroomId: string | undefined;
    let where: Record<string, unknown> = { schoolId };
    if (membership.role === 'STUDENT') {
      const profile = await prisma.studentProfile.findUnique({ where: { membershipId: membership.id }, select: { classroomId: true } });
      if (!profile?.classroomId) throw new ApiError(403, 'STUDENT_CLASSROOM_REQUIRED', 'You must be assigned to a classroom to view its timetable');
      classroomId = profile.classroomId;
      where = { schoolId, classroomId };
    } else if (membership.role === 'TEACHER') {
      const scopes = await prisma.schoolTeachingAssignment.findMany({
        where: { schoolId, teacherMembershipId: membership.id },
        select: { classroomId: true, subjectId: true }
      });
      where = scopes.length ? { schoolId, OR: scopes.map(scope => ({ classroomId: scope.classroomId, subjectId: scope.subjectId })) } : { schoolId, id: { in: [] } };
    } else if (req.query.classroomId) {
      classroomId = uuid.parse(req.query.classroomId);
      const classroom = await prisma.classroom.findFirst({ where: { id: classroomId, schoolId }, select: { id: true } });
      if (!classroom) throw new ApiError(404, 'CLASSROOM_NOT_FOUND', 'This classroom is unavailable');
      where = { schoolId, classroomId };
    }
    const entries = await prisma.schoolTimetableEntry.findMany({
      where: where as never,
      orderBy: [{ dayOfWeek: 'asc' }, { startTime: 'asc' }],
      include: {
        subject: { select: { id: true, name: true } },
        classroom: { select: { id: true, name: true } },
        teacherMembership: { select: { user: { select: { displayName: true, username: true } } } }
      }
    });
    res.setHeader('Cache-Control', 'no-store');
    res.json({ data: entries.map(entry => ({
      id: entry.id, dayOfWeek: entry.dayOfWeek, startTime: entry.startTime, endTime: entry.endTime,
      venue: entry.venue, subject: entry.subject, classroom: entry.classroom,
      teacher: entry.teacherMembership ? {
        displayName: entry.teacherMembership.user.displayName?.trim() || entry.teacherMembership.user.username || 'Teacher'
      } : null
    })) });
  } catch (error) { next(error); }
});

const entryFields = z.object({
  classroomId: uuid,
  subjectId: uuid,
  teacherMembershipId: uuid.nullable().optional(),
  dayOfWeek: z.number().int().min(1).max(7),
  startTime: time,
  endTime: time,
  venue: z.string().trim().max(120).nullable().optional(),
  academicYearId: uuid.nullable().optional()
}).strict();
const entrySchema = entryFields.refine(value => value.endTime > value.startTime, {
  message: 'End time must be later than start time', path: ['endTime']
});

router.post('/:schoolId/timetable', async (req: AuthenticatedRequest, res, next) => {
  try {
    const schoolId = uuid.parse(req.params.schoolId);
    const subject = req.auth?.subject;
    if (!subject) throw new ApiError(401, 'AUTH_REQUIRED', 'A signed-in MAX account is required');
    const membership = await requireSchoolMembership(schoolId, subject, ['OWNER', 'ADMIN']);
    await ensureActiveSchool(schoolId);
    await ensureActiveSchool(schoolId);
    await ensureActiveSchool(schoolId);
    const input = entrySchema.parse(req.body);
    await assertTimetableReferences({ schoolId, ...input, teacherMembershipId: input.teacherMembershipId || undefined, academicYearId: input.academicYearId || undefined });
    await assertNoTimetableOverlap({ schoolId, ...input });
    const entry = await prisma.schoolTimetableEntry.create({
      data: { schoolId, ...input, createdByMembershipId: membership.id },
      include: {
        subject: { select: { id: true, name: true } },
        classroom: { select: { id: true, name: true } },
        teacherMembership: { select: { user: { select: { displayName: true, username: true } } } }
      }
    });
    res.status(201).json({ data: {
      id: entry.id, dayOfWeek: entry.dayOfWeek, startTime: entry.startTime, endTime: entry.endTime,
      venue: entry.venue, subject: entry.subject, classroom: entry.classroom,
      teacher: entry.teacherMembership ? { displayName: entry.teacherMembership.user.displayName?.trim() || entry.teacherMembership.user.username || 'Teacher' } : null
    } });
  } catch (error) { next(error); }
});

router.patch('/:schoolId/timetable/:entryId', async (req: AuthenticatedRequest, res, next) => {
  try {
    const schoolId = uuid.parse(req.params.schoolId), entryId = uuid.parse(req.params.entryId);
    const subject = req.auth?.subject;
    if (!subject) throw new ApiError(401, 'AUTH_REQUIRED', 'A signed-in MAX account is required');
    await requireSchoolMembership(schoolId, subject, ['OWNER', 'ADMIN']);
    const current = await prisma.schoolTimetableEntry.findFirst({ where: { id: entryId, schoolId } });
    if (!current) throw new ApiError(404, 'TIMETABLE_ENTRY_NOT_FOUND', 'This timetable entry was not found');
    const patch = entryFields.partial().parse(req.body);
    const input = entrySchema.parse({
      classroomId: patch.classroomId ?? current.classroomId,
      subjectId: patch.subjectId ?? current.subjectId,
      teacherMembershipId: patch.teacherMembershipId === null ? null : patch.teacherMembershipId ?? current.teacherMembershipId,
      dayOfWeek: patch.dayOfWeek ?? current.dayOfWeek,
      startTime: patch.startTime ?? current.startTime,
      endTime: patch.endTime ?? current.endTime,
      venue: patch.venue === null ? null : patch.venue ?? current.venue,
      academicYearId: patch.academicYearId === null ? null : patch.academicYearId ?? current.academicYearId
    });
    await assertTimetableReferences({ schoolId, ...input, teacherMembershipId: input.teacherMembershipId ?? undefined, academicYearId: input.academicYearId ?? undefined });
    await assertNoTimetableOverlap({ schoolId, ...input, excludeId: entryId });
    const entry = await prisma.schoolTimetableEntry.update({
      where: { id: entryId },
      data: { ...input },
      include: {
        subject: { select: { id: true, name: true } },
        classroom: { select: { id: true, name: true } },
        teacherMembership: { select: { user: { select: { displayName: true, username: true } } } }
      }
    });
    res.json({ data: {
      id: entry.id, dayOfWeek: entry.dayOfWeek, startTime: entry.startTime, endTime: entry.endTime,
      venue: entry.venue, subject: entry.subject, classroom: entry.classroom,
      teacher: entry.teacherMembership ? { displayName: entry.teacherMembership.user.displayName?.trim() || entry.teacherMembership.user.username || 'Teacher' } : null
    } });
  } catch (error) { next(error); }
});

router.delete('/:schoolId/timetable/:entryId', async (req: AuthenticatedRequest, res, next) => {
  try {
    const schoolId = uuid.parse(req.params.schoolId), entryId = uuid.parse(req.params.entryId);
    const subject = req.auth?.subject;
    if (!subject) throw new ApiError(401, 'AUTH_REQUIRED', 'A signed-in MAX account is required');
    await requireSchoolMembership(schoolId, subject, ['OWNER', 'ADMIN']);
    const deleted = await prisma.schoolTimetableEntry.deleteMany({ where: { id: entryId, schoolId } });
    if (!deleted.count) throw new ApiError(404, 'TIMETABLE_ENTRY_NOT_FOUND', 'This timetable entry was not found');
    res.json({ data: { id: entryId, deleted: true } });
  } catch (error) { next(error); }
});

export const schoolTimetableRouter = router;
