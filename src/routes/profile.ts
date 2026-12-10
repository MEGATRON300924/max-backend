import { Router } from 'express';
import { requireAuth } from '../middleware/auth.js';
import type { AuthenticatedRequest } from '../types/auth.js';
import { resolveEcosystemUser } from '../services/user.service.js';
import { maxAuthService } from '../services/max-auth.service.js';

export const profileRouter = Router();

profileRouter.get('/', requireAuth, async (req: AuthenticatedRequest, res, next) => {
  try {
    const user = await resolveEcosystemUser(req.auth!);
    const authProfile = await maxAuthService.profile<{
      profile?: { country?: string | null; pricingCountry?: string | null; regionalPricingEligibleAt?: string | null; countryChangeAllowedAt?: string | null };
      user?: { country?: string | null; pricingCountry?: string | null; regionalPricingEligibleAt?: string | null; countryChangeAllowedAt?: string | null };
    }>(user.authSubject);
    const authUser = authProfile.user ?? authProfile.profile ?? {};
    const eligibilityDate = authUser.regionalPricingEligibleAt ? new Date(authUser.regionalPricingEligibleAt) : null;
    const isNewRegionEligible = !eligibilityDate || Date.now() >= eligibilityDate.getTime();
    res.json({
      data: {
        id: user.id,
        country: authUser.country ?? null,
        pricingCountry: isNewRegionEligible ? (authUser.country ?? null) : (authUser.pricingCountry ?? authUser.country ?? null),
        regionalPricingEligibleAt: authUser.regionalPricingEligibleAt ?? null,
        countryChangeAllowedAt: authUser.countryChangeAllowedAt ?? null,
        authSubject: user.authSubject,
        email: user.email,
        displayName: user.displayName,
        avatarUrl: user.avatarUrl,
        locale: user.locale,
        timezone: user.timezone,
        createdAt: user.createdAt,
        updatedAt: user.updatedAt
      }
    });
  } catch (error) {
    next(error);
  }
});
