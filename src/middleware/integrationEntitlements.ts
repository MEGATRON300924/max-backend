import type { NextFunction, Response } from 'express';
import type { AuthenticatedRequest } from '../types/auth.js';
import { resolveEcosystemUser } from '../services/user.service.js';
import { maxAuthService } from '../services/max-auth.service.js';
import { ApiError } from './errors.js';

type IntegrationEntitlement = {
  id: string;
  status: string;
  eligible: boolean;
  permissions: string[];
};

type SubscriptionEntitlementResponse = {
  integrationEntitlements?: IntegrationEntitlement[];
};

export function requireIntegrationEntitlement(integrationId: string, permission: 'READ' | 'WRITE' | 'EXECUTE') {
  return async (req: AuthenticatedRequest, _res: Response, next: NextFunction) => {
    try {
      const user = await resolveEcosystemUser(req.auth!);
      const subscription = await maxAuthService.subscriptionEntitlements<SubscriptionEntitlementResponse>(user.id);
      const integration = subscription.integrationEntitlements?.find((item) => item.id === integrationId);
      if (!integration || integration.status !== 'AVAILABLE' || !integration.eligible || !integration.permissions.includes(permission)) {
        throw new ApiError(403, 'INTEGRATION_PLAN_RESTRICTED', 'Your current MAX plan does not include this developer integration.');
      }
      next();
    } catch (error) {
      next(error);
    }
  };
}
