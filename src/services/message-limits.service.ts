import { prisma } from '../lib/prisma.js';
import { ApiError } from '../middleware/errors.js';
import { env } from '../config/env.js';

type EntitlementsResponse = {
  data?: {
    limits?: {
      messagesPerConversation?: number;
    };
  };
};

const planLimitCache = new Map<string, { expiresAt: number; limit: number }>();
const PLAN_LIMIT_CACHE_TTL_MS = 30_000;

export async function getConversationMessageLimit(userId: string, _accessToken?: string): Promise<number> {
  const cached = planLimitCache.get(userId);
  if (cached && cached.expiresAt > Date.now()) return cached.limit;

  try {
    if (!env.MAX_AUTH_SERVICE_TOKEN) {
      throw new Error('service_token_missing');
    }
    const base = env.MAX_AUTH_INTERNAL_URL.replace(/\/+$/, '');
    const response = await fetch(
      base + '/users/' + encodeURIComponent(userId) + '/subscription-entitlements',
      {
        headers: {
          'x-max-auth-service-token': env.MAX_AUTH_SERVICE_TOKEN,
          'x-max-user-id': userId,
          Accept: 'application/json'
        },
        cache: 'no-store',
        signal: AbortSignal.timeout(3_000)
      }
    );
    if (!response.ok) {
      // Log only the HTTP status; never log credentials, headers, or response bodies.
      throw new Error('auth_http_' + response.status);
    }
    let payload: EntitlementsResponse;
    try {
      payload = await response.json() as EntitlementsResponse;
    } catch {
      throw new Error('auth_invalid_json');
    }
    const limit = payload.data?.limits?.messagesPerConversation;
    if (typeof limit !== 'number' || !Number.isSafeInteger(limit) || limit < 1) {
      throw new Error('auth_invalid_entitlement_payload');
    }
    planLimitCache.set(userId, { expiresAt: Date.now() + PLAN_LIMIT_CACHE_TTL_MS, limit });
    if (planLimitCache.size > 5_000) {
      const now = Date.now();
      for (const [key, value] of planLimitCache) if (value.expiresAt <= now) planLimitCache.delete(key);
    }
    return limit;
  } catch (error) {
    const reason = error instanceof Error
      ? error.message.startsWith('auth_http_') || [
          'service_token_missing',
          'auth_invalid_json',
          'auth_invalid_entitlement_payload',
          'AbortError',
          'TimeoutError',
          'fetch failed'
        ].includes(error.message)
        ? error.message
        : 'auth_network_or_unexpected_error'
      : 'auth_unknown_error';
    console.error('[message-limits] MAX Auth entitlement lookup failed', { reason });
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
