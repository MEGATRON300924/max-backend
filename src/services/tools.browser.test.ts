import { describe, expect, it, vi } from 'vitest';

const envMock = vi.hoisted(() => ({
  TAVILY_API_KEY: 'tavily-test-key',
  EXA_API_KEY: '',
  GEMINI_API_KEY: ''
}));

vi.mock('../config/env.js', () => ({ env: envMock }));

import { listTools } from './tools.service.js';

describe('browser search tool availability', () => {
  it('enables web search when Tavily is configured without requiring a Gemini search key', () => {
    const tool = listTools().find((item) => item.name === 'browser.search');
    expect(tool?.enabled).toBe(true);
    expect(tool?.description).toContain('Tavily');
    expect(tool?.description).toContain('Exa fallback');
  });

  it('keeps browser page opening tied to Gemini URL Context configuration', () => {
    const tool = listTools().find((item) => item.name === 'browser.open');
    expect(tool?.enabled).toBe(false);
  });
});
