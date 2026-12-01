import { Router } from 'express';
import { requireAuth } from '../middleware/auth.js';
import type { AuthenticatedRequest } from '../types/auth.js';
import {
  getPaystackSubscription,
  handlePaystackWebhook,
  initializePaystackCheckout,
  verifyPaystackCheckout
} from '../services/paystack.service.js';
import { entitlements } from '../services/pay.service.js';

const router = Router();

// Paystack calls this endpoint directly. It must remain outside requireAuth.
router.post('/webhook', async (req, res, next) => {
  try {
    await handlePaystackWebhook(req);
    res.status(200).json({ received: true });
  } catch (error) {
    next(error);
  }
});

router.use(requireAuth);

router.get('/entitlements', (req: AuthenticatedRequest, res) => {
  res.json({ data: entitlements(req.auth!.tier) });
});

router.post('/checkout/initialize', async (req: AuthenticatedRequest, res, next) => {
  try {
    const data = await initializePaystackCheckout(req.auth!.subject, req.auth!.email, req.body);
    res.status(201).json({ data });
  } catch (error) {
    next(error);
  }
});

router.get('/checkout/verify/:reference', async (req: AuthenticatedRequest, res, next) => {
  try {
    const data = await verifyPaystackCheckout(req.auth!.subject, req.params.reference);
    res.json({ data });
  } catch (error) {
    next(error);
  }
});

router.get('/subscription', async (req: AuthenticatedRequest, res, next) => {
  try {
    const data = await getPaystackSubscription(req.auth!.subject);
    res.json({ data });
  } catch (error) {
    next(error);
  }
});

export const payRouter = router;
