import { Router } from 'express';
import { z } from 'zod';
import { requireAuth } from '../middleware/auth.js';
import type { AuthenticatedRequest } from '../types/auth.js';
import { connectProvider, disconnectProvider, listConnections } from '../services/connect.service.js';
import { discoverMaxConnectServices, provisionMaxConnectAccount } from '../services/max-connect.service.js';

const router = Router();
router.use(requireAuth);

function token(req: AuthenticatedRequest) {
  const value = req.header('authorization');
  if (!value) throw new Error('Missing authorization header');
  return value;
}


router.get('/services', async (req: AuthenticatedRequest, res, next) => {
  try {
    const query = z.string().trim().max(100).optional().parse(req.query.q);
    res.setHeader('Cache-Control', 'no-store');
    res.json({ data: { services: await discoverMaxConnectServices(req.auth.subject, query) } });
  } catch (error) { next(error); }
});

router.post('/services/:applicationId/provision', async (req: AuthenticatedRequest, res, next) => {
  try {
    const input = z.object({
      conversationId: z.string().trim().min(1).max(180),
      displayName: z.string().trim().min(1).max(120).optional(),
      confirmed: z.literal(true)
    }).strict().parse(req.body);
    const applicationId = z.string().uuid().parse(req.params.applicationId);
    const result = await provisionMaxConnectAccount({
      userId: req.auth.subject,
      applicationId,
      conversationId: input.conversationId,
      ...(input.displayName ? { displayName: input.displayName } : {}),
      confirmed: input.confirmed
    });
    res.setHeader('Cache-Control', 'no-store');
    res.status(201).json({ data: result });
  } catch (error) { next(error); }
});

router.get('/accounts', async (req: AuthenticatedRequest, res, next) => {
  try { res.json({ data: await listConnections(token(req)) }); } catch (error) { next(error); }
});

router.get('/:provider/connect', async (req: AuthenticatedRequest, res, next) => {
  try { res.json({ data: await connectProvider(token(req), z.string().min(1).max(50).parse(req.params.provider)) }); } catch (error) { next(error); }
});

router.delete('/accounts/:accountId', async (req: AuthenticatedRequest, res, next) => {
  try { res.json({ data: await disconnectProvider(token(req), z.string().uuid().parse(req.params.accountId)) }); } catch (error) { next(error); }
});

export const connectRouter = router;
