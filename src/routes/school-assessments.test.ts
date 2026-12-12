import { describe, expect, it } from 'vitest';
import { schoolAssignmentVisibilityFilter } from './school-assessments.js';

describe('school assignment visibility policy', () => {
  it('limits students to published assignments in their enrolled classroom', () => {
    expect(schoolAssignmentVisibilityFilter('STUDENT', 'class-1')).toEqual({
      classroomId: 'class-1', status: 'PUBLISHED'
    });
  });
  it('limits teachers to their explicitly assigned classroom and subject pairs', () => {
    expect(schoolAssignmentVisibilityFilter('TEACHER', undefined, [
      { classroomId: 'class-1', subjectId: 'math' },
      { classroomId: 'class-2', subjectId: 'science' }
    ])).toEqual({
      OR: [
        { classroomId: 'class-1', subjectId: 'math' },
        { classroomId: 'class-2', subjectId: 'science' }
      ]
    });
  });
  it('returns no teacher scope when there are no assignments', () => {
    expect(schoolAssignmentVisibilityFilter('TEACHER')).toEqual({ OR: [] });
  });
  it('does not impose teacher assignment filters on school administrators', () => {
    expect(schoolAssignmentVisibilityFilter('ADMIN')).toEqual({});
  });
});
