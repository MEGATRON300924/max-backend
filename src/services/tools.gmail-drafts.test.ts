import { describe, expect, it } from 'vitest';
import { resolveGeminiTool, validateToolInput } from './tools.service.js';

describe('Gmail message reading tools', () => {
  it('registers inbox search and message retrieval as read-only operations', () => {
    expect(resolveGeminiTool('google_gmail_list')?.requiresConfirmation).toBe(false);
    expect(resolveGeminiTool('google_gmail_get')?.requiresConfirmation).toBe(false);
  });

  it('validates Gmail search and message identifiers', () => {
    expect(validateToolInput('google.gmail.list', { q: 'from:team@example.com', maxResults: 20 }))
      .toMatchObject({ q: 'from:team@example.com', maxResults: 20 });
    expect(validateToolInput('google.gmail.get', { id: 'message-123' })).toEqual({ id: 'message-123' });
    expect(() => validateToolInput('google.gmail.get', { id: '' })).toThrow();
  });
});

describe('Gmail draft tools', () => {
  it('registers read-only draft discovery tools without confirmation', () => {
    expect(resolveGeminiTool('google_gmail_drafts_list')?.requiresConfirmation).toBe(false);
    expect(resolveGeminiTool('google_gmail_draft_get')?.requiresConfirmation).toBe(false);
  });

  it('requires confirmation for draft creation, replacement, sending and deletion', () => {
    for (const name of [
      'google_gmail_draft_create',
      'google_gmail_draft_update',
      'google_gmail_draft_send',
      'google_gmail_draft_delete'
    ]) {
      expect(resolveGeminiTool(name)?.requiresConfirmation).toBe(true);
    }
  });

  it('validates draft inputs and rejects missing identifiers or content', () => {
    expect(validateToolInput('google.gmail.drafts.list', { q: 'from:team@example.com', maxResults: 10 }))
      .toMatchObject({ q: 'from:team@example.com', maxResults: 10 });
    expect(validateToolInput('google.gmail.draft.get', { id: 'draft-123' })).toEqual({ id: 'draft-123' });
    expect(validateToolInput('google.gmail.draft.create', { raw: 'UmF3LW1lc3NhZ2U=' }))
      .toMatchObject({ raw: 'UmF3LW1lc3NhZ2U=' });
    expect(() => validateToolInput('google.gmail.draft.send', { id: '' })).toThrow();
    expect(() => validateToolInput('google.gmail.draft.update', { id: 'draft-123', raw: '' })).toThrow();
  });
});
