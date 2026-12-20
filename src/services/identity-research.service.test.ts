import { describe, expect, it, vi } from 'vitest';
import { getIdentityResearchSubject } from './identity-research.service.js';

describe('public identity research subject detection', () => {
  it('extracts a named subject from a direct identity question', () => expect(getIdentityResearchSubject('Who is Zion Opaaje?')).toBe('Zion Opaaje'));
  it('extracts subjects without requiring a question mark', () => expect(getIdentityResearchSubject("Tell me about Google's founders")).toBe("Google's founders"));
  it('supports information requests and proper-noun names beginning with The', () => {
    expect(getIdentityResearchSubject('Give me information about Zion Opaaje')).toBe('Zion Opaaje');
    expect(getIdentityResearchSubject('Who is The Tron Forge Limited?')).toBe('The Tron Forge Limited');
  });
  it('keeps proper-noun company names that start with The', () => expect(getIdentityResearchSubject('Who is The Tron Forge Limited?')).toBe('The Tron Forge Limited'));
  it('stops at a follow-up clause', () => expect(getIdentityResearchSubject('Who is Zion Opaaje and what does he do?')).toBe('Zion Opaaje'));
  it('does not research unresolved pronouns', () => expect(getIdentityResearchSubject('Who is him?')).toBeNull());
  it('does not treat roles or generic questions as identities', () => {
    expect(getIdentityResearchSubject('Who is the best footballer?')).toBeNull();
    expect(getIdentityResearchSubject('Who is your creator?')).toBeNull();
    expect(getIdentityResearchSubject('Tell me about your day')).toBeNull();
  });
  it('only treats "tell me about" as an identity request for proper nouns', () => expect(getIdentityResearchSubject('Tell me about react hooks')).toBeNull());
  it('does not trigger for unrelated questions', () => expect(getIdentityResearchSubject('How does Google Search work?')).toBeNull());
});

describe('researchViaWikipedia', () => {
  const respond = (body: unknown) => ({ ok: true, json: async () => body }) as Response;
  it('returns a profile for a matching article', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(respond(['elon musk', ['Elon Musk']]))
      .mockResolvedValueOnce(respond({ type: 'standard', title: 'Elon Musk', description: 'Businessman', extract: 'Elon Musk is an entrepreneur.', content_urls: { desktop: { page: 'https://en.wikipedia.org/wiki/Elon_Musk' } }, thumbnail: { source: 'https://upload.wikimedia.org/x.jpg' } }));
    const { researchViaWikipedia } = await import('./identity-research.service.js');
    const result = await researchViaWikipedia('elon musk', fetchMock as unknown as typeof fetch);
    expect(result?.displayName).toBe('Elon Musk');
    expect(result?.sources?.[0]?.host).toBe('en.wikipedia.org');
    expect(result?.image?.url).toContain('wikimedia');
  });
  it('rejects a non-matching article', async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(respond(['zion', ['Zion National Park']]));
    const { researchViaWikipedia } = await import('./identity-research.service.js');
    expect(await researchViaWikipedia('Zion Opaaje', fetchMock as unknown as typeof fetch)).toBeNull();
  });
});
