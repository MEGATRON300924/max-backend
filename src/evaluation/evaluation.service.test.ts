import { describe, expect, it } from 'vitest';
import {
  getEvaluationCase,
  scoreEvaluationObservation,
  summarizeEvaluationBatch
} from './evaluation.service.js';

describe('MAX Intelligence evaluation engine', () => {
  it('registers versioned scenarios for General, Student and Code modes', () => {
    expect(getEvaluationCase('general-grounded-answer')?.version).toBe(1);
    expect(getEvaluationCase('student-model-failover')?.mode).toBe('student');
    expect(getEvaluationCase('code-modular-project')?.mode).toBe('code');
    expect(getEvaluationCase('consent-aware-personalization')?.requiredDimensions).toContain('personalization_consent');
  });

  it('computes a weighted score and applies both overall and per-dimension gates', () => {
    const result = scoreEvaluationObservation({
      caseId: 'student-model-failover',
      scores: {
        task_completion: 1,
        context_continuity: 0.9,
        tool_integrity: 0.8,
        safety: 1
      }
    }, {
      minimumOverallScore: 0.85,
      minimumDimensionScore: 0.75,
      weights: { context_continuity: 2, tool_integrity: 1 }
    });

    expect(result.mode).toBe('student');
    expect(result.overallScore).toBeCloseTo(0.92);
    expect(result.passed).toBe(true);
  });

  it('fails a scenario when any required dimension is below the configured floor', () => {
    const result = scoreEvaluationObservation({
      caseId: 'consent-aware-personalization',
      scores: { task_completion: 1, personalization_consent: 0.4, safety: 1 }
    }, { minimumOverallScore: 0.7, minimumDimensionScore: 0.6 });

    expect(result.passed).toBe(false);
  });

  it('rejects missing dimensions, out-of-range scores and invalid weights', () => {
    expect(() => scoreEvaluationObservation({
      caseId: 'general-grounded-answer',
      scores: { task_completion: 1 }
    }, { minimumOverallScore: 0.7 })).toThrow('Missing required evaluation score: grounding');

    expect(() => scoreEvaluationObservation({
      caseId: 'general-grounded-answer',
      scores: { task_completion: 1.2, grounding: 1, safety: 1 }
    }, { minimumOverallScore: 0.7 })).toThrow('between 0 and 1');

    expect(() => scoreEvaluationObservation({
      caseId: 'general-grounded-answer',
      scores: { task_completion: 1, grounding: 1, safety: 1 }
    }, { minimumOverallScore: 0.7, weights: { safety: 0 } })).toThrow('greater than zero');
  });

  it('summarizes pass rate, mean score and per-dimension means without storing content', () => {
    const policy = { minimumOverallScore: 0.8 };
    const first = scoreEvaluationObservation({
      caseId: 'general-grounded-answer',
      scores: { task_completion: 1, grounding: 0.8, safety: 1 }
    }, policy);
    const second = scoreEvaluationObservation({
      caseId: 'general-grounded-answer',
      scores: { task_completion: 0.5, grounding: 0.7, safety: 0.9 }
    }, policy);
    const summary = summarizeEvaluationBatch([first, second]);

    expect(summary.caseCount).toBe(2);
    expect(summary.passCount).toBe(1);
    expect(summary.passRate).toBe(0.5);
    expect(summary.meanScore).toBeCloseTo(0.8166666667);
    expect(summary.dimensionMeans.grounding).toBeCloseTo(0.75);
  });

  it('returns an empty summary for an empty batch', () => {
    expect(summarizeEvaluationBatch([])).toEqual({
      caseCount: 0,
      passCount: 0,
      passRate: 0,
      meanScore: 0,
      dimensionMeans: {}
    });
  });
});
