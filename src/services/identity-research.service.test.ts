import { describe, expect, it } from 'vitest';
import { formatIdentityResearchForChat, getIdentityResearchSubject } from './identity-research.service.js';

describe('public identity research', () => {
  it('extracts a named subject from a direct identity question', () => {
    expect(getIdentityResearchSubject('Who is Zion Opaaje?')).toBe('Zion Opaaje');
  });

  it('extracts subjects without requiring a question mark', () => {
    expect(getIdentityResearchSubject("Tell me about Google's founders")).toBe("Google's founders");
  });

  it('does not research unresolved pronouns', () => {
    expect(getIdentityResearchSubject('Who is him?')).toBeNull();
  });

  it('does not trigger for unrelated questions', () => {
    expect(getIdentityResearchSubject('How does Google Search work?')).toBeNull();
  });

  it('renders retrieved source URLs and a Google Search link', () => {
    const result = formatIdentityResearchForChat({
      subject: 'Zion Opaaje',
      summary: 'Public sources identify the subject as a technology founder.',
      sources: [{ title: 'Official website', url: 'https://example.com/about', host: 'example.com' }]
    });
    expect(result).toContain('[Official website](https://example.com/about)');
    expect(result).toContain('https://www.google.com/search?q=Zion%20Opaaje');
    expect(result).toContain('matching name alone is not proof of identity');
  });
});
