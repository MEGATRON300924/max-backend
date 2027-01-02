import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  env: {
    ELEVENLABS_API_KEY: 'eleven-key',
    ELEVENLABS_VOICE_ID: 'eleven-voice',
    ELEVENLABS_VOICE_1_ID: '',
    ELEVENLABS_VOICE_2_ID: '',
    ELEVENLABS_TTS_MODEL: 'eleven_multilingual_v2',
    ELEVENLABS_STT_MODEL: 'scribe_v2',
    MAX_VOICE_ENGINE_URL: 'https://voice.internal',
    MAX_VOICE_ENGINE_TOKEN: 'kokoro-token',
    MAX_VOICE_ENGINE_VOICE: 'am_eric',
    MAX_VOICE_ENGINE_TIMEOUT_MS: 5000
  },
  elevenLabs: vi.fn()
}));

vi.mock('../config/env.js', () => ({ env: mocks.env }));
vi.mock('./voice.service.js', () => ({ synthesizeWithElevenLabs: mocks.elevenLabs }));

import { getVoiceProviderStatus, synthesizeVoiceResponse } from './voice-provider.service.js';

function mockKokoroResponse(bytes = Buffer.from('RIFF-audio')) {
  return new Response(bytes, { status: 200, headers: { 'content-type': 'audio/wav' } });
}

describe('MAX voice provider adapter', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.unstubAllGlobals();
    mocks.env.ELEVENLABS_API_KEY = 'eleven-key';
    mocks.env.ELEVENLABS_VOICE_ID = 'eleven-voice';
    mocks.env.MAX_VOICE_ENGINE_URL = 'https://voice.internal';
    mocks.env.MAX_VOICE_ENGINE_TOKEN = 'kokoro-token';
    mocks.env.MAX_VOICE_ENGINE_VOICE = 'am_adam';
    mocks.elevenLabs.mockResolvedValue({
      audio: Buffer.from('eleven-audio'),
      contentType: 'audio/mpeg',
      requestId: 'request-1',
      characterCost: '12'
    });
  });

  it('uses the self-hosted American male Kokoro voice as primary', async () => {
    const fetchMock = vi.fn().mockResolvedValue(mockKokoroResponse());
    vi.stubGlobal('fetch', fetchMock);
    const result = await synthesizeVoiceResponse('Hello MAX');
    expect(result.provider).toBe('kokoro');
    expect(result.model).toBe('kokoro-onnx-int8');
    expect(result.voiceId).toBe('am_eric');
    expect(mocks.elevenLabs).not.toHaveBeenCalled();
    expect(fetchMock).toHaveBeenCalledWith('https://voice.internal/v1/audio/speech', expect.objectContaining({
      method: 'POST',
      headers: expect.objectContaining({ 'X-MAX-Voice-Token': 'kokoro-token' }),
      signal: expect.any(AbortSignal)
    }));
    expect(JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body))).toMatchObject({
      input: 'Hello MAX',
      voice: 'am_eric',
      language: 'en-us'
    });
  });

  it('uses ElevenLabs only as a fallback when Kokoro is unavailable', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('private engine offline')));
    const result = await synthesizeVoiceResponse('Fallback speech');
    expect(result.provider).toBe('elevenlabs');
    expect(mocks.elevenLabs).toHaveBeenCalledWith('Fallback speech', 'eleven-voice');
  });

  it('preserves the legacy ElevenLabs path until Kokoro is configured', async () => {
    mocks.env.MAX_VOICE_ENGINE_URL = '';
    mocks.env.MAX_VOICE_ENGINE_TOKEN = '';
    const result = await synthesizeVoiceResponse('Legacy speech');
    expect(result.provider).toBe('elevenlabs');
    expect(mocks.elevenLabs).toHaveBeenCalledWith('Legacy speech', 'eleven-voice');
  });

  it('reports Kokoro as primary and never exposes provider credentials', () => {
    const status = getVoiceProviderStatus();
    expect(status).toMatchObject({
      speechToText: true,
      textToSpeech: true,
      primaryProvider: 'kokoro',
      fallbackProvider: 'elevenlabs',
      providers: {
        kokoro: { configured: true, role: 'primary', voice: 'am_eric' },
        elevenlabs: { configured: true, role: 'fallback' }
      }
    });
    expect(JSON.stringify(status)).not.toContain('eleven-key');
    expect(JSON.stringify(status)).not.toContain('kokoro-token');
  });


  it('converts explicit laughter text into a non-verbal event segment', async () => {
    const fetchMock = vi.fn().mockResolvedValue(mockKokoroResponse());
    vi.stubGlobal('fetch', fetchMock);
    await synthesizeVoiceResponse('Haha, that is funny!');
    const payload = JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body));
    expect(payload.input).toBe('Haha, that is funny!');
    expect(payload.segments).toEqual([
      { type: 'event', event: 'laugh' },
      { type: 'text', text: 'that is funny!' }
    ]);
  });

  it('leaves ordinary text unchanged without adding event segments', async () => {
    const fetchMock = vi.fn().mockResolvedValue(mockKokoroResponse());
    vi.stubGlobal('fetch', fetchMock);
    await synthesizeVoiceResponse('Hello MAX, I can help.');
    const payload = JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body));
    expect(payload.input).toBe('Hello MAX, I can help.');
    expect(payload.segments).toBeUndefined();
  });

  it('rejects synthesis when no provider is configured', async () => {
    mocks.env.ELEVENLABS_API_KEY = '';
    mocks.env.ELEVENLABS_VOICE_ID = '';
    mocks.env.MAX_VOICE_ENGINE_URL = '';
    mocks.env.MAX_VOICE_ENGINE_TOKEN = '';
    await expect(synthesizeVoiceResponse('Hello')).rejects.toMatchObject({ status: 503, code: 'VOICE_NOT_CONFIGURED' });
  });
});
