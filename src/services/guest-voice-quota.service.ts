import { prisma } from '../lib/prisma.js';

export const MAX_GUEST_VOICE_TEXT_LENGTH = 3000;
export const MAX_GUEST_VOICE_CHARACTERS_PER_SESSION = 6000;

export type GuestVoiceReservation =
  | { status: 'reserved' }
  | { status: 'expired' }
  | { status: 'limit'; remainingCharacters: number };

export async function reserveGuestVoiceCharacters(tokenHash: string, characters: number, now = new Date()): Promise<GuestVoiceReservation> {
  if (!tokenHash || !Number.isInteger(characters) || characters < 1 || characters > MAX_GUEST_VOICE_TEXT_LENGTH) {
    return { status: 'limit', remainingCharacters: 0 };
  }

  const reservation = await prisma.guestChatSession.updateMany({
    where: {
      tokenHash,
      expiresAt: { gt: now },
      voiceCharacterCount: { lte: MAX_GUEST_VOICE_CHARACTERS_PER_SESSION - characters }
    },
    data: {
      voiceCharacterCount: { increment: characters },
      lastSeenAt: now
    }
  });
  if (reservation.count === 1) return { status: 'reserved' };

  const session = await prisma.guestChatSession.findUnique({
    where: { tokenHash },
    select: { expiresAt: true, voiceCharacterCount: true }
  });
  if (!session || session.expiresAt <= now) return { status: 'expired' };
  return {
    status: 'limit',
    remainingCharacters: Math.max(0, MAX_GUEST_VOICE_CHARACTERS_PER_SESSION - session.voiceCharacterCount)
  };
}

export async function releaseGuestVoiceCharacters(tokenHash: string, characters: number) {
  if (!tokenHash || !Number.isInteger(characters) || characters < 1) return;
  await prisma.guestChatSession.updateMany({
    where: { tokenHash, voiceCharacterCount: { gte: characters } },
    data: { voiceCharacterCount: { decrement: characters } }
  });
}
