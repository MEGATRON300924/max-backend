import { describe, expect, it } from 'vitest';
import { formatIdentityResearchForChat, getIdentityResearchSubject, hasSupportedIdentityEvidence } from './identity-research.service.js';
describe('public identity research', () => {
  it('extracts a named subject from a direct identity question', () => expect(getIdentityResearchSubject('Who is Zion Opaaje?')).toBe('Zion Opaaje'));
  it('extracts subjects without requiring a question mark', () => expect(getIdentityResearchSubject("Tell me about Google's founders")).toBe("Google's founders"));
  it('does not research unresolved pronouns', () => expect(getIdentityResearchSubject('Who is him?')).toBeNull());
  it('does not trigger for unrelated questions', () => expect(getIdentityResearchSubject('How does Google Search work?')).toBeNull());

  it('requires both factual claims and attributable sources before supporting a profile', () => {
    expect(hasSupportedIdentityEvidence({ facts: ['Founded a company.'], sources: [{ title: 'About', url: 'https://example.com/about', host: 'example.com' }] })).toBe(true);
    expect(hasSupportedIdentityEvidence({ facts: [], sources: [{ title: 'About', url: 'https://example.com/about', host: 'example.com' }] })).toBe(false);
    expect(hasSupportedIdentityEvidence({ facts: ['Founded a company.'], sources: [] })).toBe(false);
  });

  it('emits a structured profile marker for the chat renderer', () => {
    const result = formatIdentityResearchForChat({
      subject: 'Zion Opaaje', displayName: 'Zion Opaaje', headline: 'Founder, The Tron Forge Limited',
      summary: 'A technology founder.', facts: ['Founded The Tron Forge Limited.'],
      profiles: [{ platform: 'LinkedIn', title: 'LinkedIn profile', url: 'https://linkedin.com/in/example' }],
      sources: [{ title: 'Official website', url: 'https://example.com/about', host: 'example.com' }], confidence: 'supported'
    });
    expect(result).toContain('[[MAX_PUBLIC_PROFILE:');
    expect(decodeURIComponent(result.match(/\[\[MAX_PUBLIC_PROFILE:(.+)\]\]/)?.[1] || '')).toContain('Zion Opaaje');
  });
});
