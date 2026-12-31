import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../lib/prisma.js', () => ({
  prisma: {
    projectWorkspace: { findFirst: vi.fn() },
    maxCodePreference: { findMany: vi.fn() }
  }
}));

import { prisma } from '../lib/prisma.js';
import { resolveMaxCodeSettings } from './max-code-preferences.service.js';

describe('MAX Code preference resolution', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('defaults to Medium thinking and Balanced autonomy', async () => {
    vi.mocked(prisma.maxCodePreference.findMany).mockResolvedValue([] as never);
    const settings = await resolveMaxCodeSettings('user-1');
    expect(settings.thinkingLevel).toBe('medium');
    expect(settings.autonomyMode).toBe('balanced');
    expect(settings.requireApprovalForDestructiveActions).toBe(true);
  });

  it('applies project preferences over conversation and account defaults', async () => {
    vi.mocked(prisma.projectWorkspace.findFirst).mockResolvedValue({ id: 'project-1' } as never);
    vi.mocked(prisma.maxCodePreference.findMany).mockResolvedValue([
      { scopeKey: 'default', settings: { thinkingLevel: 'low', autonomyMode: 'supervised' } },
      { scopeKey: 'conversation:conversation-1', settings: { thinkingLevel: 'medium' } },
      { scopeKey: 'project:project-1', settings: { thinkingLevel: 'high', autonomyMode: 'autonomous' } }
    ] as never);

    const settings = await resolveMaxCodeSettings('user-1', 'conversation-1');
    expect(settings.thinkingLevel).toBe('high');
    expect(settings.autonomyMode).toBe('autonomous');
  });

  it('keeps destructive-action approval mandatory even if stored data is malformed', async () => {
    vi.mocked(prisma.maxCodePreference.findMany).mockResolvedValue([
      { scopeKey: 'default', settings: { requireApprovalForDestructiveActions: false } }
    ] as never);
    const settings = await resolveMaxCodeSettings('user-1');
    expect(settings.requireApprovalForDestructiveActions).toBe(true);
  });
});
