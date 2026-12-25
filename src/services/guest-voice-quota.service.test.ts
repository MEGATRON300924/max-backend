import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../lib/prisma.js', () => ({
  prisma: {
    guestChatSession: {
      updateMany: vi.fn(),
      findUnique: vi.fn()
    }
  }
}));

import { prisma } from '../lib/prisma.js';
import {
  MAX_GUEST_VOICE_CHARACTERS_PER_SESSION,
  MAX_GUEST_VOICE_REQUESTS_PER_SESSION,
  reserveGuestVoiceCharacters,
  releaseGuestVoiceCharacters
} from './guest-voice-quota.service.js';

const db = prisma.guestChatSession as unknown as {
  updateMany: ReturnType<typeof vi.fn>;
  findUnique: ReturnType<typeof vi.fn>;
};

describe('guest voice quota', () => {
  beforeEach(() => vi.clearAllMocks());

  it('atomically reserves characters for a valid guest session', async () => {
    db.updateMany.mockResolvedValue({ count: 1 });
    const result = await reserveGuestVoiceCharacters('hashed-session-token', 1200, new Date('2026-12-24T12:00:00Z'));
    expect(result).toEqual({ status: 'reserved' });
    expect(db.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({
        tokenHash: 'hashed-session-token',
        voiceCharacterCount: { lte: MAX_GUEST_VOICE_CHARACTERS_PER_SESSION - 1200 },
        voiceRequestCount: { lt: MAX_GUEST_VOICE_REQUESTS_PER_SESSION }
      }),
      data: expect.objectContaining({ voiceCharacterCount: { increment: 1200 }, voiceRequestCount: { increment: 1 } })
    }));
    expect(db.findUnique).not.toHaveBeenCalled();
  });

  it('rejects an expired or missing guest session', async () => {
    db.updateMany.mockResolvedValue({ count: 0 });
    db.findUnique.mockResolvedValue(null);
    const result = await reserveGuestVoiceCharacters('missing-session', 100);
    expect(result).toEqual({ status: 'expired' });
  });

  it('reports the remaining allowance when a guest exceeds the quota', async () => {
    db.updateMany.mockResolvedValue({ count: 0 });
    db.findUnique.mockResolvedValue({
      expiresAt: new Date(Date.now() + 60_000),
      voiceCharacterCount: MAX_GUEST_VOICE_CHARACTERS_PER_SESSION - 50,
      voiceRequestCount: MAX_GUEST_VOICE_REQUESTS_PER_SESSION
    });
    const result = await reserveGuestVoiceCharacters('valid-session', 100);
    expect(result).toEqual({ status: 'limit', remainingCharacters: 50 });
  });

  it('releases reserved characters when speech generation fails', async () => {
    db.updateMany.mockResolvedValue({ count: 1 });
    await releaseGuestVoiceCharacters('valid-session', 500);
    expect(db.updateMany).toHaveBeenCalledWith({
      where: { tokenHash: 'valid-session', voiceCharacterCount: { gte: 500 } },
      data: { voiceCharacterCount: { decrement: 500 }, voiceRequestCount: { decrement: 1 } }
    });
  });
});
