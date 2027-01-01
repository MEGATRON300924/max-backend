import { env } from '../config/env.js';
import { ApiError } from '../middleware/errors.js';
import { synthesizeWithElevenLabs } from './voice.service.js';

export type VoiceSynthesisResult = {
  audio: Buffer;
  contentType: string;
  provider: 'elevenlabs';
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

export async function synthesizeVoiceResponse(text: string, voiceSlot: '1' | '2' = '2'): Promise<VoiceSynthesisResult> {
  const normalized = text.trim();
  if (!normalized) throw new ApiError(400, 'TEXT_REQUIRED', 'Text is required for speech synthesis');
  if (normalized.length > 10000) throw new ApiError(400, 'TEXT_TOO_LONG', 'Text is too long for one MAX voice response');

  const selectedVoiceId = voiceIdForSlot(voiceSlot);
  if (!hasElevenLabs(voiceSlot) || !selectedVoiceId) {
    throw new ApiError(503, 'VOICE_NOT_CONFIGURED', 'ElevenLabs speech synthesis is not configured');
  }

  const result = await synthesizeWithElevenLabs(normalized, selectedVoiceId);
  return {
    ...result,
    provider: 'elevenlabs',
    model: env.ELEVENLABS_TTS_MODEL,
    voiceId: selectedVoiceId
  };
}

export function getVoiceProviderStatus() {
  const elevenLabs = hasElevenLabs('1') || hasElevenLabs('2');
  return {
    speechToText: Boolean(env.ELEVENLABS_API_KEY),
    textToSpeech: elevenLabs,
    primaryProvider: elevenLabs ? 'elevenlabs' : null,
    fallbackProvider: null,
    providers: {
      elevenlabs: { configured: elevenLabs, role: elevenLabs ? 'primary' : null, model: env.ELEVENLABS_TTS_MODEL }
    },
    sttProvider: env.ELEVENLABS_API_KEY ? 'elevenlabs' : null,
    sttModel: env.ELEVENLABS_STT_MODEL
  };
}
