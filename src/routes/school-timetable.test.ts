import { describe, expect, it } from 'vitest';
import { timetableTimesOverlap, validateTimetableTimeRange } from './school-timetable.js';

describe('school timetable validation', () => {
  it('accepts valid same-day time ranges', () => {
    expect(validateTimetableTimeRange('08:00', '09:30')).toBe(true);
  });
  it('rejects malformed or non-positive time ranges', () => {
    expect(validateTimetableTimeRange('8:00', '09:30')).toBe(false);
    expect(validateTimetableTimeRange('09:30', '09:30')).toBe(false);
    expect(validateTimetableTimeRange('10:00', '09:00')).toBe(false);
  });
  it('detects overlaps but permits adjacent lessons', () => {
    expect(timetableTimesOverlap('08:30', '09:30', '09:00', '10:00')).toBe(true);
    expect(timetableTimesOverlap('08:00', '09:00', '09:00', '10:00')).toBe(false);
  });
});
