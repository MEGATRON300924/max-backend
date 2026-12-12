import { describe, expect, it } from 'vitest';
import { schoolAnnouncementVisibilityFilter } from './school-announcements.js';

describe('school announcement visibility policy', () => {
  it('limits students to school-wide and their enrolled classroom announcements', () => {
    expect(schoolAnnouncementVisibilityFilter('STUDENT', 'class-1')).toEqual({
      status: 'PUBLISHED',
      OR: [{ audience: 'SCHOOL' }, { audience: 'CLASSROOM', classroomId: 'class-1' }]
    });
  });
  it('limits teachers to school-wide and explicitly assigned classrooms', () => {
    expect(schoolAnnouncementVisibilityFilter('TEACHER', undefined, ['class-1', 'class-2'])).toEqual({
      status: 'PUBLISHED',
      OR: [{ audience: 'SCHOOL' }, { audience: 'CLASSROOM', classroomId: { in: ['class-1', 'class-2'] } }]
    });
  });
  it('does not leak drafts or archived announcements to staff views', () => {
    expect(schoolAnnouncementVisibilityFilter('ADMIN')).toEqual({ status: 'PUBLISHED' });
  });
});
