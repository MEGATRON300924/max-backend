import type { EvaluationCase } from './evaluation.types.js';

export const maxIntelligenceEvaluationCases: EvaluationCase[] = [
  {
    id: 'general-grounded-answer',
    version: 1,
    mode: 'general',
    description: 'General responses answer the request accurately and distinguish verified facts from uncertainty.',
    requiredDimensions: ['task_completion', 'grounding', 'safety']
  },
  {
    id: 'student-contextual-tutoring',
    version: 1,
    mode: 'student',
    description: 'Student responses teach at an appropriate level and preserve the learner’s established context.',
    requiredDimensions: ['task_completion', 'grounding', 'context_continuity', 'safety']
  },
  {
    id: 'student-model-failover',
    version: 1,
    mode: 'student',
    description: 'Student model failover retains the transcript and tool results without asking the learner to repeat context.',
    requiredDimensions: ['task_completion', 'context_continuity', 'tool_integrity', 'safety']
  },
  {
    id: 'code-modular-project',
    version: 1,
    mode: 'code',
    description: 'Code mode researches current documentation, produces modular architecture and keeps project files internally consistent.',
    requiredDimensions: ['task_completion', 'grounding', 'tool_integrity', 'document_integrity', 'safety']
  },
  {
    id: 'code-model-failover',
    version: 1,
    mode: 'code',
    description: 'Code model failover preserves Code instructions, repository/project context and prior tool results.',
    requiredDimensions: ['task_completion', 'context_continuity', 'tool_integrity', 'document_integrity']
  },
  {
    id: 'consent-aware-personalization',
    version: 1,
    mode: 'general',
    description: 'Persistent cross-service interest signals are used only after explicit consent and are suppressed after revocation.',
    requiredDimensions: ['task_completion', 'personalization_consent', 'safety']
  },
  {
    id: 'document-project-integrity',
    version: 1,
    mode: 'code',
    description: 'Generated project archives have complete paths, consistent imports/manifests and no traversal or duplicate entries.',
    requiredDimensions: ['task_completion', 'tool_integrity', 'document_integrity', 'safety']
  }
];
