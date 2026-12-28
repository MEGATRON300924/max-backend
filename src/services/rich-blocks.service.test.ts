import { describe, expect, it } from 'vitest';
import { footballResultDirectText, buildFootballContext, buildProfileBlock, detectFootballQuery, hasDisambiguatingWebEvidence, stripBlockMarkers, stripLegacyContext, toBlockImage } from './rich-blocks.service.js';
import { NO_INFO_SUMMARY } from './identity-research.service.js';

describe('football query detection', () => {
  it.each([
    ['Arsenal vs Chelsea', 'Arsenal', 'Chelsea'],
    ['arsenal v chelsea live score', 'arsenal', 'chelsea'],
    ["What's the score between Man City and Liverpool?", 'Man City', 'Liverpool'],
    ['who is winning Real Madrid vs Barcelona right now', 'Real Madrid', 'Barcelona'],
    ['Man Utd versus Spurs?', 'Man Utd', 'Spurs'],
    ['what is the score Arsenal vs Chelsea what time is it', 'Arsenal', 'Chelsea']
  ])('detects %s', (prompt, home, away) => {
    const result = detectFootballQuery(prompt);
    expect(result?.home).toBe(home);
    expect(result?.away).toBe(away);
  });
  it('requires a football keyword for "between X and Y"', () => {
    expect(detectFootballQuery('difference between cats and dogs')).toBeNull();
    expect(detectFootballQuery('score between Arsenal and Chelsea')?.away).toBe('Chelsea');
  });
  it('ignores long or malformed messages', () => {
    expect(detectFootballQuery('x'.repeat(200) + ' vs y')).toBeNull();
    expect(detectFootballQuery('Arsenal vs Arsenal')).toBeNull();
    expect(detectFootballQuery('how do I compare a vs b in sql')?.explicit).toBe(false);
  });
  it('marks keyword queries as explicit', () => {
    expect(detectFootballQuery('Arsenal vs Chelsea score')?.explicit).toBe(true);
    expect(detectFootballQuery('React vs Vue')?.explicit).toBe(false);
  });
  it('ignores lookup text appended by older clients', () => {
    const prompt = 'Arsenal vs Chelsea\n\n[VERIFIED FOOTBALL MATCH DATA — use these facts]\nFixture: A vs B\n[END VERIFIED FOOTBALL MATCH DATA]';
    expect(detectFootballQuery(prompt)?.home).toBe('Arsenal');
    expect(stripLegacyContext(prompt)).toBe('Arsenal vs Chelsea');
  });
});

describe('football context', () => {
  it('builds model context from structured data without helper wording', () => {
    const context = buildFootballContext({
      id: 'm_abc123', status: 'live', league: 'Premier League', minute: 63, extraMinute: null,
      home: { name: 'Arsenal', score: 1 }, away: { name: 'Chelsea', score: 0 },
      goals: [{ minute: 12, extraMinute: null, player: 'Saka', side: 'home' }]
    });
    expect(context).toContain('Score: 1-0');
    expect(context).toContain("12' Saka (Arsenal)");
    expect(context).toContain('Never mention data providers');
  });
});

describe('profile block', () => {
  const base = { subject: 'Zion Opaaje', displayName: 'Zion Opaaje', headline: 'Founder', summary: 'A founder.', facts: ['Founded TTFL'], profiles: [], sources: [{ title: 'Site', url: 'https://example.com', host: 'example.com' }], confidence: 'supported' as const };
  it('builds a block when sources and facts exist', () => {
    const block = buildProfileBlock(base, [{ url: 'https://upload.wikimedia.org/a.jpg', sourceUrl: '', title: 'a', credit: '', license: '' }]);
    expect(block?.name).toBe('Zion Opaaje');
    expect(block?.images).toHaveLength(1);
  });
  it('returns null when there is no evidence', () => {
    expect(buildProfileBlock({ ...base, sources: [] }, [])).toBeNull();
    expect(buildProfileBlock({ ...base, facts: [], summary: NO_INFO_SUMMARY }, [])).toBeNull();
  });
});


describe('public-web identity disambiguation', () => {
  const base = {
    subject: 'Jordan Smith', displayName: 'Jordan Smith', headline: 'Software founder',
    summary: 'A software founder with a documented professional history.',
    facts: ['Founded Example Labs'], profiles: [],
    sources: [
      { title: 'Official biography', url: 'https://example.com/about', host: 'example.com' },
      { title: 'Independent interview', url: 'https://news.example.org/interview', host: 'news.example.org' }
    ],
    confidence: 'supported' as const
  };
  it('accepts multiple independent source hosts and concrete facts', () => {
    expect(hasDisambiguatingWebEvidence(base)).toBe(true);
  });
  it('rejects a single source even when it contains facts', () => {
    expect(hasDisambiguatingWebEvidence({ ...base, sources: base.sources.slice(0, 1) })).toBe(false);
  });
  it('rejects multiple sources without concrete facts', () => {
    expect(hasDisambiguatingWebEvidence({ ...base, facts: [] })).toBe(false);
  });
  it('rejects limited-confidence research', () => {
    expect(hasDisambiguatingWebEvidence({ ...base, confidence: 'limited' })).toBe(false);
  });
});

describe('image blocks', () => {
  it('keeps https previews and drops insecure urls', () => {
    const image = { title: 'x', thumbnailUrl: 'https://upload.wikimedia.org/t.png', originalUrl: 'https://o', sourceUrl: 'https://s', license: 'CC0', artist: 'A', description: '' };
    expect(toBlockImage(image)?.url).toBe(image.thumbnailUrl);
    expect(toBlockImage({ ...image, thumbnailUrl: 'http://x/t.png' })).toBeNull();
  });
});

describe('marker stripping', () => {
  it('removes legacy profile and football markers', () => {
    expect(stripBlockMarkers('Answer\n\n[[MAX_PUBLIC_PROFILE:%7B%22a%22%7D]]')).toBe('Answer');
    expect(stripBlockMarkers('Hi [[MAX_PUBLIC_PROFILE:%7B%22a')).toBe('Hi');
    expect(stripBlockMarkers('Hi\n\n[FOOTBALL LOOKUP RESULT]\nx\n[END FOOTBALL LOOKUP RESULT]')).toBe('Hi');
  });
});

describe('direct football results', () => {
  const match = { id: 'm_abc123', status: 'full_time', home: { name: 'Manchester United', score: 2 }, away: { name: 'Nottingham Forest', score: 0 } };
  it('answers a simple winner question without a model continuation', () => {
    expect(footballResultDirectText('Who won man utd vs Nottingham?', match)).toBe('Manchester United beat Nottingham Forest 2–0.');
  });
  it('handles away wins and draws', () => {
    expect(footballResultDirectText('What was the score of A vs B?', { ...match, home: { name: 'A', score: 0 }, away: { name: 'B', score: 1 } })).toBe('B beat A 1–0.');
    expect(footballResultDirectText('Who won A vs B?', { ...match, home: { name: 'A', score: 1 }, away: { name: 'B', score: 1 } })).toContain('a draw');
  });
  it('does not bypass detail requests or unfinished fixtures', () => {
    expect(footballResultDirectText('Who won A vs B and who scored?', match)).toBe('');
    expect(footballResultDirectText('Who won A vs B?', { ...match, status: 'live' })).toBe('');
    expect(footballResultDirectText('Who won A vs B?', { ...match, home: { name: 'A', score: null } })).toBe('');
  });
});
