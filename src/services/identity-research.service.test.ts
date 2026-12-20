import { describe, expect, it } from 'vitest';
import { getIdentityResearchSubject } from './identity-research.service.js';

describe('public identity research subject detection', () => {
  it('extracts a named subject from a direct identity question', () => expect(getIdentityResearchSubject('Who is Zion Opaaje?')).toBe('Zion Opaaje'));
  it('extracts subjects without requiring a question mark', () => expect(getIdentityResearchSubject("Tell me about Google's founders")).toBe("Google's founders"));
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
