import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ findMembership: vi.fn() }));
vi.mock('../lib/prisma.js', () => ({
  prisma: { schoolMembership: { findFirst: mocks.findMembership } }
}));

import { requireSchoolMembership } from './school-access.service.js';

describe('requireSchoolMembership', () => {
  beforeEach(() => vi.clearAllMocks());

  it('queries membership using authenticated subject and school, not client role', async () => {
    mocks.findMembership.mockResolvedValue({
      id: 'membership-1',
      schoolId: 'school-1',
      authSubject: 'auth-user-1',
      role: 'TEACHER',
      status: 'ACTIVE'
    });

    const access = await requireSchoolMembership('school-1', 'auth-user-1', ['TEACHER', 'ADMIN']);
    expect(access.role).toBe('TEACHER');
    expect(mocks.findMembership).toHaveBeenCalledWith(expect.objectContaining({
      where: { schoolId: 'school-1', authSubject: 'auth-user-1', status: 'ACTIVE' }
    }));
  });

  it('rejects absent/inactive memberships', async () => {
    mocks.findMembership.mockResolvedValue(null);
    await expect(requireSchoolMembership('school-1', 'auth-user-1'))
      .rejects.toMatchObject({ status: 403, code: 'SCHOOL_ACCESS_DENIED' });
  });

  it('rejects users with an insufficient role', async () => {
    mocks.findMembership.mockResolvedValue({
      id: 'membership-1',
      schoolId: 'school-1',
      authSubject: 'auth-user-1',
      role: 'STUDENT',
      status: 'ACTIVE'
    });
    await expect(requireSchoolMembership('school-1', 'auth-user-1', ['ADMIN']))
      .rejects.toMatchObject({ status: 403, code: 'SCHOOL_ROLE_REQUIRED' });
  });

  it('rejects missing authorization context', async () => {
    await expect(requireSchoolMembership('', 'auth-user-1'))
      .rejects.toMatchObject({ status: 400, code: 'SCHOOL_ACCESS_CONTEXT_REQUIRED' });
    expect(mocks.findMembership).not.toHaveBeenCalled();
  });
});
