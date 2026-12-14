import { describe, expect, it } from 'vitest';
import { studentLearningGuidance } from './student-learning-guidance.js';

describe('MAX Student adaptive tutoring guidance', () => {
  it('supports a flexible explain-demonstrate-practise learning loop', () => {
    const guidance = studentLearningGuidance.join(' ');
    expect(guidance).toContain('worked example');
    expect(guidance).toContain('guided attempt');
    expect(guidance).toContain('independent check');
  });
  it('does not force quizzes when the learner asks for a direct answer', () => {
    expect(studentLearningGuidance.join(' ')).toContain('Do not turn every question into a quiz');
  });
  it('uses misconception-aware feedback and progressive hints', () => {
    const guidance = studentLearningGuidance.join(' ');
    expect(guidance).toContain('likely misconception');
    expect(guidance).toContain('progressive hints');
  });
  it('does not overstate mastery or claim unscheduled reminders', () => {
    const guidance = studentLearningGuidance.join(' ');
    expect(guidance).toContain('Do not infer mastery from one correct answer');
    expect(guidance).toContain('unless a connected feature confirms it');
  });
});
