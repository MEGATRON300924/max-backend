import { describe, expect, it, vi } from 'vitest';

vi.mock('../config/env.js', () => ({
  env: {
    ELEVENLABS_API_KEY: 'test-key',
    ELEVENLABS_STT_MODEL: 'scribe_v2',
    ELEVENLABS_STT_LANGUAGE: undefined,
    ELEVENLABS_MAX_AUDIO_BYTES: 1024 * 1024
  }
}));

import { focusTranscriptOnPrimarySpeaker } from './voice.service.js';

describe('Live Mode primary speaker focus', () => {
  it('keeps the speaker with the most spoken words and excludes background speech', () => {
    const result = focusTranscriptOnPrimarySpeaker({
      text: 'Background hello MAX can you help me',
      words: [
        { text: 'Background', type: 'word', speaker_id: 'speaker_0' },
        { text: 'hello', type: 'word', speaker_id: 'speaker_1' },
        { text: ' ', type: 'spacing', speaker_id: 'speaker_1' },
        { text: 'MAX', type: 'word', speaker_id: 'speaker_1' },
        { text: ' ', type: 'spacing', speaker_id: 'speaker_1' },
        { text: 'can', type: 'word', speaker_id: 'speaker_1' },
        { text: ' ', type: 'spacing', speaker_id: 'speaker_1' },
        { text: 'you', type: 'word', speaker_id: 'speaker_1' },
        { text: ' ', type: 'spacing', speaker_id: 'speaker_1' },
        { text: 'help', type: 'word', speaker_id: 'speaker_1' },
        { text: ' ', type: 'spacing', speaker_id: 'speaker_1' },
        { text: 'me', type: 'word', speaker_id: 'speaker_1' }
      ]
    });

    expect(result.text).toBe('hello MAX can you help me');
    expect(result.speakerFocus).toMatchObject({
      applied: true,
      speakerCount: 2,
      selectedSpeakerId: 'speaker_1',
      excludedSpeakerCount: 1
    });
  });

  it('falls back to the full provider transcript when speaker labels are missing', () => {
    const result = focusTranscriptOnPrimarySpeaker({
      text: 'Hello MAX',
      words: [{ text: 'Hello', type: 'word', speaker_id: null }]
    });

    expect(result.text).toBe('Hello MAX');
    expect(result.speakerFocus.applied).toBe(false);
  });

  it('uses the earliest speaker to break equal word-count ties', () => {
    const result = focusTranscriptOnPrimarySpeaker({
      text: 'First speaker second speaker',
      words: [
        { text: 'First', type: 'word', speaker_id: 'speaker_0' },
        { text: 'second', type: 'word', speaker_id: 'speaker_1' }
      ]
    });

    expect(result.speakerFocus.selectedSpeakerId).toBe('speaker_0');
  });
});
