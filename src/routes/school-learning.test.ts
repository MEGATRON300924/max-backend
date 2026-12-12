import { describe, expect, it } from 'vitest';
import { schoolLessonVisibilityFilter } from './school-learning.js';

describe('school lesson visibility policy', () => {
  it('restricts students to published lessons in their enrolled classroom', () => {
    expect(schoolLessonVisibilityFilter('STUDENT', 'student-membership', 'classroom-1')).toEqual({
      classroomId: 'classroom-1',
      status: 'PUBLISHED'
    });
  });

  it('restricts teachers to classrooms where they have an explicit teaching assignment', () => {
    expect(schoolLessonVisibilityFilter('TEACHER', 'teacher-membership')).toEqual({
      classroom: { teachingAssignments: { some: { teacherMembershipId: 'teacher-membership' } } }
    });
  });

  it('does not restrict school administrators to a single teacher assignment', () => {
    expect(schoolLessonVisibilityFilter('ADMIN', 'admin-membership')).toEqual({});
  });
});
