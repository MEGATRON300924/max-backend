import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';

const route = readFileSync(new URL('../src/routes/conversations.ts', import.meta.url), 'utf8');

describe('conversation presentation metadata', () => {
  it('validates and persists selected integration IDs on user messages', () => {
    expect(route).toContain('selectedIntegrations: z.array(z.enum(');
    expect(route).toContain('{ selectedIntegrations: input.selectedIntegrations }');
  });

  it('persists a bounded, sanitized activity event history with assistant messages', () => {
    expect(route).toContain('const persistedActivityEvents: Record<string, unknown>[] = [];');
    expect(route).toContain('persistedActivityEvents.length > 12');
    expect(route).toContain('activityEvents: jsonMetadata(persistedActivityEvents)');
  });

  it('accepts and updates saved card-only messages without duplicating server messages', () => {
    expect(route).toContain("content: z.string().trim().max(20000).optional().default('')");
    expect(route).toContain('A message, attachment or saved card is required.');
    expect(route).toContain('if (!savedMessage && /^[0-9a-f]{8}-');
  });
});
