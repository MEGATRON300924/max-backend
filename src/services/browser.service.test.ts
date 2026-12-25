import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const envMock = vi.hoisted(() => ({
  TAVILY_API_KEY: 'tavily-test-key',
  EXA_API_KEY: 'exa-test-key',
  WEB_SEARCH_TIMEOUT_MS: 1000,
  GEMINI_API_KEY: ''
}));

vi.mock('../config/env.js', () => ({ env: envMock }));
vi.mock('../config/logger.js', () => ({ logger: { warn: vi.fn(), info: vi.fn() } }));

import { searchWeb } from './browser.service.js';

describe('searchWeb provider routing', () => {
  beforeEach(() => vi.stubGlobal('fetch', vi.fn()));
  afterEach(() => vi.unstubAllGlobals());

  it('uses Tavily first and returns source citations', async () => {
    vi.mocked(fetch).mockResolvedValueOnce(new Response(JSON.stringify({
      answer: 'A concise answer.',
      results: [{ title: 'Official source', url: 'https://example.com/article', content: 'Verified excerpt.' }]
    }), { status: 200 }));
    const result = await searchWeb('current topic');
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(String(vi.mocked(fetch).mock.calls[0]?.[0])).toContain('api.tavily.com/search');
    expect(result.text).toContain('Verified excerpt.');
    expect(result.citations[0]?.url).toBe('https://example.com/article');
  });

  it('falls back to Exa when Tavily is unavailable', async () => {
    vi.mocked(fetch)
      .mockResolvedValueOnce(new Response('quota exceeded', { status: 429 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({
        results: [{ title: 'Backup source', url: 'https://example.org/story', text: 'Backup excerpt.' }]
      }), { status: 200 }));
    const result = await searchWeb('current topic');
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(String(vi.mocked(fetch).mock.calls[1]?.[0])).toContain('api.exa.ai/search');
    expect(result.text).toContain('Backup excerpt.');
    expect(result.citations[0]?.url).toBe('https://example.org/story');
  });

  it('returns a safe unavailable error when both providers fail', async () => {
    vi.mocked(fetch)
      .mockResolvedValueOnce(new Response('quota exceeded', { status: 429 }))
      .mockResolvedValueOnce(new Response('provider unavailable', { status: 503 }));
    await expect(searchWeb('current topic')).rejects.toThrow('Live web search is temporarily unavailable.');
    expect(fetch).toHaveBeenCalledTimes(2);
  });
});
