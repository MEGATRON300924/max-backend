import { Router } from 'express';
import { z } from 'zod';
import { ApiError } from '../middleware/errors.js';
import { getFootballMatch, getFootballPassNetwork } from '../services/football.service.js';

export const footballRouter = Router();
const requestWindows = new Map<string, { count: number; resetAt: number }>();
const matchInput = z.object({
  home: z.string().trim().min(1).max(80),
  away: z.string().trim().min(1).max(80),
  fixtureId: z.union([z.coerce.number().int().positive(), z.string().regex(/^m_[A-Za-z0-9]{6}$/)]).optional()
}).strict();

function enforceFootballRateLimit(ipAddress: string) {
  const ip = ipAddress || 'unknown';
  const now = Date.now();
  const window = requestWindows.get(ip);
  if (!window || window.resetAt <= now) requestWindows.set(ip, { count: 1, resetAt: now + 60_000 });
  else {
    if (window.count >= 20) throw new ApiError(429, 'FOOTBALL_RATE_LIMIT', 'Too many football data requests. Please wait a moment.');
    window.count += 1;
  }
}

const networkInput = z.object({
  fixtureId: z.string().regex(/^m_[A-Za-z0-9]{6}$/)
}).strict();

footballRouter.get('/match/network', async (req, res, next) => {
  try {
    enforceFootballRateLimit(String(req.ip || 'unknown'));
    const input = networkInput.parse(req.query);
    const network = await getFootballPassNetwork(input.fixtureId);
    res.setHeader('Cache-Control', 'public, max-age=300, stale-while-revalidate=600');
    res.json({ data: network });
  } catch (error) { next(error); }
});

footballRouter.get('/match', async (req, res, next) => {
  try {
    enforceFootballRateLimit(String(req.ip || 'unknown'));
    const input = matchInput.parse(req.query);
    const match = await getFootballMatch(input.home, input.away, input.fixtureId);
    res.setHeader('Cache-Control', match.status === 'live' ? 'public, max-age=30, stale-while-revalidate=30' : 'public, max-age=120');
    res.json({ data: match });
  } catch (error) { next(error); }
});
