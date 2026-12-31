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
    vi.stubEnv('GEMINI_CODE_SECONDARY_API_KEY', 'code-secondary-key');
    vi.stubEnv('GEMINI_CODE_SECONDARY_MODEL', 'code-secondary-model');
    vi.stubEnv('GEMINI_CODE_TERTIARY_API_KEY', 'code-tertiary-key');
    vi.stubEnv('GEMINI_CODE_TERTIARY_MODEL', 'code-tertiary-model');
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

  it('fails over multimodal image analysis to the next General model and preserves the image input', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(jsonResponse(429, { error: { message: 'RESOURCE_EXHAUSTED' } }))
      .mockResolvedValueOnce(jsonResponse(200, {
        candidates: [{ finishReason: 'STOP', content: { parts: [{ text: 'A person is holding a red umbrella.' }] } }]
      }));
    vi.stubGlobal('fetch', fetchMock);

    const { generateGeminiMultimodalContent } = await import('./ai.service.js');
    const image = { mimeType: 'image/png' as const, dataBase64: 'iVBORw0KGgo=' };
    const result = await generateGeminiMultimodalContent('Describe this image', image, 'MAX Vision system rules');

    expect(result.model).toBe('general-secondary-model');
    expect(result.content).toContain('red umbrella');
    expect(fetchMock).toHaveBeenCalledTimes(2);
    const body = JSON.parse(String(fetchMock.mock.calls[1]?.[1]?.body));
    expect(body.systemInstruction.parts[0].text).toBe('MAX Vision system rules');
    expect(body.contents[0].parts[1].inline_data).toEqual({ mime_type: 'image/png', data: image.dataBase64 });
  });

  it('does not fail over multimodal requests for non-retryable provider errors', async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(jsonResponse(400, { error: { message: 'Invalid image input' } }));
    vi.stubGlobal('fetch', fetchMock);
    const { generateGeminiMultimodalContent } = await import('./ai.service.js');
    await expect(generateGeminiMultimodalContent('Describe', {
      mimeType: 'image/jpeg', dataBase64: '/9j/'
    }, 'System')).rejects.toThrow('Invalid image input');
    expect(fetchMock).toHaveBeenCalledTimes(1);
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

  it('sends the selected MAX Code thinking level to Gemini 3 models', async () => {
    vi.stubEnv('GEMINI_TERTIARY_MODEL', 'gemini-3.8-flash');
    const fetchMock = vi.fn().mockResolvedValueOnce(jsonResponse(200, {
      id: 'code-thinking-interaction',
      output_text: 'A deeply reasoned coding response',
      steps: []
    }));
    vi.stubGlobal('fetch', fetchMock);

    const { generateGeminiResponseWithTools } = await import('./ai.service.js');
    await generateGeminiResponseWithTools(
      [{ role: 'user', content: 'Debug this race condition' }],
      [],
      'Code system instruction',
      undefined,
      'code',
      'high'
    );

    const requestBody = JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body));
    expect(requestBody.generation_config).toEqual({ thinking_level: 'high' });
  });

  it('falls back from the dedicated Student model to the primary model without losing the conversation input', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(jsonResponse(429, { error: { message: 'RESOURCE_EXHAUSTED' } }))
      .mockResolvedValueOnce(jsonResponse(200, { id: 'student-fallback-interaction', output_text: 'A continued guided explanation', steps: [] }));
    vi.stubGlobal('fetch', fetchMock);

    const { generateGeminiResponseWithTools } = await import('./ai.service.js');
    const turns = [
      { role: 'user' as const, content: 'I am revising fractions. Use visual examples.' },
      { role: 'model' as const, content: 'We will use a pizza divided into equal parts.' },
      { role: 'user' as const, content: 'Now explain 3/4.' }
    ];
    const result = await generateGeminiResponseWithTools(turns, [], 'Student system instruction', undefined, 'student');

    expect(result.model).toBe('general-primary-model');
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(JSON.parse(String(fetchMock.mock.calls[1]?.[1]?.body)).input).toEqual(turns.map(turn => ({
      type: turn.role === 'user' ? 'user_input' : 'model_output', content: [{ type: 'text', text: turn.content }]
    })));
  });

  it('continues an in-progress Student interaction on the primary model after a quota failure', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(jsonResponse(429, { error: { message: 'RESOURCE_EXHAUSTED' } }))
      .mockResolvedValueOnce(jsonResponse(200, { id: 'continued-on-primary', output_text: 'Here is the next step, using the earlier research.', steps: [] }));
    vi.stubGlobal('fetch', fetchMock);

    const { continueGeminiInteraction } = await import('./ai.service.js');
    const functionResults = [{
      name: 'browser_search',
      callId: 'search-1',
      result: { query: 'fractions visual models', sources: [{ title: 'Verified source', url: 'https://example.edu/fractions' }] }
    }];
    const result = await continueGeminiInteraction('student-interaction-id', functionResults, [], 'Student system instruction', 'student', 'student-model');

    expect(result.model).toBe('general-primary-model');
    expect(fetchMock).toHaveBeenCalledTimes(2);
    const body = JSON.parse(String(fetchMock.mock.calls[1]?.[1]?.body));
    expect(body.previous_interaction_id).toBe('student-interaction-id');
    expect(body.input).toEqual([{
      type: 'function_result',
      name: 'browser_search',
      call_id: 'search-1',
      result: functionResults[0]?.result
    }]);
  });

  it('fails over MAX Code to its dedicated secondary model while retaining Code instructions', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(jsonResponse(503, { error: { message: 'Model temporarily unavailable' } }))
      .mockResolvedValueOnce(jsonResponse(200, { id: 'code-fallback', output_text: 'Modular implementation', steps: [] }));
    vi.stubGlobal('fetch', fetchMock);

    const { generateGeminiResponseWithTools } = await import('./ai.service.js');
    const result = await generateGeminiResponseWithTools(
      [{ role: 'user', content: 'Build a reusable Flutter home button widget' }],
      [],
      'MAX Code modular architecture instructions',
      undefined,
      'code'
    );

    expect(result.model).toBe('code-secondary-model');
    expect(fetchMock.mock.calls[1]?.[1]?.headers).toMatchObject({ 'x-goog-api-key': 'code-secondary-key' });
    expect(JSON.parse(String(fetchMock.mock.calls[1]?.[1]?.body)).system_instruction).toBe('MAX Code modular architecture instructions');
  });



  it('keeps a MAX Code tool continuation on the dedicated Code provider chain', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(jsonResponse(429, { error: { message: 'RESOURCE_EXHAUSTED' } }))
      .mockResolvedValueOnce(jsonResponse(200, {
        id: 'continued-code-secondary',
        output_text: 'The implementation is ready.',
        steps: []
      }));
    vi.stubGlobal('fetch', fetchMock);

    const { continueGeminiInteraction } = await import('./ai.service.js');
    const result = await continueGeminiInteraction(
      'code-interaction-id',
      [{ name: 'github.inspect_repository', callId: 'inspect-1', result: { files: ['src/index.ts'] } }],
      [],
      'MAX Code engineering instructions',
      'code',
      'code-model'
    );

    expect(result.model).toBe('code-secondary-model');
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock.mock.calls[1]?.[1]?.headers).toMatchObject({ 'x-goog-api-key': 'code-secondary-key' });
    const body = JSON.parse(String(fetchMock.mock.calls[1]?.[1]?.body));
    expect(body.previous_interaction_id).toBe('code-interaction-id');
    expect(body.input).toEqual([{
      type: 'function_result',
      name: 'github.inspect_repository',
      call_id: 'inspect-1',
      result: { files: ['src/index.ts'] }
    }]);
  });

  it('fails over MAX Code from its single dedicated key to the existing shared Gemini keys', async () => {
    vi.stubEnv('GEMINI_CODE_SECONDARY_API_KEY', '');
    vi.stubEnv('GEMINI_CODE_SECONDARY_MODEL', '');
    vi.stubEnv('GEMINI_CODE_TERTIARY_API_KEY', '');
    vi.stubEnv('GEMINI_CODE_TERTIARY_MODEL', '');
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(jsonResponse(503, { error: { message: 'Code model temporarily unavailable' } }))
      .mockResolvedValueOnce(jsonResponse(200, {
        id: 'code-general-fallback',
        output_text: 'The secure API implementation is ready.',
        steps: []
      }));
    vi.stubGlobal('fetch', fetchMock);

    const { generateGeminiResponseWithTools } = await import('./ai.service.js');
    const result = await generateGeminiResponseWithTools(
      [{ role: 'user', content: 'Implement a secure API' }],
      [],
      'MAX Code instructions',
      undefined,
      'code'
    );
    expect(result.model).toBe('general-primary-model');
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock.mock.calls[0]?.[1]?.headers).toMatchObject({ 'x-goog-api-key': 'code-only-key' });
    expect(fetchMock.mock.calls[1]?.[1]?.headers).toMatchObject({ 'x-goog-api-key': 'general-primary-key' });
  });


  it('sends structured tool results directly during streaming MAX Code continuations', async () => {
    const streamBody = [
      'data: ' + JSON.stringify({ event_type: 'interaction.created', interaction: { id: 'continued-stream', status: 'in_progress' } }),
      'data: ' + JSON.stringify({ event_type: 'step.delta', index: 0, delta: { type: 'text', text: 'Repository review complete.' } }),
      ''
    ].join('\\n');
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(jsonResponse(503, { error: { message: 'Dedicated Code model unavailable' } }))
      .mockResolvedValueOnce(new Response(streamBody, { status: 200, headers: { 'content-type': 'text/event-stream' } }));
    vi.stubGlobal('fetch', fetchMock);

    const { streamGeminiInteraction } = await import('./ai.service.js');
    const toolResult = { repository: 'MEGATRON300924/taskflow', files: ['README.md', 'src/index.ts'] };
    const result = await streamGeminiInteraction(
      'taskflow-interaction',
      [{ name: 'github.repository.inspect', callId: 'inspect-taskflow', result: toolResult }],
      [],
      'MAX Code instructions',
      () => undefined,
      'code',
      'code-model'
    );

    expect(result.text).toBe('Repository review complete.');
    expect(fetchMock).toHaveBeenCalledTimes(2);
    const body = JSON.parse(String(fetchMock.mock.calls[1]?.[1]?.body));
    expect(body.previous_interaction_id).toBe('taskflow-interaction');
    expect(body.input).toEqual([{
      type: 'function_result',
      name: 'github.repository.inspect',
      call_id: 'inspect-taskflow',
      result: toolResult
    }]);
  });

  it('fails over a MAX Code stream to its dedicated secondary model before emitting output', async () => {
    const streamBody = [
      'data: ' + JSON.stringify({ event_type: 'interaction.created', interaction: { id: 'code-stream-secondary', status: 'in_progress' } }),
      'data: ' + JSON.stringify({ event_type: 'step.delta', index: 0, delta: { type: 'text', text: 'Code response from the backup model.' } }),
      ''
    ].join('\n');
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(jsonResponse(429, { error: { message: 'RESOURCE_EXHAUSTED' } }))
      .mockResolvedValueOnce(new Response(streamBody, { status: 200, headers: { 'content-type': 'text/event-stream' } }));
    vi.stubGlobal('fetch', fetchMock);

    const { streamGeminiResponseWithTools } = await import('./ai.service.js');
    const chunks: string[] = [];
    const result = await streamGeminiResponseWithTools(
      [{ role: 'user', content: 'Implement a typed API client.' }],
      [],
      'MAX Code streaming instructions',
      chunk => chunks.push(chunk),
      'code'
    );

    expect(result.model).toBe('code-secondary-model');
    expect(chunks.join('')).toBe('Code response from the backup model.');
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock.mock.calls[1]?.[1]?.headers).toMatchObject({ 'x-goog-api-key': 'code-secondary-key' });
  });

  it('starts a Student stream on the primary model when the dedicated model is unavailable', async () => {
    const streamBody = [
      'data: ' + JSON.stringify({ event_type: 'interaction.created', interaction: { id: 'student-stream-fallback', status: 'in_progress' } }),
      'data: ' + JSON.stringify({ event_type: 'step.delta', index: 0, delta: { type: 'text', text: 'Continuing the lesson.' } }),
      ''
    ].join('\n');
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(jsonResponse(429, { error: { message: 'RESOURCE_EXHAUSTED' } }))
      .mockResolvedValueOnce(new Response(streamBody, { status: 200, headers: { 'content-type': 'text/event-stream' } }));
    vi.stubGlobal('fetch', fetchMock);

    const { streamGeminiResponseWithTools } = await import('./ai.service.js');
    const chunks: string[] = [];
    const result = await streamGeminiResponseWithTools(
      [{ role: 'user', content: 'Continue my lesson about fractions.' }],
      [],
      'Student system instruction',
      chunk => chunks.push(chunk),
      'student'
    );

    expect(result.model).toBe('general-primary-model');
    expect(chunks.join('')).toBe('Continuing the lesson.');
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('does not replay a MAX Code request when a stream fails after emitting output', async () => {
    const encoder = new TextEncoder();
    let emittedChunk = false;
    const brokenStream = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (!emittedChunk) {
          emittedChunk = true;
          controller.enqueue(encoder.encode([
            'data: ' + JSON.stringify({ event_type: 'interaction.created', interaction: { id: 'interrupted-code-stream', status: 'in_progress' } }),
            'data: ' + JSON.stringify({ event_type: 'step.delta', index: 0, delta: { type: 'text', text: 'Partial implementation' } }),
            ''
          ].join('\n')));
          return;
        }
        controller.error(new Error('upstream connection reset'));
      }
    });
    const fetchMock = vi.fn().mockResolvedValueOnce(new Response(brokenStream, {
      status: 200,
      headers: { 'content-type': 'text/event-stream' }
    }));
    vi.stubGlobal('fetch', fetchMock);

    const { streamGeminiResponseWithTools } = await import('./ai.service.js');
    const chunks: string[] = [];
    await expect(streamGeminiResponseWithTools(
      [{ role: 'user', content: 'Implement a secure API' }],
      [],
      'MAX Code instructions',
      chunk => chunks.push(chunk),
      'code'
    )).rejects.toMatchObject({ code: 'AI_STREAM_INTERRUPTED' });

    expect(chunks.join('')).toBe('Partial implementation');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('fails over a MAX Code stream when a successful HTTP response has no body', async () => {
    const streamBody = [
      'data: ' + JSON.stringify({ event_type: 'interaction.created', interaction: { id: 'code-empty-body-fallback', status: 'in_progress' } }),
      'data: ' + JSON.stringify({ event_type: 'step.delta', index: 0, delta: { type: 'text', text: 'Recovered Code response.' } }),
      ''
    ].join('\n');
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response(null, { status: 200 }))
      .mockResolvedValueOnce(new Response(streamBody, { status: 200, headers: { 'content-type': 'text/event-stream' } }));
    vi.stubGlobal('fetch', fetchMock);

    const { streamGeminiResponseWithTools } = await import('./ai.service.js');
    const chunks: string[] = [];
    const result = await streamGeminiResponseWithTools(
      [{ role: 'user', content: 'Implement a typed API client.' }],
      [],
      'MAX Code instructions',
      chunk => chunks.push(chunk),
      'code'
    );

    expect(result.model).toBe('code-secondary-model');
    expect(chunks.join('')).toBe('Recovered Code response.');
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock.mock.calls[1]?.[1]?.headers).toMatchObject({ 'x-goog-api-key': 'code-secondary-key' });
  });

  it('keeps MAX Code out of the Student fallback and continues through shared General credentials', async () => {
    vi.stubEnv('GEMINI_CODE_SECONDARY_API_KEY', '');
    vi.stubEnv('GEMINI_CODE_SECONDARY_MODEL', '');
    vi.stubEnv('GEMINI_CODE_TERTIARY_API_KEY', '');
    vi.stubEnv('GEMINI_CODE_TERTIARY_MODEL', '');
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(jsonResponse(503, { error: { message: 'Dedicated Code model unavailable' } }))
      .mockResolvedValueOnce(jsonResponse(429, { error: { message: 'RESOURCE_EXHAUSTED' } }))
      .mockResolvedValueOnce(jsonResponse(200, {
        id: 'code-general-secondary',
        output_text: 'Recovered MAX Code response.',
        steps: []
      }));
    vi.stubGlobal('fetch', fetchMock);

    const { generateGeminiResponseWithTools } = await import('./ai.service.js');
    const result = await generateGeminiResponseWithTools(
      [{ role: 'user', content: 'Inspect and improve the Taskflow application.' }],
      [],
      'MAX Code instructions',
      undefined,
      'code'
    );

    expect(result.model).toBe('general-secondary-model');
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(fetchMock.mock.calls[0]?.[1]?.headers).toMatchObject({ 'x-goog-api-key': 'code-only-key' });
    expect(fetchMock.mock.calls[1]?.[1]?.headers).toMatchObject({ 'x-goog-api-key': 'general-primary-key' });
    expect(fetchMock.mock.calls[2]?.[1]?.headers).toMatchObject({ 'x-goog-api-key': 'general-backup-key' });
    expect(fetchMock.mock.calls.some(call => call[1]?.headers?.['x-goog-api-key'] === 'student-only-key')).toBe(false);
  });
});
