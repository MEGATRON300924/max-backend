import { describe, expect, it } from 'vitest';
import { gradeMultipleChoice } from './school-quizzes.js';

describe('school quiz objective grading', () => {
  it('awards the configured points for an exact correct option id', () => {
    expect(gradeMultipleChoice('option-b', 'option-b', 2.5)).toBe(2.5);
  });
  it('awards zero for an incorrect or missing response', () => {
    expect(gradeMultipleChoice('option-a', 'option-b', 3)).toBe(0);
    expect(gradeMultipleChoice(null, 'option-b', 3)).toBe(0);
    expect(gradeMultipleChoice(undefined, 'option-b', 3)).toBe(0);
  });
  it('does not auto-grade subjective answers', () => {
    expect(gradeMultipleChoice('some written response', null, 5)).toBe(0);
  });
});
