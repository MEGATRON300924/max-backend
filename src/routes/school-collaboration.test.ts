import { describe, expect, it } from 'vitest';
import { classroomScopeAllows, studentAudienceAllowed } from './school-collaboration.js';

const student = (id: string, classroomId: string | null) => ({
  id,
  schoolId: 'school-1',
  authSubject: `auth-${id}`,
  role: 'STUDENT',
  status: 'ACTIVE',
  student: { id: `profile-${id}`, classroomId },
  user: { username: id, displayName: id, avatarUrl: null }
});

describe('school collaboration classroom policy', () => {
  it('allows only students assigned to the same classroom for SAME_CLASS', () => {
    expect(classroomScopeAllows('SAME_CLASS', 'class-a', 'class-a', [])).toBe(true);
    expect(classroomScopeAllows('SAME_CLASS', 'class-a', 'class-b', [])).toBe(false);
    expect(classroomScopeAllows('SAME_CLASS', null, null, [])).toBe(false);
  });

  it('allows only explicitly selected classrooms for SELECTED_CLASSES', () => {
    expect(classroomScopeAllows('SELECTED_CLASSES', 'class-a', 'class-b', ['class-a', 'class-b'])).toBe(true);
    expect(classroomScopeAllows('SELECTED_CLASSES', 'class-a', 'class-c', ['class-a', 'class-b'])).toBe(false);
  });

  it('allows school-wide scope only when the caller enables it', () => {
    expect(classroomScopeAllows('SCHOOL_WIDE', 'class-a', 'class-z', [])).toBe(true);
  });

  it('blocks self-messaging and cross-class access unless separately enabled', () => {
    const a = student('member-a', 'class-a');
    const b = student('member-b', 'class-b');
    expect(studentAudienceAllowed(a, a, 'SCHOOL_WIDE', true, 'SCHOOL_WIDE', [])).toBe(false);
    expect(studentAudienceAllowed(a, b, 'SCHOOL_WIDE', false, 'SCHOOL_WIDE', [])).toBe(false);
    expect(studentAudienceAllowed(a, b, 'SAME_CLASS', true, 'SCHOOL_WIDE', [])).toBe(true);
  });

  it('requires both students to be in the selected classroom set for cross-class scope', () => {
    const a = student('member-a', 'class-a');
    const b = student('member-b', 'class-b');
    expect(studentAudienceAllowed(a, b, 'SAME_CLASS', true, 'SELECTED_CLASSES', ['class-a', 'class-b'])).toBe(true);
    expect(studentAudienceAllowed(a, b, 'SAME_CLASS', true, 'SELECTED_CLASSES', ['class-a'])).toBe(false);
  });
});
