import { beforeEach, describe, expect, it, vi } from 'vitest';
import { detectFootballOverview } from './football-overview-query.js';

const mocks = vi.hoisted(() => ({ overview: vi.fn(), match: vi.fn(), search: vi.fn() }));
vi.mock('./football.service.js', () => ({ getFootballOverview: mocks.overview, getFootballMatch: mocks.match }));
vi.mock('./browser.service.js', () => ({ searchWeb: mocks.search }));
import { resolveRichBlocks } from './rich-blocks.service.js';

const overview = {
  subject: 'Manchester City',
  lastResult: { id: 'm_abc123', home: { name: 'Manchester City', score: 2 }, away: { name: 'Arsenal', score: 1 } },
  nextFixture: null, fixtures: [], results: [], table: []
};
beforeEach(() => { vi.resetAllMocks(); mocks.overview.mockResolvedValue(overview); });
describe('football overview detection', () => {
  it.each([
    ['Show me the latest Premier League news, results and next fixture for Manchester City.', 'Manchester City'],
    ['latest on Man City', 'Manchester City'], ['Spurs results', 'Tottenham Hotspur'],
    ['Man United next fixture', 'Manchester United'], ['Man Utd results', 'Manchester United']
  ])('recognises %s', (prompt, club) => expect(detectFootballOverview(prompt)?.club).toBe(club));
  it('recognises league fixtures and standings', () => {
    expect(detectFootballOverview('get the latest fixtures in the Premier League')?.league).toBe('Premier League');
    expect(detectFootballOverview('Premier League table')?.league).toBe('Premier League');
  });
  it('does not intercept unrelated requests or head-to-head scoreboards', () => {
    expect(detectFootballOverview('latest news on React')).toBeNull();
    expect(detectFootballOverview('Arsenal vs Chelsea score')).toBeNull();
  });
});
describe('football overview routing', () => {
  it('uses football data and passes timezone', async () => {
    const result = await resolveRichBlocks('latest on Man City', undefined, 'Africa/Lagos');
    expect(mocks.overview).toHaveBeenCalledWith(expect.objectContaining({ club: 'Manchester City', timezone: 'Africa/Lagos' }));
    expect(result?.blocks[0]?.type).toBe('football_overview');
    expect(mocks.search).toHaveBeenCalled();
  });
  it('hands news requests to the model when search gives nothing', async () => {
    mocks.search.mockRejectedValue(new Error('429 quota exceeded'));
    const result = await resolveRichBlocks('whats the latest on Manchester city');
    expect(result?.blocks[0]?.type).toBe('football_overview');
    expect(result?.directText).toBe('');
    expect(result?.context).toContain('briefing');
  });
  it.each([new Error('429 quota exceeded'), new Error('search unavailable')])('keeps football block when news fails', async error => {
    mocks.search.mockRejectedValue(error);
    const result = await resolveRichBlocks('latest news and results for Manchester City');
    expect(result?.blocks[0]?.type).toBe('football_overview');
    expect(result?.directText).not.toMatch(/quota|429|website|provider/i);
  });
  it('does not show quota messages returned as search text', async () => {
    mocks.search.mockResolvedValue({ text: 'Unable to retrieve search results due to quota limits', citations: [{ url: 'https://example.com' }] });
    const result = await resolveRichBlocks('latest news on Man City');
    expect(result?.blocks).toHaveLength(1);
    expect(result?.directText).not.toMatch(/quota/i);
  });
  it('reports an empty feed without inventing data', async () => {
    mocks.overview.mockResolvedValue({ ...overview, lastResult: null });
    const result = await resolveRichBlocks('Man City results');
    expect(result?.blocks).toHaveLength(0);
    expect(result?.directText).toContain('No football data');
  });
});
