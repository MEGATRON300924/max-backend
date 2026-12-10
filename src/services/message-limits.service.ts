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

export async function getConversationMessageLimit(userId: string, _accessToken?: string, simulatedLimit?: number): Promise<number> {
  if (typeof simulatedLimit === 'number' && Number.isSafeInteger(simulatedLimit) && simulatedLimit > 0) return Math.min(simulatedLimit, 10000);
  const cached = planLimitCache.get(userId);
  if (cached && cached.expiresAt > Date.now()) return cached.limit;

  let stage = 'configuration';
  let statusCode: number | undefined;
  let safeErrorCode: string | undefined;
  let targetPath = '/users/:userId/subscription-entitlements';
  try {
    if (!env.MAX_AUTH_SERVICE_TOKEN) {
      throw new Error('MAX Auth service credential is not configured');
    }
    stage = 'identity_lookup';
    const ecosystemUser = await prisma.ecosystemUser.findUnique({
      where: { id: userId },
      select: { authSubject: true }
    });
    const authUserId = ecosystemUser?.authSubject;
    if (!authUserId) {
      throw new Error('MAX Backend account has no linked MAX Auth subject');
    }
    const base = env.MAX_AUTH_INTERNAL_URL.replace(/\/+$/, '');
    const target = new URL(base + '/users/' + encodeURIComponent(authUserId) + '/subscription-entitlements');
    targetPath = target.pathname.replace(/\/users\/[^/]+\//, '/users/:userId/');
    stage = 'http_request';
    const response = await fetch(target, {
      headers: {
        'x-max-auth-service-token': env.MAX_AUTH_SERVICE_TOKEN,
        'x-max-user-id': authUserId,
        Accept: 'application/json'
      },
      cache: 'no-store',
      signal: AbortSignal.timeout(3_000)
    });
    statusCode = response.status;
    if (!response.ok) {
      stage = 'http_response';
      const body = await response.json().catch(() => null) as { error?: { code?: string } } | null;
      safeErrorCode = body?.error?.code;
      throw new Error('MAX Auth internal entitlement lookup returned HTTP ' + response.status);
    }
    stage = 'response_parse';
    const payload = await response.json() as EntitlementsResponse;
    const limit = payload.data?.limits?.messagesPerConversation;
    if (typeof limit !== 'number' || !Number.isSafeInteger(limit) || limit < 1) {
      throw new Error('MAX Auth returned no valid conversation message allowance');
    }
    planLimitCache.set(userId, { expiresAt: Date.now() + PLAN_LIMIT_CACHE_TTL_MS, limit });
    if (planLimitCache.size > 5_000) {
      const now = Date.now();
      for (const [key, value] of planLimitCache) if (value.expiresAt <= now) planLimitCache.delete(key);
    }
    return limit;
  } catch (error) {
    console.error('[message-limits] MAX Auth entitlement lookup failed', {
      stage,
      statusCode,
      errorCode: safeErrorCode,
      targetPath,
      errorName: error instanceof Error ? error.name : 'UnknownError',
      errorMessage: error instanceof Error ? error.message : 'Unknown entitlement lookup failure'
    });
    throw new ApiError(503, 'MESSAGE_LIMIT_UNAVAILABLE', 'MAX could not verify your plan message limit. Please retry in a moment.');
  }
}

export async function assertConversationMessageAllowance(params: {
  userId: string;
  conversationId: string;
  accessToken?: string;
  simulatedLimit?: number;
}) {
  const limit = await getConversationMessageLimit(params.userId, params.accessToken, params.simulatedLimit);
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
  simulatedLimit?: number;
}) {
  const limit = await getConversationMessageLimit(params.userId, params.accessToken, params.simulatedLimit);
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
