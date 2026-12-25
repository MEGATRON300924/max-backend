import { describe, expect, it } from 'vitest';
import { normalizeAiConversationTitle } from './conversation-title.service.js';

describe('normalizeAiConversationTitle', () => {
  it('strips wrappers and keeps a concise three-to-five-word title', () => {
    expect(normalizeAiConversationTitle('"Debugging a Vercel Deployment."')).toBe('Debugging a Vercel Deployment');
  });
  it('truncates titles to five words', () => {
    expect(normalizeAiConversationTitle('Building a Secure MAX Authentication System')).toBe('Building a Secure MAX Authentication');
  });
  it('rejects titles shorter than three words', () => {
    expect(normalizeAiConversationTitle('Photosynthesis Explained')).toBeNull();
  });
});
