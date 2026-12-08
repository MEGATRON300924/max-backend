import crypto from 'node:crypto';
import { Router } from 'express';
import { z } from 'zod';
import { prisma } from '../lib/prisma.js';
import { ApiError } from '../middleware/errors.js';
import { orchestrateWebGuest } from '../services/orchestrator.service.js';
import type { ChatTurn } from '../services/ai.service.js';

export const guestChatRouter = Router();

const SESSION_TTL_MS = 24 * 60 * 60 * 1000;
const MAX_MESSAGES_PER_SESSION = 60;
const MAX_SESSIONS_PER_IP_PER_HOUR = 8;
const messageSchema = z.object({
  latestContent: z.string().trim().min(1).max(12000),
  messages: z.array(z.object({
    role: z.enum(['user', 'model']),
    content: z.string().min(1).max(12000)
  })).min(1).max(30)
});

function sha256(value: string) {
  return crypto.createHash('sha256').update(value).digest('hex');
}

guestChatRouter.post('/sessions', async (req, res, next) => {
  try {
    const now = new Date();
    const ipHash = sha256(String(req.ip || 'unknown'));
    await prisma.guestChatSession.deleteMany({ where: { expiresAt: { lte: now } } }).catch(() => undefined);
    const recentSessions = await prisma.guestChatSession.count({
      where: { ipHash, createdAt: { gte: new Date(now.getTime() - 60 * 60 * 1000) } }
    });
    if (recentSessions >= MAX_SESSIONS_PER_IP_PER_HOUR) {
      throw new ApiError(429, 'GUEST_SESSION_RATE_LIMIT', 'Too many guest sessions were started from this connection. Please try again later.');
    }

    const token = crypto.randomBytes(32).toString('base64url');
    const expiresAt = new Date(now.getTime() + SESSION_TTL_MS);
    await prisma.guestChatSession.create({ data: { tokenHash: sha256(token), ipHash, expiresAt } });
    res.status(201).json({ data: { token, expiresAt: expiresAt.toISOString(), mode: 'guest' } });
  } catch (error) { next(error); }
});

guestChatRouter.post('/messages', async (req, res, next) => {
  let tokenHash = '';
  let reserved = false;
  try {
    const token = req.header('x-max-guest-session')?.trim() || '';
    if (token.length < 32 || token.length > 128) {
      throw new ApiError(401, 'GUEST_SESSION_REQUIRED', 'Start a new guest session to continue chatting with MAX.');
    }
    tokenHash = sha256(token);
    const input = messageSchema.parse(req.body);
    const lastTurn = input.messages[input.messages.length - 1];
    if (lastTurn.role !== 'user' || lastTurn.content.trim() !== input.latestContent) {
      throw new ApiError(400, 'INVALID_GUEST_TURNS', 'The latest guest message must be the final user turn.');
    }

    const now = new Date();
    const reservation = await prisma.guestChatSession.updateMany({
      where: { tokenHash, expiresAt: { gt: now }, messageCount: { lt: MAX_MESSAGES_PER_SESSION } },
      data: { messageCount: { increment: 1 }, lastSeenAt: now }
    });
    if (reservation.count !== 1) {
      const session = await prisma.guestChatSession.findUnique({ where: { tokenHash }, select: { expiresAt: true, messageCount: true } });
      if (!session || session.expiresAt <= now) {
        throw new ApiError(401, 'GUEST_SESSION_EXPIRED', 'Your temporary guest session has expired. Start a new chat to continue.');
      }
      throw new ApiError(429, 'GUEST_MESSAGE_LIMIT_REACHED', 'This guest session has reached its temporary message allowance. Create a MAX Account to keep your conversations and continue across devices.');
    }
    reserved = true;

    const turns = input.messages.map(message => ({ role: message.role, content: message.content })) as ChatTurn[];
    const generated = await orchestrateWebGuest({
      id: crypto.randomUUID(), displayName: null, locale: null, timezone: null, tier: 'GUEST'
    }, turns, input.latestContent);
    const session = await prisma.guestChatSession.findUnique({ where: { tokenHash }, select: { messageCount: true } });
    res.json({ data: {
      message: { role: 'model', content: generated.text, provider: generated.provider, model: generated.model },
      messageCount: session?.messageCount ?? 0,
      remainingMessages: Math.max(0, MAX_MESSAGES_PER_SESSION - (session?.messageCount ?? MAX_MESSAGES_PER_SESSION))
    } });
  } catch (error) {
    if (reserved && tokenHash) {
      await prisma.guestChatSession.updateMany({ where: { tokenHash, messageCount: { gt: 0 } }, data: { messageCount: { decrement: 1 } } }).catch(() => undefined);
    }
    next(error);
  }
});
