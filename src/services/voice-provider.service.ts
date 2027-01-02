import { env } from '../config/env.js';
import { ApiError } from '../middleware/errors.js';
import { synthesizeWithElevenLabs } from './voice.service.js';

const MAX_KOKORO_AUDIO_BYTES = 15 * 1024 * 1024;

export type VoiceSynthesisResult = {
  audio: Buffer;
  contentType: string;
  provider: 'elevenlabs' | 'kokoro';
  model: string;
  voiceId: string;
  requestId: string | null;
  characterCost: string | null;
};

function voiceIdForSlot(voiceSlot: '1' | '2') {
  const selected = voiceSlot === '1' ? env.ELEVENLABS_VOICE_1_ID : env.ELEVENLABS_VOICE_2_ID;
  return selected || env.ELEVENLABS_VOICE_ID;
}

function hasElevenLabs(voiceSlot: '1' | '2' = '2') {
  return Boolean(env.ELEVENLABS_API_KEY && voiceIdForSlot(voiceSlot));
}

function hasKokoro() {
  return Boolean(env.MAX_VOICE_ENGINE_URL && env.MAX_VOICE_ENGINE_TOKEN);
}

async function synthesizeWithKokoro(text: string): Promise<VoiceSynthesisResult> {
  if (!hasKokoro()) throw new ApiError(503, 'VOICE_NOT_CONFIGURED', 'The self-hosted MAX voice engine is not configured');
  let response: Response;
  try {
    response = await fetch(`${env.MAX_VOICE_ENGINE_URL.replace(/\/+$/, '')}/v1/audio/speech`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'audio/wav',
        'X-MAX-Voice-Token': env.MAX_VOICE_ENGINE_TOKEN!
      },
      body: JSON.stringify({
        input: text,
        voice: env.MAX_VOICE_ENGINE_VOICE,
        speed: 1,
        language: 'en-us'
      }),
      signal: AbortSignal.timeout(env.MAX_VOICE_ENGINE_TIMEOUT_MS)
    });
  } catch {
    throw new ApiError(502, 'MAX_VOICE_ENGINE_UNAVAILABLE', 'The self-hosted MAX voice engine could not be reached');
  }

  if (!response.ok) {
    throw new ApiError(response.status === 503 ? 503 : 502, 'MAX_VOICE_ENGINE_ERROR', 'The self-hosted MAX voice engine could not synthesize this response');
  }
  const contentType = response.headers.get('content-type') ?? '';
  if (!contentType.toLowerCase().startsWith('audio/wav')) {
    throw new ApiError(502, 'MAX_VOICE_ENGINE_INVALID_AUDIO', 'The self-hosted MAX voice engine returned an unsupported audio format');
  }
  const bytes = await response.arrayBuffer();
  if (!bytes.byteLength || bytes.byteLength > MAX_KOKORO_AUDIO_BYTES) {
    throw new ApiError(502, 'MAX_VOICE_ENGINE_INVALID_AUDIO', 'The self-hosted MAX voice engine returned invalid audio');
  }
  return {
    audio: Buffer.from(bytes),
    contentType: 'audio/wav',
    provider: 'kokoro',
    model: 'kokoro-onnx-int8',
    voiceId: env.MAX_VOICE_ENGINE_VOICE,
    requestId: null,
    characterCost: null
  };
}

export async function synthesizeVoiceResponse(text: string, voiceSlot: '1' | '2' = '2'): Promise<VoiceSynthesisResult> {
  const normalized = text.trim();
  if (!normalized) throw new ApiError(400, 'TEXT_REQUIRED', 'Text is required for speech synthesis');
  if (normalized.length > 10000) throw new ApiError(400, 'TEXT_TOO_LONG', 'Text is too long for one MAX voice response');

  const selectedVoiceId = voiceIdForSlot(voiceSlot);

  // Use the self-hosted American male voice first. ElevenLabs is retained only as
  // a compatibility fallback when the private engine is configured but unavailable.
  if (hasKokoro()) {
    try {
      return await synthesizeWithKokoro(normalized);
    } catch (kokoroError) {
      if (!hasElevenLabs(voiceSlot)) throw kokoroError;
      try {
        const result = await synthesizeWithElevenLabs(normalized, selectedVoiceId);
        return {
          ...result,
          provider: 'elevenlabs',
          model: env.ELEVENLABS_TTS_MODEL,
          voiceId: selectedVoiceId!
        };
      } catch {
        throw new ApiError(502, 'VOICE_PROVIDERS_UNAVAILABLE', 'MAX could not generate audio right now. The text response is still available.');
      }
    }
  }

  // Preserve the existing hosted voice path until the self-hosted service is
  // deployed and configured. This does not make ElevenLabs the preferred path.
  if (hasElevenLabs(voiceSlot) && selectedVoiceId) {
    const result = await synthesizeWithElevenLabs(normalized, selectedVoiceId);
    return {
      ...result,
      provider: 'elevenlabs',
      model: env.ELEVENLABS_TTS_MODEL,
      voiceId: selectedVoiceId
    };
  }

  throw new ApiError(503, 'VOICE_NOT_CONFIGURED', 'No MAX speech synthesis provider is configured');
}

export function getVoiceProviderStatus() {
  const elevenLabs = hasElevenLabs('1') || hasElevenLabs('2');
  const kokoro = hasKokoro();
  return {
    speechToText: Boolean(env.ELEVENLABS_API_KEY),
    textToSpeech: elevenLabs || kokoro,
    primaryProvider: kokoro ? 'kokoro' : elevenLabs ? 'elevenlabs' : null,
    fallbackProvider: kokoro && elevenLabs ? 'elevenlabs' : null,
    providers: {
      kokoro: { configured: kokoro, role: kokoro ? 'primary' : null, model: 'kokoro-onnx-int8', voice: env.MAX_VOICE_ENGINE_VOICE },
      elevenlabs: { configured: elevenLabs, role: kokoro && elevenLabs ? 'fallback' : !kokoro && elevenLabs ? 'primary' : null, model: env.ELEVENLABS_TTS_MODEL }
    },
    sttProvider: env.ELEVENLABS_API_KEY ? 'elevenlabs' : null,
    sttModel: env.ELEVENLABS_STT_MODEL
  };
}
