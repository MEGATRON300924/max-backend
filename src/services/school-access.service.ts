import { prisma } from '../lib/prisma.js';
import { ApiError } from '../middleware/errors.js';

export type SchoolRole = 'OWNER' | 'ADMIN' | 'TEACHER' | 'STUDENT' | 'STAFF' | 'PARENT';

export interface SchoolAccess {
  id: string;
  schoolId: string;
  authSubject: string;
  role: SchoolRole;
  status: string;
}

/**
 * Resolves school access from the verified MAX Auth principal.
 * Never accepts a role supplied by the client as an authorization decision.
 */
export async function requireSchoolMembership(
  schoolId: string,
  authSubject: string,
  allowedRoles?: SchoolRole[]
): Promise<SchoolAccess> {
  if (!schoolId || !authSubject) {
    throw new ApiError(400, 'SCHOOL_ACCESS_CONTEXT_REQUIRED', 'School and authenticated account are required');
  }

  const membership = await prisma.schoolMembership.findFirst({
    where: {
      schoolId,
      authSubject,
      status: 'ACTIVE'
    },
    select: {
      id: true,
      schoolId: true,
      authSubject: true,
      role: true,
      status: true
    }
  });

  if (!membership) {
    throw new ApiError(403, 'SCHOOL_ACCESS_DENIED', 'You do not have active access to this school');
  }

  if (allowedRoles?.length && !allowedRoles.includes(membership.role as SchoolRole)) {
    throw new ApiError(403, 'SCHOOL_ROLE_REQUIRED', 'Your school role is not permitted to perform this action');
  }

  return membership as SchoolAccess;
}
