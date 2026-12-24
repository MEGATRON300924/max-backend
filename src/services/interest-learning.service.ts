import { prisma } from '../lib/prisma.js';

// Deliberately limited to unambiguous club names and common aliases. These are
// topic signals, not proof that the user supports or endorses a club.
const CLUB_ALIASES: Record<string, string[]> = {
  arsenal: ['arsenal'],
  'manchester-city': ['manchester city', 'man city'],
  'manchester-united': ['manchester united', 'man united', 'man utd'],
  liverpool: ['liverpool', 'liverpool fc'],
  chelsea: ['chelsea'],
  tottenham: ['tottenham', 'spurs'],
  'newcastle-united': ['newcastle united'],
  'aston-villa': ['aston villa'],
  'real-madrid': ['real madrid'],
  barcelona: ['barcelona', 'barca'],
  'bayern-munich': ['bayern munich', 'bayern'],
  psg: ['paris saint-germain', 'psg'],
  juventus: ['juventus'],
  'inter-milan': ['inter milan'],
  'ac-milan': ['ac milan'],
  dortmund: ['borussia dortmund', 'bvb']
};

const NEGATIVE_SIGNAL = /\b(?:don't like|do not like|hate|dislike|can't stand|not a fan of|not interested in)\b/i;

function escapeRegExp(value: string) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function hasPositiveTopicSignal(content: string, aliases: string[]) {
  const lower = content.toLowerCase();
  return aliases.some((alias) => {
    const expression = new RegExp('\\b' + escapeRegExp(alias.toLowerCase()) + '\\b', 'i');
    const match = expression.exec(lower);
    if (!match) return false;
    const before = lower.slice(Math.max(0, match.index - 55), match.index);
    const after = lower.slice(match.index + match[0].length, match.index + match[0].length + 35);
    return !NEGATIVE_SIGNAL.test(before) && !/\b(?:hate|dislike|can't stand|don't like)\b/i.test(after);
  });
}

/**
 * Learns a short-lived possible interest only after a repeated pattern:
 * at least four user messages across at least three conversations in 30 days.
 * It never infers club support, and failures never block chat responses.
 */
export async function observeConversationInterest(userId: string, content: string) {
  const text = String(content || '').trim();
  if (!text || text.length > 20000) return;

  const now = new Date();
  const since = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000);

  for (const [clubKey, aliases] of Object.entries(CLUB_ALIASES)) {
    if (!hasPositiveTopicSignal(text, aliases)) continue;

    const mentions = await prisma.message.findMany({
      where: {
        role: 'USER',
        createdAt: { gte: since },
        conversation: { is: { userId } },
        OR: aliases.map((alias) => ({ content: { contains: alias, mode: 'insensitive' as const } }))
      },
      select: { conversationId: true },
      take: 100
    });

    const conversationCount = new Set(mentions.map((item) => item.conversationId)).size;
    if (mentions.length < 4 || conversationCount < 3) continue;

    const clubName = clubKey.split('-').map((part) => part.charAt(0).toUpperCase() + part.slice(1)).join(' ');
    const confidence = Math.min(0.9, 0.6 + (mentions.length - 4) * 0.04);
    const expiresAt = new Date(now.getTime() + 30 * 24 * 60 * 60 * 1000);

    await prisma.memory.upsert({
      where: { userId_type_key: { userId, type: 'INTEREST', key: 'inferred:club:' + clubKey } },
      create: {
        userId,
        type: 'INTEREST',
        key: 'inferred:club:' + clubKey,
        value: 'Frequently discusses ' + clubName + '. This is a possible topic interest, not confirmation that the user supports the club.',
        source: 'conversation_pattern',
        productSource: 'max-backend-interest-learning',
        confidence,
        importance: 0.35,
        isExplicit: false,
        expiresAt
      },
      update: {
        value: 'Frequently discusses ' + clubName + '. This is a possible topic interest, not confirmation that the user supports the club.',
        source: 'conversation_pattern',
        productSource: 'max-backend-interest-learning',
        confidence,
        importance: 0.35,
        isExplicit: false,
        expiresAt
      }
    });
  }
}
