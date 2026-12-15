import { Router } from 'express';
import { z } from 'zod';
import { ApiError } from '../middleware/errors.js';
import { getFootballMatch } from '../services/football.service.js';

export const footballRouter = Router();
const requestWindows = new Map<string, { count: number; resetAt: number }>();
const matchInput = z.object({
  home: z.string().trim().min(1).max(80),
  away: z.string().trim().min(1).max(80),
  fixtureId: z.union([z.coerce.number().int().positive(), z.string().regex(/^m_[A-Za-z0-9]{6}$/)]).optional()
}).strict();

footballRouter.get('/match', async (req, res, next) => {
  try {
    const ip = String(req.ip || 'unknown');
    const now = Date.now();
    const window = requestWindows.get(ip);
    if (!window || window.resetAt <= now) requestWindows.set(ip, { count: 1, resetAt: now + 60_000 });
    else {
      if (window.count >= 20) throw new ApiError(429, 'FOOTBALL_RATE_LIMIT', 'Too many live match refreshes. Please wait a moment.');
      window.count += 1;
    }
    const input = matchInput.parse(req.query);
    const match = await getFootballMatch(input.home, input.away, input.fixtureId);
    res.setHeader('Cache-Control', match.status === 'live' ? 'public, max-age=30, stale-while-revalidate=30' : 'public, max-age=120');
    res.json({ data: match });
  } catch (error) { next(error); }
});
