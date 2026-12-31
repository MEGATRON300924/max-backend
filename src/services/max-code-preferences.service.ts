import { prisma } from '../lib/prisma.js';

export type MaxCodeThinkingLevel = 'low' | 'medium' | 'high';
export type MaxCodeAutonomyMode = 'supervised' | 'balanced' | 'autonomous';

export type MaxCodeSettings = {
  thinkingLevel: MaxCodeThinkingLevel;
  autonomyMode: MaxCodeAutonomyMode;
  deepAnalysis: boolean;
  dependencyAnalysis: boolean;
  testBeforeCompletion: boolean;
  selfCorrection: boolean;
  securityReview: boolean;
  documentationUpdates: boolean;
  allowTerminalCommands: boolean;
  allowFileModifications: boolean;
  allowPackageInstallation: boolean;
  allowNetworkAccess: boolean;
  requireApprovalForDestructiveActions: true;
  planBeforeEdit: boolean;
};

export const DEFAULT_MAX_CODE_SETTINGS: MaxCodeSettings = {
  thinkingLevel: 'medium',
  autonomyMode: 'balanced',
  deepAnalysis: true,
  dependencyAnalysis: true,
  testBeforeCompletion: true,
  selfCorrection: true,
  securityReview: true,
  documentationUpdates: false,
  allowTerminalCommands: true,
  allowFileModifications: true,
  allowPackageInstallation: false,
  allowNetworkAccess: false,
  requireApprovalForDestructiveActions: true,
  planBeforeEdit: true
};

function normalizeSettings(value: unknown): MaxCodeSettings {
  const saved = value && typeof value === 'object' && !Array.isArray(value)
    ? value as Partial<MaxCodeSettings>
    : {};
  const thinkingLevel = ['low', 'medium', 'high'].includes(String(saved.thinkingLevel))
    ? saved.thinkingLevel as MaxCodeThinkingLevel : DEFAULT_MAX_CODE_SETTINGS.thinkingLevel;
  const autonomyMode = ['supervised', 'balanced', 'autonomous'].includes(String(saved.autonomyMode))
    ? saved.autonomyMode as MaxCodeAutonomyMode : DEFAULT_MAX_CODE_SETTINGS.autonomyMode;
  const booleanKeys = [
    'deepAnalysis', 'dependencyAnalysis', 'testBeforeCompletion', 'selfCorrection',
    'securityReview', 'documentationUpdates', 'allowTerminalCommands',
    'allowFileModifications', 'allowPackageInstallation', 'allowNetworkAccess', 'planBeforeEdit'
  ] as const;
  const result = { ...DEFAULT_MAX_CODE_SETTINGS, thinkingLevel, autonomyMode };
  for (const key of booleanKeys) {
    if (typeof saved[key] === 'boolean') result[key] = saved[key] as never;
  }
  result.requireApprovalForDestructiveActions = true;
  return result;
}

export async function resolveMaxCodeSettings(userId: string, conversationId?: string): Promise<MaxCodeSettings> {
  const keys = conversationId ? ['conversation:' + conversationId, 'default'] : ['default'];
  const rows = await prisma.maxCodePreference.findMany({
    where: { userId, scopeKey: { in: keys } },
    select: { scopeKey: true, settings: true }
  });
  const byKey = new Map(rows.map(row => [row.scopeKey, row.settings]));
  const base = normalizeSettings(byKey.get('default'));
  const override = conversationId ? byKey.get('conversation:' + conversationId) : undefined;
  return override ? normalizeSettings({ ...base, ...(override as Record<string, unknown>) }) : base;
}
