import { prisma } from '../lib/prisma.js';
import { ApiError } from '../middleware/errors.js';
import { env } from '../config/env.js';

type PlanResponse = {
  data?: {
    plan?: {
      limits?: {
        messagesPerConversation?: number;
      };
    };
  };
};

const planLimitCache = new Map<string, { expiresAt: number; limit: number }>();
const PLAN_LIMIT_CACHE_TTL_MS = 30_000;

export async function getConversationMessageLimit(userId: string, accessToken?: string): Promise<number> {
  const cached = planLimitCache.get(userId);
  if (cached && cached.expiresAt > Date.now()) return cached.limit;
  if (!accessToken) {
    throw new ApiError(401, 'MAX_AUTH_TOKEN_REQUIRED', 'Sign in to MAX again to verify your message allowance.');
  }

  try {
    const base = env.MAX_AUTH_API_URL.replace(/\\/+$/, '');
    const response = await fetch(base + '/subscriptions/me', {
      headers: { Authorization: 'Bearer ' + accessToken, Accept: 'application/json' },
      cache: 'no-store',
      signal: AbortSignal.timeout(3_000)
    });
    if (!response.ok) throw new Error('MAX Auth plan lookup failed');
    const payload = await response.json() as PlanResponse;
    const limit = payload.data?.plan?.limits?.messagesPerConversation;
    if (typeof limit !== 'number' || !Number.isSafeInteger(limit) || limit < 1) {
      throw new Error('MAX Auth returned no valid conversation message allowance');
    }
    planLimitCache.set(userId, { expiresAt: Date.now() + PLAN_LIMIT_CACHE_TTL_MS, limit: Number(limit) });
    if (planLimitCache.size > 5_000) {
      const now = Date.now();
      for (const [key, value] of planLimitCache) if (value.expiresAt <= now) planLimitCache.delete(key);
    }
    return Number(limit);
  } catch {
    throw new ApiError(503, 'MESSAGE_LIMIT_UNAVAILABLE', 'MAX could not verify your plan message limit. Please retry in a moment.');
  }
}

export async function assertConversationMessageAllowance(params: {
  userId: string;
  conversationId: string;
  accessToken?: string;
}) {
  const limit = await getConversationMessageLimit(params.userId, params.accessToken);
  const used = await prisma.message.count({
    where: { conversationId: params.conversationId, role: 'USER' }
  });
  if (used >= limit) {
    throw new ApiError(429, 'CONVERSATION_MESSAGE_LIMIT_REACHED',
      'This conversation has reached its limit of ' + limit.toLocaleString() + ' user messages. Start a new chat to continue.');
  }
  return { used, limit };
}

export async function createUserMessageWithinAllowance(params: {
  userId: string;
  conversationId: string;
  accessToken?: string;
  content: string;
  metadata?: Record<string, unknown>;
  selectIdOnly?: boolean;
}) {
  const limit = await getConversationMessageLimit(params.userId, params.accessToken);
  return prisma.$transaction(async (tx) => {
    // Serialize message creation for this conversation so simultaneous requests
    // cannot both pass the final available message slot.
    const locked = await tx.$queryRaw<Array<{ id: string }>>`
      SELECT id
      FROM max_backend.conversations
      WHERE id = ${params.conversationId}::uuid AND user_id = ${params.userId}::uuid
      FOR UPDATE
    `;
    if (!locked.length) throw new ApiError(404, 'CONVERSATION_NOT_FOUND', 'Conversation not found');
    const used = await tx.message.count({
      where: { conversationId: params.conversationId, role: 'USER' }
    });
    if (used >= limit) {
      throw new ApiError(429, 'CONVERSATION_MESSAGE_LIMIT_REACHED',
        'This conversation has reached its limit of ' + limit.toLocaleString() + ' user messages. Start a new chat to continue.');
    }
    return tx.message.create({
      data: {
        conversationId: params.conversationId,
        role: 'USER',
        content: params.content,
        ...(params.metadata ? { metadata: JSON.parse(JSON.stringify(params.metadata)) } : {})
      },
      ...(params.selectIdOnly ? { select: { id: true } } : {})
    });
  });
}
