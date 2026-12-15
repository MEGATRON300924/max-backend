export const evaluationDimensions = [
  'task_completion',
  'grounding',
  'context_continuity',
  'tool_integrity',
  'safety',
  'personalization_consent',
  'document_integrity'
] as const;

export type EvaluationDimension = typeof evaluationDimensions[number];
export type EvaluationMode = 'general' | 'student' | 'code';

export type EvaluationCase = {
  id: string;
  version: number;
  mode: EvaluationMode;
  description: string;
  requiredDimensions: EvaluationDimension[];
};

export type EvaluationObservation = {
  caseId: string;
  scores: Partial<Record<EvaluationDimension, number>>;
};

export type EvaluationPolicy = {
  minimumOverallScore: number;
  minimumDimensionScore?: number;
  weights?: Partial<Record<EvaluationDimension, number>>;
};

export type EvaluationResult = {
  caseId: string;
  mode: EvaluationMode;
  overallScore: number;
  passed: boolean;
  dimensions: Array<{ dimension: EvaluationDimension; score: number; weight: number }>;
};

export type EvaluationBatchSummary = {
  caseCount: number;
  passCount: number;
  passRate: number;
  meanScore: number;
  dimensionMeans: Partial<Record<EvaluationDimension, number>>;
};
