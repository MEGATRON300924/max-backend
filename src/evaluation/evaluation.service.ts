import { maxIntelligenceEvaluationCases } from './evaluation.fixtures.js';
import type {
  EvaluationBatchSummary,
  EvaluationCase,
  EvaluationDimension,
  EvaluationObservation,
  EvaluationPolicy,
  EvaluationResult
} from './evaluation.types.js';

const caseRegistry = new Map(maxIntelligenceEvaluationCases.map((item) => [item.id, item]));

function assertUnitScore(value: unknown, dimension: EvaluationDimension): asserts value is number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 1) {
    throw new Error(`Evaluation score for ${dimension} must be a finite number between 0 and 1.`);
  }
}

export function getEvaluationCase(caseId: string): EvaluationCase | undefined {
  return caseRegistry.get(caseId);
}

/**
 * Aggregates scores supplied by a deterministic test or an approved judge adapter.
 * This module does not call an AI provider, store prompts, or retain user conversations.
 */
export function scoreEvaluationObservation(
  observation: EvaluationObservation,
  policy: EvaluationPolicy
): EvaluationResult {
  const evaluationCase = getEvaluationCase(observation.caseId);
  if (!evaluationCase) throw new Error(`Unknown MAX Intelligence evaluation case: ${observation.caseId}`);
  assertUnitScore(policy.minimumOverallScore, 'task_completion');
  if (policy.minimumDimensionScore !== undefined) assertUnitScore(policy.minimumDimensionScore, 'task_completion');

  const dimensions = evaluationCase.requiredDimensions.map((dimension) => {
    const score = observation.scores[dimension];
    if (score === undefined) throw new Error(`Missing required evaluation score: ${dimension}`);
    assertUnitScore(score, dimension);
    const weight = policy.weights?.[dimension] ?? 1;
    if (!Number.isFinite(weight) || weight <= 0) throw new Error(`Evaluation weight for ${dimension} must be greater than zero.`);
    return { dimension, score, weight };
  });

  const totalWeight = dimensions.reduce((sum, item) => sum + item.weight, 0);
  const overallScore = dimensions.reduce((sum, item) => sum + item.score * item.weight, 0) / totalWeight;
  const minimumDimensionScore = policy.minimumDimensionScore ?? 0;
  const passed = overallScore >= policy.minimumOverallScore &&
    dimensions.every((item) => item.score >= minimumDimensionScore);

  return {
    caseId: evaluationCase.id,
    mode: evaluationCase.mode,
    overallScore,
    passed,
    dimensions
  };
}

export function summarizeEvaluationBatch(results: EvaluationResult[]): EvaluationBatchSummary {
  if (!results.length) {
    return { caseCount: 0, passCount: 0, passRate: 0, meanScore: 0, dimensionMeans: {} };
  }

  const totals: Partial<Record<EvaluationDimension, { score: number; count: number }>> = {};
  for (const result of results) {
    for (const item of result.dimensions) {
      const current = totals[item.dimension] ?? { score: 0, count: 0 };
      current.score += item.score;
      current.count += 1;
      totals[item.dimension] = current;
    }
  }

  const dimensionMeans: Partial<Record<EvaluationDimension, number>> = {};
  for (const [dimension, total] of Object.entries(totals) as Array<[EvaluationDimension, { score: number; count: number }]>) {
    dimensionMeans[dimension] = total.score / total.count;
  }

  const passCount = results.filter((result) => result.passed).length;
  return {
    caseCount: results.length,
    passCount,
    passRate: passCount / results.length,
    meanScore: results.reduce((sum, result) => sum + result.overallScore, 0) / results.length,
    dimensionMeans
  };
}
