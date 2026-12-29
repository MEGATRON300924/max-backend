import { env } from '../config/env.js';
import { ApiError } from '../middleware/errors.js';

export type MaxAuthRequestOptions = {
  method?: string;
  query?: Record<string, string | number | boolean | undefined>;
  body?: unknown;
};

function buildQuery(query?: MaxAuthRequestOptions['query']) {
  if (!query) return '';
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (value !== undefined && value !== '') params.set(key, String(value));
  }
  const value = params.toString();
  return value ? '?' + value : '';
}

const retryableReadStatuses = new Set([408, 425, 429, 500, 502, 503, 504]);
const wait = (milliseconds: number) => new Promise((resolve) => setTimeout(resolve, milliseconds));

async function request<T>(
  userId: string,
  path: string,
  options: MaxAuthRequestOptions = {}
): Promise<T> {
  if (!env.MAX_AUTH_SERVICE_TOKEN) {
    throw new ApiError(503, 'MAX_AUTH_SERVICE_NOT_CONFIGURED', 'MAX Auth service integration is not configured');
  }

  const method = (options.method ?? 'GET').toUpperCase();
  const canRetry = method === 'GET';
  const url = env.MAX_AUTH_INTERNAL_URL.replace(/\/$/, '') +
    '/users/' + encodeURIComponent(userId) + path + buildQuery(options.query);

  for (let attempt = 0; attempt < (canRetry ? 2 : 1); attempt += 1) {
    let response: Response;
    try {
      response = await fetch(url, {
        method,
        headers: {
          Accept: 'application/json',
          'Content-Type': 'application/json',
          'X-MAX-Auth-Service-Token': env.MAX_AUTH_SERVICE_TOKEN,
          'X-MAX-User-Id': userId
        },
        body: options.body === undefined ? undefined : JSON.stringify(options.body),
        cache: 'no-store',
        signal: AbortSignal.timeout(12000)
      });
    } catch (error) {
      if (canRetry && attempt === 0) {
        await wait(250);
        continue;
      }
      const timedOut = error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError');
      throw new ApiError(
        503,
        timedOut ? 'MAX_AUTH_TIMEOUT' : 'MAX_AUTH_UNREACHABLE',
        timedOut ? 'MAX Auth did not respond before the request timed out.' : 'MAX Auth could not be reached. Check the service connection and try again.'
      );
    }

    const body = await response.json().catch(() => ({}));
    if (!response.ok && canRetry && attempt === 0 && retryableReadStatuses.has(response.status)) {
      await wait(250);
      continue;
    }
    if (!response.ok) {
      throw new ApiError(
        response.status,
        body?.error?.code || body?.code || 'MAX_AUTH_ERROR',
        body?.error?.message || body?.message || 'MAX Auth request failed'
      );
    }
    return (body?.data ?? body) as T;
  }

  throw new ApiError(503, 'MAX_AUTH_UNAVAILABLE', 'MAX Auth could not complete the request.');
}

export const maxAuthService = {
  request,

  partnerLinks<T = unknown>(userId: string) {
    return request<T>(userId, '/partner-links');
  },

  partnerConnectorToken<T = unknown>(userId: string, body: {
    applicationId: string;
    linkId: string;
    resourceId?: string;
    operation: string;
    conversationId: string;
    planId?: string;
    usageBudget?: number;
    confirmed: boolean;
  }) {
    return request<T>(userId, '/partner-connector-token', { method: 'POST', body });
  },
  partnerServices<T = unknown>(userId: string, query?: string) {
    return request<T>(userId, '/partner-services' + (query ? '?q=' + encodeURIComponent(query) : ''));
  },

  partnerProvisionToken<T = unknown>(userId: string, body: {
    applicationId: string;
    conversationId: string;
    confirmed: true;
    displayName?: string;
  }) {
    return request<T>(userId, '/partner-provision-token', { method: 'POST', body });
  },

  createPartnerAccountLink<T = unknown>(userId: string, body: {
    applicationId: string;
    partnerCustomerId: string;
    externalAccountId?: string;
    confirmed: true;
  }) {
    return request<T>(userId, '/partner-account-links', { method: 'POST', body });
  },

  personalization<T = unknown>(userId: string) {
    return request<T>(userId, '/personalization');
  },

  profile<T = unknown>(userId: string) {
    return request<T>(userId, '/profile');
  },

  connectedAccounts<T = unknown>(userId: string) {
    return request<T>(userId, '/connected-accounts');
  },

  subscriptionEntitlements<T = unknown>(userId: string) {
    return request<T>(userId, '/subscription-entitlements');
  },

  devices<T = unknown>(userId: string) {
    return request<T>(userId, '/devices');
  },

  sessions<T = unknown>(userId: string) {
    return request<T>(userId, '/devices/sessions/all');
  },

  securityAudit<T = unknown>(userId: string) {
    return request<T>(userId, '/security/audit-logs');
  },

  securityUsage<T = unknown>(userId: string) {
    return request<T>(userId, '/security/usage');
  },

  provider<T = unknown>(userId: string, provider: 'google' | 'spotify' | 'discord' | 'tiktok' | 'notion' | 'linear' | 'slack' | 'trello' | 'zoom', path: string, options?: MaxAuthRequestOptions) {
    return request<T>(userId, '/' + provider + path, options);
  },

  personalizationService<T = unknown>(userId: string, provider: string) {
    return request<T>(userId, '/personalization/services/' + encodeURIComponent(provider));
  }
};
