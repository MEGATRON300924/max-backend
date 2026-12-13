import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const jsonResponse = (status: number, payload: unknown) => new Response(JSON.stringify(payload), {
  status,
  headers: { 'content-type': 'application/json' }
});

describe('MAX model profile routing', () => {
  beforeEach(() => {
    vi.resetModules();
    vi.stubEnv('NODE_ENV', 'test');
    vi.stubEnv('GEMINI_API_KEY', 'general-primary-key');
    vi.stubEnv('GEMINI_MODEL', 'general-primary-model');
    vi.stubEnv('GEMINI_GENERAL_SECONDARY_API_KEY', 'general-backup-key');
    vi.stubEnv('GEMINI_GENERAL_SECONDARY_MODEL', 'general-secondary-model');
    vi.stubEnv('GEMINI_GENERAL_TERTIARY_API_KEY', 'general-backup-key');
    vi.stubEnv('GEMINI_GENERAL_TERTIARY_MODEL', 'general-tertiary-model');
    vi.stubEnv('GEMINI_FALLBACK_API_KEY', 'student-only-key');
    vi.stubEnv('GEMINI_FALLBACK_MODEL', 'student-model');
    vi.stubEnv('GEMINI_TERTIARY_API_KEY', 'code-only-key');
    vi.stubEnv('GEMINI_TERTIARY_MODEL', 'code-model');
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  it('fails over only across the three MAX General models', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(jsonResponse(429, { error: { message: 'RESOURCE_EXHAUSTED' } }))
      .mockResolvedValueOnce(jsonResponse(200, {
        id: 'general-interaction',
        output_text: 'General fallback response',
        steps: []
      }));
    vi.stubGlobal('fetch', fetchMock);

    const { generateGeminiResponseWithTools } = await import('./ai.service.js');
    const result = await generateGeminiResponseWithTools(
      [{ role: 'user', content: 'Hello MAX' }],
      [],
      'General system instruction'
    );

    expect(result.model).toBe('general-secondary-model');
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock.mock.calls[0]?.[1]?.headers).toMatchObject({ 'x-goog-api-key': 'general-primary-key' });
    expect(fetchMock.mock.calls[1]?.[1]?.headers).toMatchObject({ 'x-goog-api-key': 'general-backup-key' });
  });

  it('uses the General fallback models for document generation after a quota failure', async () => {
    const documentSpec = JSON.stringify({ filename: 'notes.txt', format: 'txt', title: 'Notes', content: 'Complete document' });
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(jsonResponse(429, { error: { message: 'RESOURCE_EXHAUSTED' } }))
      .mockResolvedValueOnce(jsonResponse(200, {
        candidates: [{ finishReason: 'STOP', content: { parts: [{ text: documentSpec }] } }]
      }));
    vi.stubGlobal('fetch', fetchMock);

    const { generateGeminiDocumentContent } = await import('./ai.service.js');
    const result = await generateGeminiDocumentContent('Create notes', 'You are MAX Document Writer');

    expect(result.model).toBe('general-secondary-model');
    expect(result.content).toBe(documentSpec);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('routes MAX Student exclusively to the dedicated Student model', async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(jsonResponse(200, {
      id: 'student-interaction',
      output_text: 'A guided explanation',
      steps: []
    }));
    vi.stubGlobal('fetch', fetchMock);

    const { generateGeminiResponseWithTools } = await import('./ai.service.js');
    const result = await generateGeminiResponseWithTools(
      [{ role: 'user', content: 'Explain fractions' }],
      [],
      'Student system instruction',
      undefined,
      'student'
    );

    const requestBody = JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body));
    expect(result.model).toBe('student-model');
    expect(requestBody.model).toBe('student-model');
    expect(fetchMock.mock.calls[0]?.[1]?.headers).toMatchObject({ 'x-goog-api-key': 'student-only-key' });
  });

  it('routes MAX Code exclusively to the dedicated Code model', async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(jsonResponse(200, {
      id: 'code-interaction',
      output_text: 'A code-focused response',
      steps: []
    }));
    vi.stubGlobal('fetch', fetchMock);

    const { generateGeminiResponseWithTools } = await import('./ai.service.js');
    const result = await generateGeminiResponseWithTools(
      [{ role: 'user', content: 'Review this function' }],
      [],
      'Code system instruction',
      undefined,
      'code'
    );

    const requestBody = JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body));
    expect(result.model).toBe('code-model');
    expect(requestBody.model).toBe('code-model');
    expect(fetchMock.mock.calls[0]?.[1]?.headers).toMatchObject({ 'x-goog-api-key': 'code-only-key' });
  });

  it('does not fall back from a dedicated Student model into the General pool', async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(jsonResponse(429, { error: { message: 'RESOURCE_EXHAUSTED' } }));
    vi.stubGlobal('fetch', fetchMock);

    const { generateGeminiResponseWithTools } = await import('./ai.service.js');
    await expect(generateGeminiResponseWithTools(
      [{ role: 'user', content: 'Help me revise' }],
      [],
      'Student system instruction',
      undefined,
      'student'
    )).rejects.toMatchObject({ code: 'AI_PROVIDER_ERROR' });

    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
