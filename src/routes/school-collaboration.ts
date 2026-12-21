import { Router } from 'express';
import { z } from 'zod';
import { prisma } from '../lib/prisma.js';
import { requireAuth } from '../middleware/auth.js';
import { ApiError } from '../middleware/errors.js';
import type { AuthenticatedRequest } from '../types/auth.js';
import { requireSchoolMembership } from '../services/school-access.service.js';
import { resolveEcosystemUser } from '../services/user.service.js';
import { recordAuditEvent } from '../services/audit.service.js';

const router = Router();
router.use(requireAuth);

const idSchema = z.string().uuid();
const scopeSchema = z.enum(['SAME_CLASS', 'SELECTED_CLASSES', 'SCHOOL_WIDE']);
const messageSchema = z.string().trim().min(1).max(5000);
const invitationLifetimeMs = 7 * 24 * 60 * 60 * 1000;

type Scope = z.infer<typeof scopeSchema>;
type StudentMembership = {
  id: string;
  schoolId: string;
  authSubject: string;
  role: string;
  status: string;
  student: { id: string; classroomId: string | null } | null;
  user: { username: string | null; displayName: string | null; avatarUrl: string | null };
};

function principal(req: AuthenticatedRequest) {
  if (!req.auth?.subject) throw new ApiError(401, 'AUTH_REQUIRED', 'A signed-in MAX account is required');
  return req.auth;
}

async function activeSchool(schoolId: string) {
  const school = await prisma.school.findFirst({
    where: { id: schoolId, status: 'ACTIVE' },
    select: { id: true, name: true, status: true }
  });
  if (!school) throw new ApiError(404, 'SCHOOL_NOT_FOUND', 'This school is unavailable');
  return school;
}

async function getStudentContext(schoolId: string, req: AuthenticatedRequest) {
  const auth = principal(req);
  const membership = await requireSchoolMembership(schoolId, auth.subject, ['STUDENT']);
  await resolveEcosystemUser(auth);
  const [school, student] = await Promise.all([
    activeSchool(schoolId),
    prisma.schoolMembership.findFirst({
      where: { id: membership.id, schoolId, role: 'STUDENT', status: 'ACTIVE' },
      include: {
        student: { select: { id: true, classroomId: true } },
        user: { select: { username: true, displayName: true, avatarUrl: true } }
      }
    })
  ]);
  if (!student) throw new ApiError(403, 'ACTIVE_STUDENT_REQUIRED', 'An active student membership is required');
  return { auth, school, membership, student: student as StudentMembership };
}

async function enforceCollaborationRateLimit(membershipId: string, action: string, maxRequests: number, windowMs: number) {
  const now = Date.now();
  const windowStart = new Date(Math.floor(now / windowMs) * windowMs);
  const counter = await prisma.schoolCollaborationRateLimit.upsert({
    where: { membershipId_action_windowStart: { membershipId, action, windowStart } },
    create: { membershipId, action, windowStart, requestCount: 1 },
    update: { requestCount: { increment: 1 } }
  });
  if (counter.requestCount > maxRequests) {
    throw new ApiError(429, 'COLLABORATION_RATE_LIMITED', 'You are doing that too often. Please wait before trying again.');
  }
}

async function getSettings(schoolId: string) {
  return prisma.schoolCollaborationSettings.upsert({
    where: { schoolId },
    create: { schoolId },
    update: {}
  });
}

export function classroomScopeAllows(scope: Scope, requesterClassroomId: string | null, targetClassroomId: string | null, selected: string[]) {
  if (scope === 'SCHOOL_WIDE') return true;
  if (!requesterClassroomId || !targetClassroomId) return false;
  if (scope === 'SAME_CLASS') return requesterClassroomId === targetClassroomId;
  return selected.includes(requesterClassroomId) && selected.includes(targetClassroomId);
}

export function studentAudienceAllowed(
  requester: StudentMembership,
  target: StudentMembership,
  scope: Scope,
  crossClassEnabled: boolean,
  crossClassScope: Scope,
  selected: string[]
) {
  if (requester.id === target.id || target.role !== 'STUDENT' || target.status !== 'ACTIVE') return false;
  const sameClass = Boolean(requester.student?.classroomId && requester.student.classroomId === target.student?.classroomId);
  if (!sameClass && !crossClassEnabled) return false;
  return classroomScopeAllows(
    sameClass ? scope : crossClassScope,
    requester.student?.classroomId ?? null,
    target.student?.classroomId ?? null,
    selected
  );
}

async function getTargetStudent(schoolId: string, membershipId: string) {
  const target = await prisma.schoolMembership.findFirst({
    where: { id: membershipId, schoolId, role: 'STUDENT', status: 'ACTIVE' },
    include: {
      student: { select: { id: true, classroomId: true } },
      user: { select: { username: true, displayName: true, avatarUrl: true } }
    }
  });
  return target as StudentMembership | null;
}

function participantSummary(member: StudentMembership) {
  return {
    membershipId: member.id,
    username: member.user.username,
    displayName: member.user.displayName,
    profilePicture: member.user.avatarUrl,
    classroomId: member.student?.classroomId ?? null
  };
}

async function requireDirectConversation(conversationId: string, schoolId: string, membershipId: string, settings: Awaited<ReturnType<typeof getSettings>>) {
  if (!settings.studentDirectMessaging) throw new ApiError(403, 'STUDENT_MESSAGING_DISABLED', 'Student direct messaging is disabled by this school');
  const conversation = await prisma.schoolDirectConversation.findFirst({
    where: {
      id: conversationId,
      schoolId,
      status: 'ACTIVE',
      OR: [{ participantAId: membershipId }, { participantBId: membershipId }],
      participantA: { schoolId, status: 'ACTIVE', role: 'STUDENT' },
      participantB: { schoolId, status: 'ACTIVE', role: 'STUDENT' }
    },
    include: {
      participantA: { include: { student: true, user: { select: { username: true, displayName: true, avatarUrl: true } } } },
      participantB: { include: { student: true, user: { select: { username: true, displayName: true, avatarUrl: true } } } }
    }
  });
  if (!conversation) throw new ApiError(404, 'STUDENT_CONVERSATION_NOT_FOUND', 'This student conversation is unavailable');
  const a = conversation.participantA as StudentMembership;
  const b = conversation.participantB as StudentMembership;
  if (!studentAudienceAllowed(a, b, settings.studentDirectMessagingScope, settings.studentCrossClassCollaboration, settings.studentCrossClassScope, settings.selectedClassroomIds) ||
      !studentAudienceAllowed(b, a, settings.studentDirectMessagingScope, settings.studentCrossClassCollaboration, settings.studentCrossClassScope, settings.selectedClassroomIds)) {
    throw new ApiError(403, 'STUDENT_CONVERSATION_ACCESS_REVOKED', 'School collaboration settings no longer permit access to this conversation');
  }
  return { ...conversation, participants: [participantSummary(a), participantSummary(b)] };
}

async function requireProjectMember(projectId: string, schoolId: string, membershipId: string) {
  const project = await prisma.schoolProject.findFirst({
    where: {
      id: projectId, schoolId, status: { in: ['ACTIVE', 'COMPLETED'] },
      members: { some: { membershipId, membership: { status: 'ACTIVE', role: 'STUDENT' } } },
      school: { status: 'ACTIVE' }
    },
    include: {
      members: {
        where: { membership: { schoolId } },
        include: {
          membership: {
            include: {
              student: true,
              user: { select: { username: true, displayName: true, avatarUrl: true } }
            }
          }
        },
        orderBy: { joinedAt: 'asc' }
      }
    }
  });
  if (!project) throw new ApiError(404, 'SCHOOL_PROJECT_NOT_FOUND', 'This project is unavailable or you are no longer a participant');
  const settings = await getSettings(schoolId);
  const requester = project.members.find(member => member.membershipId === membershipId)?.membership as StudentMembership | undefined;
  if (!requester) throw new ApiError(404, 'SCHOOL_PROJECT_NOT_FOUND', 'This project is unavailable or you are no longer a participant');
  for (const member of project.members) {
    if (member.membershipId === membershipId || member.membership.status !== 'ACTIVE') continue;
    if (!studentAudienceAllowed(requester, member.membership as StudentMembership, settings.studentProjectScope, settings.studentCrossClassCollaboration, settings.studentCrossClassScope, settings.selectedClassroomIds)) {
      throw new ApiError(403, 'SCHOOL_PROJECT_SCOPE_REVOKED', 'Current school collaboration settings no longer permit access to this project');
    }
  }
  return project;
}

function projectMemberSummary(member: { membership: StudentMembership; role: string }) {
  return { ...participantSummary(member.membership), role: member.role };
}

// Effective settings for the authenticated student. All capabilities default to disabled.
router.get('/:schoolId/collaboration/permissions', async (req: AuthenticatedRequest, res, next) => {
  try {
    const schoolId = idSchema.parse(req.params.schoolId);
    const { student } = await getStudentContext(schoolId, req);
    const settings = await getSettings(schoolId);
    res.json({
      data: {
        schoolId,
        membershipId: student.id,
        role: 'STUDENT',
        permissions: {
          studentDirectMessaging: settings.studentDirectMessaging,
          studentDirectMessagingScope: settings.studentDirectMessagingScope,
          studentProjectCreation: settings.studentProjectCreation,
          studentProjectInvitations: settings.studentProjectInvitations,
          studentProjectScope: settings.studentProjectScope,
          studentCrossClassCollaboration: settings.studentCrossClassCollaboration,
          studentCrossClassScope: settings.studentCrossClassScope,
          studentAcademicPeerSharing: settings.studentAcademicPeerSharing,
          studentAcademicPeerSharingScope: settings.studentAcademicPeerSharingScope
        },
        classroomId: student.student?.classroomId ?? null
      }
    });
  } catch (error) { next(error); }
});

// Owners and administrators configure school-wide collaboration policy.
router.get('/:schoolId/collaboration/settings', async (req: AuthenticatedRequest, res, next) => {
  try {
    const schoolId = idSchema.parse(req.params.schoolId);
    const auth = principal(req);
    await requireSchoolMembership(schoolId, auth.subject, ['OWNER', 'ADMIN']);
    await activeSchool(schoolId);
    res.json({ data: await getSettings(schoolId) });
  } catch (error) { next(error); }
});

router.put('/:schoolId/collaboration/settings', async (req: AuthenticatedRequest, res, next) => {
  try {
    const schoolId = idSchema.parse(req.params.schoolId);
    const auth = principal(req);
    const membership = await requireSchoolMembership(schoolId, auth.subject, ['OWNER', 'ADMIN']);
    await activeSchool(schoolId);
    const input = z.object({
      studentDirectMessaging: z.boolean().optional(),
      studentDirectMessagingScope: scopeSchema.optional(),
      studentProjectCreation: z.boolean().optional(),
      studentProjectInvitations: z.boolean().optional(),
      studentProjectScope: scopeSchema.optional(),
      studentCrossClassCollaboration: z.boolean().optional(),
      studentCrossClassScope: scopeSchema.optional(),
      studentAcademicPeerSharing: z.boolean().optional(),
      studentAcademicPeerSharingScope: scopeSchema.optional(),
      selectedClassroomIds: z.array(idSchema).max(200).optional()
    }).strict().refine(value => Object.keys(value).length > 0, 'At least one setting is required').parse(req.body);
    if (input.studentAcademicPeerSharing === true) {
      throw new ApiError(409, 'ACADEMIC_PEER_SHARING_UNAVAILABLE', 'Peer grade sharing cannot be enabled until academic records and student/guardian consent controls are implemented.');
    }
    if (input.selectedClassroomIds) {
      const count = await prisma.classroom.count({ where: { schoolId, id: { in: input.selectedClassroomIds } } });
      if (count !== input.selectedClassroomIds.length) throw new ApiError(400, 'COLLABORATION_CLASSROOM_INVALID', 'Every selected classroom must belong to this school');
    }
    const settings = await prisma.schoolCollaborationSettings.upsert({
      where: { schoolId },
      create: { schoolId, ...input },
      update: input
    });
    const user = await resolveEcosystemUser(auth);
    await recordAuditEvent({
      userId: user.id,
      correlationId: req.header('x-correlation-id') || undefined,
      eventType: 'school.collaboration',
      action: 'settings.updated',
      resourceType: 'school',
      resourceId: schoolId,
      status: 'success',
      metadata: { actorRole: membership.role, changes: input }
    });
    res.json({ data: settings });
  } catch (error) { next(error); }
});

// Student discovery is school-local and filtered by the effective collaboration scope.
router.get('/:schoolId/collaboration/students', async (req: AuthenticatedRequest, res, next) => {
  try {
    const schoolId = idSchema.parse(req.params.schoolId);
    const { student } = await getStudentContext(schoolId, req);
    const settings = await getSettings(schoolId);
    if (!settings.studentDirectMessaging && !settings.studentProjectInvitations) {
      throw new ApiError(403, 'STUDENT_DISCOVERY_DISABLED', 'Student discovery is disabled by this school');
    }
    await enforceCollaborationRateLimit(student.id, 'student-discovery', 60, 60 * 1000);
    const candidates = await prisma.schoolMembership.findMany({
      where: { schoolId, role: 'STUDENT', status: 'ACTIVE', id: { not: student.id } },
      include: {
        student: { select: { id: true, classroomId: true } },
        user: { select: { username: true, displayName: true, avatarUrl: true } }
      },
      orderBy: { createdAt: 'asc' },
      take: 200
    });
    const directAllowed = settings.studentDirectMessaging;
    const projectAllowed = settings.studentProjectInvitations;
    const eligible = candidates.filter(candidate => {
      const target = candidate as StudentMembership;
      return (directAllowed && studentAudienceAllowed(student, target, settings.studentDirectMessagingScope, settings.studentCrossClassCollaboration, settings.studentCrossClassScope, settings.selectedClassroomIds)) ||
        (projectAllowed && studentAudienceAllowed(student, target, settings.studentProjectScope, settings.studentCrossClassCollaboration, settings.studentCrossClassScope, settings.selectedClassroomIds));
    });
    res.json({ data: eligible.map(candidate => participantSummary(candidate as StudentMembership)) });
  } catch (error) { next(error); }
});

// Create or retrieve a school-scoped direct conversation.
router.get('/:schoolId/collaboration/conversations', async (req: AuthenticatedRequest, res, next) => {
  try {
    const schoolId = idSchema.parse(req.params.schoolId);
    const { student } = await getStudentContext(schoolId, req);
    const settings = await getSettings(schoolId);
    if (!settings.studentDirectMessaging) throw new ApiError(403, 'STUDENT_MESSAGING_DISABLED', 'Student direct messaging is disabled by this school');
    const rows = await prisma.schoolDirectConversation.findMany({
      where: { schoolId, status: 'ACTIVE', OR: [{ participantAId: student.id }, { participantBId: student.id }] },
      include: {
        participantA: { include: { student: true, user: { select: { username: true, displayName: true, avatarUrl: true } } } },
        participantB: { include: { student: true, user: { select: { username: true, displayName: true, avatarUrl: true } } } },
        _count: { select: { messages: true } }
      },
      orderBy: { updatedAt: 'desc' },
      take: 100
    });
    const data = [];
    for (const row of rows) {
      try {
        const checked = await requireDirectConversation(row.id, schoolId, student.id, settings);
        data.push({ id: checked.id, participants: checked.participants, messageCount: row._count.messages, updatedAt: row.updatedAt });
      } catch { /* A revoked scope is deliberately omitted from the list. */ }
    }
    res.json({ data });
  } catch (error) { next(error); }
});

router.post('/:schoolId/collaboration/conversations', async (req: AuthenticatedRequest, res, next) => {
  try {
    const schoolId = idSchema.parse(req.params.schoolId);
    const input = z.object({ recipientMembershipId: idSchema }).parse(req.body);
    const { student } = await getStudentContext(schoolId, req);
    const settings = await getSettings(schoolId);
    if (!settings.studentDirectMessaging) throw new ApiError(403, 'STUDENT_MESSAGING_DISABLED', 'Student direct messaging is disabled by this school');
    await enforceCollaborationRateLimit(student.id, 'direct-conversation-create', 10, 60 * 60 * 1000);
    const target = await getTargetStudent(schoolId, input.recipientMembershipId);
    if (!target || !studentAudienceAllowed(student, target, settings.studentDirectMessagingScope, settings.studentCrossClassCollaboration, settings.studentCrossClassScope, settings.selectedClassroomIds)) {
      throw new ApiError(403, 'STUDENT_RECIPIENT_NOT_ELIGIBLE', 'This student is not eligible for direct messaging under the school policy');
    }
    const participantAId = student.id < target.id ? student.id : target.id;
    const participantBId = student.id < target.id ? target.id : student.id;
    const conversation = await prisma.schoolDirectConversation.upsert({
      where: { schoolId_participantAId_participantBId: { schoolId, participantAId, participantBId } },
      create: { schoolId, participantAId, participantBId },
      update: { status: 'ACTIVE' }
    });
    const checked = await requireDirectConversation(conversation.id, schoolId, student.id, settings);
    res.status(201).json({ data: checked });
  } catch (error) { next(error); }
});

router.get('/:schoolId/collaboration/conversations/:conversationId', async (req: AuthenticatedRequest, res, next) => {
  try {
    const schoolId = idSchema.parse(req.params.schoolId);
    const conversationId = idSchema.parse(req.params.conversationId);
    const { student } = await getStudentContext(schoolId, req);
    const settings = await getSettings(schoolId);
    const conversation = await requireDirectConversation(conversationId, schoolId, student.id, settings);
    const count = await prisma.schoolDirectMessage.count({ where: { conversationId } });
    res.json({ data: { id: conversation.id, status: conversation.status, participants: conversation.participants, messageCount: count, createdAt: conversation.createdAt, updatedAt: conversation.updatedAt } });
  } catch (error) { next(error); }
});

router.get('/:schoolId/collaboration/conversations/:conversationId/messages', async (req: AuthenticatedRequest, res, next) => {
  try {
    const schoolId = idSchema.parse(req.params.schoolId);
    const conversationId = idSchema.parse(req.params.conversationId);
    const { student } = await getStudentContext(schoolId, req);
    const settings = await getSettings(schoolId);
    await requireDirectConversation(conversationId, schoolId, student.id, settings);
    const messages = await prisma.schoolDirectMessage.findMany({
      where: { conversationId },
      include: { sender: { include: { user: { select: { username: true, displayName: true, avatarUrl: true } } } } },
      orderBy: { createdAt: 'desc' },
      take: 200
    });
    res.json({ data: messages.reverse().map(message => ({
      id: message.id, content: message.content, createdAt: message.createdAt,
      sender: {
        membershipId: message.sender.id,
        username: message.sender.user.username,
        displayName: message.sender.user.displayName,
        profilePicture: message.sender.user.avatarUrl
      }
    })) });
  } catch (error) { next(error); }
});

router.post('/:schoolId/collaboration/conversations/:conversationId/messages', async (req: AuthenticatedRequest, res, next) => {
  try {
    const schoolId = idSchema.parse(req.params.schoolId);
    const conversationId = idSchema.parse(req.params.conversationId);
    const input = z.object({ content: messageSchema }).parse(req.body);
    const { student } = await getStudentContext(schoolId, req);
    const settings = await getSettings(schoolId);
    await requireDirectConversation(conversationId, schoolId, student.id, settings);
    await enforceCollaborationRateLimit(student.id, 'direct-message-send', 30, 60 * 1000);
    const message = await prisma.schoolDirectMessage.create({
      data: { conversationId, senderMembershipId: student.id, content: input.content },
      include: { sender: { include: { user: { select: { username: true, displayName: true, avatarUrl: true } } } } }
    });
    await prisma.schoolDirectConversation.update({ where: { id: conversationId }, data: { updatedAt: new Date() } });
    res.status(201).json({ data: {
      id: message.id, content: message.content, createdAt: message.createdAt,
      sender: { membershipId: student.id, username: message.sender.user.username, displayName: message.sender.user.displayName, profilePicture: message.sender.user.avatarUrl }
    } });
  } catch (error) { next(error); }
});

// Persistent collaborative projects with independent project conversations.
router.get('/:schoolId/collaboration/projects', async (req: AuthenticatedRequest, res, next) => {
  try {
    const schoolId = idSchema.parse(req.params.schoolId);
    const { student } = await getStudentContext(schoolId, req);
    const projects = await prisma.schoolProject.findMany({
      where: { schoolId, status: { not: 'ARCHIVED' }, members: { some: { membershipId: student.id, membership: { status: 'ACTIVE' } } } },
      include: { _count: { select: { members: true, messages: true } } },
      orderBy: { updatedAt: 'desc' },
      take: 100
    });
    const visible = [];
    for (const project of projects) {
      try {
        await requireProjectMember(project.id, schoolId, student.id);
        visible.push({ id: project.id, schoolId: project.schoolId, name: project.name, description: project.description, objectives: project.objectives, status: project.status, classroomId: project.classroomId, dueAt: project.dueAt, dueAt: project.dueAt, createdAt: project.createdAt, updatedAt: project.updatedAt, memberCount: project._count.members, messageCount: project._count.messages });
      } catch { /* Current policy or membership revocation hides this project. */ }
    }
    res.json({ data: visible });
  } catch (error) { next(error); }
});

router.post('/:schoolId/collaboration/projects', async (req: AuthenticatedRequest, res, next) => {
  try {
    const schoolId = idSchema.parse(req.params.schoolId);
    const input = z.object({
      name: z.string().trim().min(2).max(120),
      dueAt: z.string().datetime().nullable().optional(),
      description: z.string().trim().max(4000).optional(),
      objectives: z.string().trim().max(4000).optional()
    }).parse(req.body);
    const { student } = await getStudentContext(schoolId, req);
    const settings = await getSettings(schoolId);
    if (!settings.studentProjectCreation) throw new ApiError(403, 'STUDENT_PROJECT_CREATION_DISABLED', 'Student project creation is disabled by this school');
    await enforceCollaborationRateLimit(student.id, 'project-create', 5, 60 * 60 * 1000);
    if (!student.student?.classroomId) throw new ApiError(403, 'STUDENT_CLASSROOM_REQUIRED', 'You must be assigned to a classroom before creating a school project');
    const project = await prisma.schoolProject.create({
      data: {
        schoolId, createdByMembershipId: student.id, classroomId: student.student.classroomId,
        name: input.name, dueAt: input.dueAt ? new Date(input.dueAt) : undefined, description: input.description, objectives: input.objectives,
        members: { create: { membershipId: student.id, role: 'CREATOR' } }
      },
      include: { members: { include: { membership: { include: { student: true, user: { select: { username: true, displayName: true, avatarUrl: true } } } } } } }
    });
    res.status(201).json({ data: { ...project, participants: project.members.map(member => projectMemberSummary({ membership: member.membership as StudentMembership, role: member.role })) } });
  } catch (error) { next(error); }
});

router.get('/:schoolId/collaboration/projects/:projectId', async (req: AuthenticatedRequest, res, next) => {
  try {
    const schoolId = idSchema.parse(req.params.schoolId);
    const projectId = idSchema.parse(req.params.projectId);
    const { student } = await getStudentContext(schoolId, req);
    const project = await requireProjectMember(projectId, schoolId, student.id);
    const settings = await getSettings(schoolId);
    const activeMembers = project.members.filter(member => member.membership.status === 'ACTIVE');
    if (activeMembers.some(member => member.membershipId !== student.id && !studentAudienceAllowed(student, member.membership as StudentMembership, settings.studentProjectScope, settings.studentCrossClassCollaboration, settings.studentCrossClassScope, settings.selectedClassroomIds))) {
      throw new ApiError(403, 'SCHOOL_PROJECT_SCOPE_REVOKED', 'Current school collaboration settings no longer permit access to this project');
    }
    res.json({ data: {
      id: project.id, schoolId: project.schoolId, name: project.name, description: project.description,
      objectives: project.objectives, status: project.status, classroomId: project.classroomId,
      createdAt: project.createdAt, updatedAt: project.updatedAt,
      participants: activeMembers.map(member => projectMemberSummary({ membership: member.membership as StudentMembership, role: member.role }))
    } });
  } catch (error) { next(error); }
});

router.post('/:schoolId/collaboration/projects/:projectId/invitations', async (req: AuthenticatedRequest, res, next) => {
  try {
    const schoolId = idSchema.parse(req.params.schoolId);
    const projectId = idSchema.parse(req.params.projectId);
    const input = z.object({ inviteeMembershipId: idSchema }).parse(req.body);
    const { student } = await getStudentContext(schoolId, req);
    const settings = await getSettings(schoolId);
    if (!settings.studentProjectInvitations) throw new ApiError(403, 'STUDENT_PROJECT_INVITATIONS_DISABLED', 'Student project invitations are disabled by this school');
    await enforceCollaborationRateLimit(student.id, 'project-invitation-create', 10, 60 * 60 * 1000);
    const project = await requireProjectMember(projectId, schoolId, student.id);
    if (project.status !== 'ACTIVE') throw new ApiError(409, 'PROJECT_NOT_ACTIVE', 'Invitations are unavailable for a completed project');
    const invitee = await getTargetStudent(schoolId, input.inviteeMembershipId);
    if (!invitee || !studentAudienceAllowed(student, invitee, settings.studentProjectScope, settings.studentCrossClassCollaboration, settings.studentCrossClassScope, settings.selectedClassroomIds)) {
      throw new ApiError(403, 'PROJECT_INVITEE_NOT_ELIGIBLE', 'This student is not eligible for this project under the school policy');
    }
    if (project.members.some(member => member.membershipId === invitee.id && member.membership.status === 'ACTIVE')) {
      throw new ApiError(409, 'PROJECT_MEMBER_EXISTS', 'This student is already a project participant');
    }
    const existing = await prisma.schoolProjectInvitation.findUnique({
      where: { projectId_inviteeMembershipId: { projectId, inviteeMembershipId: invitee.id } }
    });
    if (existing?.status === 'PENDING' && existing.expiresAt > new Date()) throw new ApiError(409, 'PROJECT_INVITATION_PENDING', 'This student already has a pending project invitation');
    const invitation = existing
      ? await prisma.schoolProjectInvitation.update({
          where: { id: existing.id },
          data: { status: 'PENDING', invitedByMembershipId: student.id, expiresAt: new Date(Date.now() + invitationLifetimeMs), acceptedAt: null }
        })
      : await prisma.schoolProjectInvitation.create({
          data: { projectId, inviteeMembershipId: invitee.id, invitedByMembershipId: student.id, expiresAt: new Date(Date.now() + invitationLifetimeMs) }
        });
    res.status(201).json({ data: invitation });
  } catch (error) { next(error); }
});

router.get('/:schoolId/collaboration/project-invitations', async (req: AuthenticatedRequest, res, next) => {
  try {
    const schoolId = idSchema.parse(req.params.schoolId);
    const { student } = await getStudentContext(schoolId, req);
    const settings = await getSettings(schoolId);
    if (!settings.studentProjectInvitations) throw new ApiError(403, 'STUDENT_PROJECT_INVITATIONS_DISABLED', 'Student project invitations are disabled by this school');
    const invitations = await prisma.schoolProjectInvitation.findMany({
      where: { inviteeMembershipId: student.id, status: 'PENDING', expiresAt: { gt: new Date() }, project: { schoolId, status: 'ACTIVE' } },
      include: {
        project: { select: { id: true, name: true, description: true, schoolId: true, createdByMembershipId: true } },
        invitedBy: { include: { user: { select: { username: true, displayName: true, avatarUrl: true } } } }
      },
      orderBy: { createdAt: 'desc' }
    });
    const eligible = [];
    for (const item of invitations) {
      const creator = await getTargetStudent(schoolId, item.project.createdByMembershipId);
      if (!creator || !studentAudienceAllowed(creator, student, settings.studentProjectScope, settings.studentCrossClassCollaboration, settings.studentCrossClassScope, settings.selectedClassroomIds)) continue;
      const { createdByMembershipId, ...project } = item.project;
      eligible.push({
        id: item.id, expiresAt: item.expiresAt, createdAt: item.createdAt, project,
        invitedBy: { membershipId: item.invitedBy.id, username: item.invitedBy.user.username, displayName: item.invitedBy.user.displayName, profilePicture: item.invitedBy.user.avatarUrl }
      });
    }
    res.json({ data: eligible });
  } catch (error) { next(error); }
});

router.post('/:schoolId/collaboration/project-invitations/:invitationId/accept', async (req: AuthenticatedRequest, res, next) => {
  try {
    const schoolId = idSchema.parse(req.params.schoolId);
    const invitationId = idSchema.parse(req.params.invitationId);
    const { student } = await getStudentContext(schoolId, req);
    const settings = await getSettings(schoolId);
    if (!settings.studentProjectInvitations) throw new ApiError(403, 'STUDENT_PROJECT_INVITATIONS_DISABLED', 'Student project invitations are disabled by this school');
    const invitation = await prisma.schoolProjectInvitation.findFirst({
      where: { id: invitationId, inviteeMembershipId: student.id, status: 'PENDING', expiresAt: { gt: new Date() }, project: { schoolId, status: 'ACTIVE' } },
      include: { project: { include: { creator: { include: { student: true } } } } }
    });
    if (!invitation) throw new ApiError(404, 'PROJECT_INVITATION_NOT_FOUND', 'This project invitation is unavailable');
    const creator = await getTargetStudent(schoolId, invitation.project.createdByMembershipId);
    if (!creator || !studentAudienceAllowed(creator, student, settings.studentProjectScope, settings.studentCrossClassCollaboration, settings.studentCrossClassScope, settings.selectedClassroomIds)) {
      throw new ApiError(403, 'PROJECT_INVITATION_ACCESS_REVOKED', 'School collaboration settings no longer permit you to join this project');
    }
    await prisma.$transaction(async tx => {
      const claimed = await tx.schoolProjectInvitation.updateMany({
        where: { id: invitation.id, status: 'PENDING', expiresAt: { gt: new Date() } },
        data: { status: 'ACCEPTED', acceptedAt: new Date() }
      });
      if (claimed.count !== 1) throw new ApiError(409, 'PROJECT_INVITATION_ALREADY_USED', 'This invitation has already been accepted or revoked');
      await tx.schoolProjectMember.upsert({
        where: { projectId_membershipId: { projectId: invitation.projectId, membershipId: student.id } },
        create: { projectId: invitation.projectId, membershipId: student.id, role: 'MEMBER' },
        update: {}
      });
    });
    res.json({ data: { invitationId, projectId: invitation.projectId, status: 'ACCEPTED' } });
  } catch (error) { next(error); }
});

router.delete('/:schoolId/collaboration/projects/:projectId/members/me', async (req: AuthenticatedRequest, res, next) => {
  try {
    const schoolId = idSchema.parse(req.params.schoolId);
    const projectId = idSchema.parse(req.params.projectId);
    const { student } = await getStudentContext(schoolId, req);
    const project = await requireProjectMember(projectId, schoolId, student.id);
    if (project.createdByMembershipId === student.id) throw new ApiError(409, 'PROJECT_CREATOR_CANNOT_LEAVE', 'The project creator must archive the project or transfer ownership before leaving');
    await prisma.schoolProjectMember.deleteMany({ where: { projectId, membershipId: student.id, role: 'MEMBER' } });
    res.status(204).send();
  } catch (error) { next(error); }
});

router.delete('/:schoolId/collaboration/projects/:projectId/members/:membershipId', async (req: AuthenticatedRequest, res, next) => {
  try {
    const schoolId = idSchema.parse(req.params.schoolId);
    const projectId = idSchema.parse(req.params.projectId);
    const membershipId = idSchema.parse(req.params.membershipId);
    const { student } = await getStudentContext(schoolId, req);
    const project = await requireProjectMember(projectId, schoolId, student.id);
    if (project.createdByMembershipId !== student.id) throw new ApiError(403, 'PROJECT_CREATOR_REQUIRED', 'Only the project creator can remove project participants');
    if (membershipId === student.id) throw new ApiError(409, 'PROJECT_CREATOR_CANNOT_REMOVE_SELF', 'The project creator cannot remove their own membership');
    const removed = await prisma.schoolProjectMember.deleteMany({ where: { projectId, membershipId, role: 'MEMBER' } });
    if (!removed.count) throw new ApiError(404, 'PROJECT_MEMBER_NOT_FOUND', 'This project participant was not found');
    res.status(204).send();
  } catch (error) { next(error); }
});

router.delete('/:schoolId/collaboration/projects/:projectId/invitations/:invitationId', async (req: AuthenticatedRequest, res, next) => {
  try {
    const schoolId = idSchema.parse(req.params.schoolId);
    const projectId = idSchema.parse(req.params.projectId);
    const invitationId = idSchema.parse(req.params.invitationId);
    const { student } = await getStudentContext(schoolId, req);
    const project = await requireProjectMember(projectId, schoolId, student.id);
    if (project.createdByMembershipId !== student.id) throw new ApiError(403, 'PROJECT_CREATOR_REQUIRED', 'Only the project creator can revoke project invitations');
    const revoked = await prisma.schoolProjectInvitation.updateMany({
      where: { id: invitationId, projectId, status: 'PENDING' },
      data: { status: 'REVOKED' }
    });
    if (!revoked.count) throw new ApiError(404, 'PROJECT_INVITATION_NOT_FOUND', 'This pending project invitation was not found');
    res.status(204).send();
  } catch (error) { next(error); }
});

router.get('/:schoolId/collaboration/projects/:projectId/messages', async (req: AuthenticatedRequest, res, next) => {
  try {
    const schoolId = idSchema.parse(req.params.schoolId);
    const projectId = idSchema.parse(req.params.projectId);
    const { student } = await getStudentContext(schoolId, req);
    await requireProjectMember(projectId, schoolId, student.id);
    const messages = await prisma.schoolProjectMessage.findMany({
      where: { projectId, sender: { status: 'ACTIVE', role: 'STUDENT' } },
      include: { sender: { include: { user: { select: { username: true, displayName: true, avatarUrl: true } } } } },
      orderBy: { createdAt: 'desc' },
      take: 300
    });
    res.json({ data: messages.reverse().map(message => ({
      id: message.id, content: message.content, createdAt: message.createdAt,
      sender: { membershipId: message.sender.id, username: message.sender.user.username, displayName: message.sender.user.displayName, profilePicture: message.sender.user.avatarUrl }
    })) });
  } catch (error) { next(error); }
});

router.post('/:schoolId/collaboration/projects/:projectId/messages', async (req: AuthenticatedRequest, res, next) => {
  try {
    const schoolId = idSchema.parse(req.params.schoolId);
    const projectId = idSchema.parse(req.params.projectId);
    const input = z.object({ content: messageSchema }).parse(req.body);
    const { student } = await getStudentContext(schoolId, req);
    const project = await requireProjectMember(projectId, schoolId, student.id);
    if (project.status !== 'ACTIVE') throw new ApiError(409, 'PROJECT_NOT_ACTIVE', 'Messages cannot be added to a completed project');
    await enforceCollaborationRateLimit(student.id, 'project-message-send', 30, 60 * 1000);
    const message = await prisma.schoolProjectMessage.create({
      data: { projectId, senderMembershipId: student.id, content: input.content },
      include: { sender: { include: { user: { select: { username: true, displayName: true, avatarUrl: true } } } } }
    });
    await prisma.schoolProject.update({ where: { id: projectId }, data: { updatedAt: new Date() } });
    res.status(201).json({ data: {
      id: message.id, content: message.content, createdAt: message.createdAt,
      sender: { membershipId: message.sender.id, username: message.sender.user.username, displayName: message.sender.user.displayName, profilePicture: message.sender.user.avatarUrl }
    } });
  } catch (error) { next(error); }
});

router.patch('/:schoolId/collaboration/projects/:projectId', async (req: AuthenticatedRequest, res, next) => {
  try {
    const schoolId = idSchema.parse(req.params.schoolId);
    const projectId = idSchema.parse(req.params.projectId);
    const input = z.object({
      name: z.string().trim().min(2).max(120).optional(),
      description: z.string().trim().max(4000).nullable().optional(),
      objectives: z.string().trim().max(4000).nullable().optional(),
      dueAt: z.string().datetime().nullable().optional(),
      status: z.enum(['ACTIVE', 'COMPLETED', 'ARCHIVED']).optional()
    }).strict().refine(value => Object.keys(value).length > 0).parse(req.body);
    const { student } = await getStudentContext(schoolId, req);
    const project = await requireProjectMember(projectId, schoolId, student.id);
    if (project.createdByMembershipId !== student.id) throw new ApiError(403, 'PROJECT_CREATOR_REQUIRED', 'Only the project creator can update project details');
    const updated = await prisma.schoolProject.update({ where: { id: projectId }, data: { ...input, ...(input.dueAt !== undefined ? { dueAt: input.dueAt ? new Date(input.dueAt) : null } : {}) } });
    res.json({ data: updated });
  } catch (error) { next(error); }
});

// Administrator oversight exposes project metadata and participant identities only, never private conversations.
router.get('/:schoolId/collaboration/admin/projects', async (req: AuthenticatedRequest, res, next) => {
  try {
    const schoolId = idSchema.parse(req.params.schoolId);
    const auth = principal(req);
    await requireSchoolMembership(schoolId, auth.subject, ['OWNER', 'ADMIN']);
    await activeSchool(schoolId);
    const projects = await prisma.schoolProject.findMany({
      where: { schoolId, status: { in: ['ACTIVE', 'COMPLETED'] } },
      include: {
        _count: { select: { members: true, messages: true } },
        members: {
          where: { membership: { schoolId, status: 'ACTIVE', role: 'STUDENT' } },
          include: {
            membership: {
              include: {
                student: true,
                user: { select: { username: true, displayName: true, avatarUrl: true } }
              }
            }
          },
          orderBy: { joinedAt: 'asc' }
        }
      },
      orderBy: { updatedAt: 'desc' },
      take: 100
    });
    res.json({ data: projects.map(project => ({
      id: project.id, name: project.name, description: project.description, objectives: project.objectives,
      status: project.status, classroomId: project.classroomId, createdAt: project.createdAt, updatedAt: project.updatedAt,
      memberCount: project._count.members, messageCount: project._count.messages,
      participants: project.members.map(member => projectMemberSummary({ membership: member.membership as StudentMembership, role: member.role }))
    })) });
  } catch (error) { next(error); }
});

router.get('/:schoolId/collaboration/admin/audit', async (req: AuthenticatedRequest, res, next) => {
  try {
    const schoolId = idSchema.parse(req.params.schoolId);
    const auth = principal(req);
    await requireSchoolMembership(schoolId, auth.subject, ['OWNER', 'ADMIN']);
    await activeSchool(schoolId);
    const events = await prisma.auditEvent.findMany({
      where: { eventType: 'school.collaboration', resourceType: 'school', resourceId: schoolId },
      include: { user: { select: { username: true, displayName: true } } },
      orderBy: { createdAt: 'desc' },
      take: 100
    });
    res.json({ data: events.map(event => ({
      id: event.id, action: event.action, status: event.status, metadata: event.metadata,
      createdAt: event.createdAt,
      actor: event.user ? { username: event.user.username, displayName: event.user.displayName } : null
    })) });
  } catch (error) { next(error); }
});

router.delete('/:schoolId/collaboration/admin/projects/:projectId/members/:membershipId', async (req: AuthenticatedRequest, res, next) => {
  try {
    const schoolId = idSchema.parse(req.params.schoolId);
    const projectId = idSchema.parse(req.params.projectId);
    const membershipId = idSchema.parse(req.params.membershipId);
    const auth = principal(req);
    await requireSchoolMembership(schoolId, auth.subject, ['OWNER', 'ADMIN']);
    await activeSchool(schoolId);
    const project = await prisma.schoolProject.findFirst({ where: { id: projectId, schoolId, status: { in: ['ACTIVE', 'COMPLETED'] } } });
    if (!project) throw new ApiError(404, 'SCHOOL_PROJECT_NOT_FOUND', 'This project was not found in this school');
    if (project.createdByMembershipId === membershipId) throw new ApiError(409, 'PROJECT_CREATOR_MUST_BE_ARCHIVED', 'Archive the project to revoke its creator and all participant access');
    const removed = await prisma.schoolProjectMember.deleteMany({ where: { projectId, membershipId } });
    if (!removed.count) throw new ApiError(404, 'PROJECT_MEMBER_NOT_FOUND', 'This project participant was not found');
    await prisma.schoolProjectInvitation.updateMany({
      where: { projectId, inviteeMembershipId: membershipId, status: 'PENDING' },
      data: { status: 'REVOKED' }
    });
    const user = await resolveEcosystemUser(auth);
    await recordAuditEvent({
      userId: user.id,
      correlationId: req.header('x-correlation-id') || undefined,
      eventType: 'school.collaboration',
      action: 'project.member_access_revoked',
      resourceType: 'school_project',
      resourceId: projectId,
      status: 'success',
      metadata: { schoolId, membershipId }
    });
    res.status(204).send();
  } catch (error) { next(error); }
});

router.post('/:schoolId/collaboration/admin/projects/:projectId/archive', async (req: AuthenticatedRequest, res, next) => {
  try {
    const schoolId = idSchema.parse(req.params.schoolId);
    const projectId = idSchema.parse(req.params.projectId);
    const auth = principal(req);
    await requireSchoolMembership(schoolId, auth.subject, ['OWNER', 'ADMIN']);
    await activeSchool(schoolId);
    const project = await prisma.schoolProject.findFirst({ where: { id: projectId, schoolId, status: { in: ['ACTIVE', 'COMPLETED'] } } });
    if (!project) throw new ApiError(404, 'SCHOOL_PROJECT_NOT_FOUND', 'This project was not found in this school');
    await prisma.$transaction([
      prisma.schoolProject.update({ where: { id: projectId }, data: { status: 'ARCHIVED' } }),
      prisma.schoolProjectInvitation.updateMany({ where: { projectId, status: 'PENDING' }, data: { status: 'REVOKED' } })
    ]);
    const user = await resolveEcosystemUser(auth);
    await recordAuditEvent({
      userId: user.id,
      correlationId: req.header('x-correlation-id') || undefined,
      eventType: 'school.collaboration',
      action: 'project.archived_by_admin',
      resourceType: 'school_project',
      resourceId: projectId,
      status: 'success',
      metadata: { schoolId }
    });
    res.json({ data: { id: projectId, status: 'ARCHIVED' } });
  } catch (error) { next(error); }
});

export const schoolCollaborationRouter = router;
