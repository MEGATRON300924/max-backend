import crypto from 'node:crypto';
import { Router, type Request, type Response } from 'express';
import { z } from 'zod';
import { prisma } from '../lib/prisma.js';
import { env, corsOrigins } from '../config/env.js';
import { ApiError } from '../middleware/errors.js';
import { orchestrateWebGuest } from '../services/orchestrator.service.js';
import type { ChatTurn } from '../services/ai.service.js';
import { synthesizeVoiceResponse } from '../services/voice-provider.service.js';
import { reserveGuestVoiceCharacters, releaseGuestVoiceCharacters, MAX_GUEST_VOICE_TEXT_LENGTH } from '../services/guest-voice-quota.service.js';

export const guestChatRouter = Router();

const SESSION_TTL_MS = 24 * 60 * 60 * 1000;
const GUEST_SESSION_COOKIE = env.NODE_ENV === 'production' ? '__Secure-max_guest_session' : 'max_guest_session';
const MAX_MESSAGES_PER_SESSION = 60;
const MAX_SESSIONS_PER_IP_PER_HOUR = 20;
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

function readGuestCookie(req: Request) {
  const header = typeof req.headers.cookie === 'string' ? req.headers.cookie : '';
  const item = header.split(';').map(value => value.trim()).find(value => value.startsWith(GUEST_SESSION_COOKIE + '='));
  if (!item) return '';
  try { return decodeURIComponent(item.slice(GUEST_SESSION_COOKIE.length + 1)); } catch { return ''; }
}

function setGuestCookie(res: Response, token: string, expiresAt: Date) {
  res.cookie(GUEST_SESSION_COOKIE, token, {
    httpOnly: true,
    secure: env.NODE_ENV === 'production',
    sameSite: 'lax',
    ...(env.NODE_ENV === 'production' ? { domain: '.max-ai.name.ng' } : {}),
    path: `${env.API_PREFIX}/guest`,
    maxAge: Math.max(0, expiresAt.getTime() - Date.now())
  });
}

function assertGuestOrigin(origin: string | undefined) {
  if (!origin || !corsOrigins.includes(origin)) {
    throw new ApiError(403, 'GUEST_ORIGIN_REJECTED', 'Guest chat requests must come from an approved MAX application.');
  }
}

guestChatRouter.post('/voice/speak', async (req, res, next) => {
  let tokenHash = '';
  let reservedCharacters = 0;
  let reservationMade = false;
  try {
    assertGuestOrigin(req.header('origin'));
    const token = req.header('x-max-guest-session')?.trim() || readGuestCookie(req);
    if (!/^[A-Za-z0-9_-]{32,128}$/.test(token)) {
      throw new ApiError(401, 'GUEST_SESSION_REQUIRED', 'Start a new guest session to use MAX Voice.');
    }
    const input = z.object({
      text: z.string().trim().min(1).max(MAX_GUEST_VOICE_TEXT_LENGTH),
      voiceSlot: z.enum(['1', '2']).optional().default('2')
    }).parse(req.body);
    tokenHash = sha256(token);
    reservedCharacters = input.text.length;

    const reservation = await reserveGuestVoiceCharacters(tokenHash, reservedCharacters);
    if (reservation.status === 'expired') {
      throw new ApiError(401, 'GUEST_SESSION_EXPIRED', 'Your temporary guest session has expired. Start a new guest session to use voice.');
    }
    if (reservation.status === 'limit') {
      throw new ApiError(429, 'GUEST_VOICE_LIMIT_REACHED', 'Your guest voice allowance has been used. Create a MAX Account for continued voice access.');
    }
    if (reservation.status !== 'reserved') {
      throw new ApiError(400, 'GUEST_VOICE_REQUEST_INVALID', 'MAX could not reserve guest voice usage for this request.');
    }
    reservationMade = true;

    const speech = await synthesizeVoiceResponse(input.text, input.voiceSlot);
    res.setHeader('content-type', speech.contentType);
    res.setHeader('cache-control', 'no-store');
    res.setHeader('x-max-voice-provider', speech.provider);
    res.setHeader('x-max-voice-model', speech.model);
    return res.send(speech.audio);
  } catch (error) {
    if (reservationMade && tokenHash && reservedCharacters > 0) {
      await releaseGuestVoiceCharacters(tokenHash, reservedCharacters).catch(() => undefined);
    }
    next(error);
  }
});

guestChatRouter.post('/sessions', async (req, res, next) => {
  try {
    assertGuestOrigin(req.header('origin'));
    const now = new Date();
    const ipHash = sha256(String(req.ip || 'unknown'));
    await prisma.guestChatSession.deleteMany({ where: { expiresAt: { lte: now } } }).catch(() => undefined);

    // Reuse the browser's HttpOnly guest session after a reload, tab restore,
    // or a lost response. This avoids creating a new rate-limited session for
    // a visitor whose existing session is still valid.
    const existingToken = readGuestCookie(req);
    if (existingToken) {
      const existingHash = sha256(existingToken);
      const existing = await prisma.guestChatSession.findUnique({
        where: { tokenHash: existingHash },
        select: { expiresAt: true, messageCount: true }
      });
      if (existing && existing.expiresAt > now) {
        const expiresAt = new Date(now.getTime() + SESSION_TTL_MS);
        await prisma.guestChatSession.update({
          where: { tokenHash: existingHash },
          data: { expiresAt, lastSeenAt: now }
        });
        setGuestCookie(res, existingToken, expiresAt);
        return res.status(200).json({ data: { token: existingToken, expiresAt: expiresAt.toISOString(), mode: 'guest', reused: true } });
      }
    }

    const windowStart = new Date(now.getTime() - 60 * 60 * 1000);
    const recentSessions = await prisma.guestChatSession.count({
      where: { ipHash, createdAt: { gte: windowStart } }
    });
    if (recentSessions >= MAX_SESSIONS_PER_IP_PER_HOUR) {
      const oldest = await prisma.guestChatSession.findFirst({
        where: { ipHash, createdAt: { gte: windowStart } },
        orderBy: { createdAt: 'asc' },
        select: { createdAt: true }
      });
      const retryAfter = oldest ? Math.max(1, Math.ceil((oldest.createdAt.getTime() + 60 * 60 * 1000 - now.getTime()) / 1000)) : 3600;
      res.setHeader('Retry-After', String(retryAfter));
      throw new ApiError(429, 'GUEST_SESSION_RATE_LIMIT', 'Too many new guest sessions were started from this connection. Please wait before starting another session.');
    }

    const token = crypto.randomBytes(32).toString('base64url');
    const expiresAt = new Date(now.getTime() + SESSION_TTL_MS);
    await prisma.guestChatSession.create({ data: { tokenHash: sha256(token), ipHash, expiresAt } });
    setGuestCookie(res, token, expiresAt);
    res.status(201).json({ data: { token, expiresAt: expiresAt.toISOString(), mode: 'guest' } });
  } catch (error) { next(error); }
});

guestChatRouter.post('/messages', async (req, res, next) => {
  let tokenHash = '';
  let reserved = false;
  try {
    assertGuestOrigin(req.header('origin'));
    const token = req.header('x-max-guest-session')?.trim() || readGuestCookie(req);
    if (token.length < 32 || token.length > 128) {
      throw new ApiError(401, 'GUEST_SESSION_REQUIRED', 'Start a new guest session to continue chatting with MAX.');
    }
    tokenHash = sha256(token);
    const input = messageSchema.parse(req.body);
    const lastTurn = input.messages.at(-1);
    if (!lastTurn || lastTurn.role !== 'user' || lastTurn.content.trim() !== input.latestContent) {
      throw new ApiError(400, 'INVALID_GUEST_TURNS', 'The latest guest message must be the final user turn.');
    }

    const now = new Date();
    const reservation = await prisma.guestChatSession.updateMany({
      where: { tokenHash, expiresAt: { gt: now }, messageCount: { lt: MAX_MESSAGES_PER_SESSION } },
      data: { messageCount: { increment: 1 }, lastSeenAt: now, expiresAt: new Date(now.getTime() + SESSION_TTL_MS) }
    });
    if (reservation.count !== 1) {
      const session = await prisma.guestChatSession.findUnique({ where: { tokenHash }, select: { expiresAt: true, messageCount: true } });
      if (!session || session.expiresAt <= now) {
        throw new ApiError(401, 'GUEST_SESSION_EXPIRED', 'Your temporary guest session has expired. Start a new chat to continue.');
      }
      throw new ApiError(429, 'GUEST_MESSAGE_LIMIT_REACHED', 'This guest session has reached its temporary message allowance. Create a MAX Account to keep your conversations and continue across devices.');
    }
    reserved = true;
    const renewedExpiresAt = new Date(now.getTime() + SESSION_TTL_MS);
    setGuestCookie(res, token, renewedExpiresAt);

    const turns = input.messages.map(message => ({ role: message.role, content: message.content })) as ChatTurn[];
    const generated = await orchestrateWebGuest(turns, input.latestContent);
    const session = await prisma.guestChatSession.findUnique({ where: { tokenHash }, select: { messageCount: true } });
    res.json({ data: {
      message: { role: 'model', content: generated.text, provider: generated.provider, model: generated.model, ...(generated.blocks?.length ? { blocks: generated.blocks } : {}) },
      messageCount: session?.messageCount ?? 0,
      remainingMessages: Math.max(0, MAX_MESSAGES_PER_SESSION - (session?.messageCount ?? MAX_MESSAGES_PER_SESSION)),
      expiresAt: renewedExpiresAt.toISOString()
    } });
  } catch (error) {
    if (reserved && tokenHash) {
      await prisma.guestChatSession.updateMany({ where: { tokenHash, messageCount: { gt: 0 } }, data: { messageCount: { decrement: 1 } } }).catch(() => undefined);
    }
    next(error);
  }
});
