import { createHash } from 'node:crypto';
import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import { ApiError } from '../middleware/errors.js';
import { maxAuthService } from './max-auth.service.js';

type PartnerService = {
  applicationId: string;
  name: string;
  websiteUrl: string;
  description: string;
  connectorBaseUrl: string | null;
  approvedScopes: string[];
  business: { id: string; name: string };
};

function privateAddress(address: string, family: number) {
  if (family === 4) {
    const parts = address.split('.').map(Number);
    if (parts.length !== 4 || parts.some((part) => !Number.isInteger(part) || part < 0 || part > 255)) return true;
    const [a = 0, b = 0, c = 0] = parts;
    return a === 0 || a === 10 || a === 127 || a >= 224 || (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) || (a === 192 && (b === 0 || b === 168)) ||
      (a === 198 && (b === 18 || b === 19)) || (a === 100 && b >= 64 && b <= 127);
  }
  const value = address.toLowerCase();
  return value === '::' || value === '::1' || value.startsWith('::ffff:') || value.startsWith('fc') ||
    value.startsWith('fd') || value.startsWith('fe8') || value.startsWith('fe9') ||
    value.startsWith('fea') || value.startsWith('feb') || value.startsWith('ff') || value.startsWith('2001:db8:');
}

async function safeConnectorUrl(raw: string) {
  let url: URL;
  try { url = new URL(raw); } catch { throw new ApiError(502, 'MAX_CONNECT_URL_INVALID', 'The partner connector URL is invalid.'); }
  const host = url.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash ||
      !host || host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') ||
      host.endsWith('.internal') || isIP(host)) {
    throw new ApiError(403, 'MAX_CONNECT_URL_REJECTED', 'The partner connector must use a public HTTPS hostname.');
  }
  let addresses: Array<{ address: string; family: number }>;
  try { addresses = await lookup(host, { all: true, verbatim: true }); }
  catch { throw new ApiError(502, 'MAX_CONNECT_DNS_FAILED', 'MAX could not resolve the partner connector.'); }
  if (!addresses.length || addresses.some((item) => privateAddress(item.address, item.family))) {
    throw new ApiError(403, 'MAX_CONNECT_HOST_REJECTED', 'The partner connector resolves to a private or reserved network address.');
  }
  return url.toString().replace(/\/+$/, '');
}

export async function discoverMaxConnectServices(userId: string, query?: string) {
  const result = await maxAuthService.partnerServices<{ services: PartnerService[] }>(userId, query);
  return (result.services ?? []).map(({ connectorBaseUrl: _connectorBaseUrl, ...service }) => service);
}

export async function provisionMaxConnectAccount(input: {
  userId: string;
  applicationId: string;
  conversationId: string;
  displayName?: string;
  confirmed: boolean;
}) {
  if (!input.confirmed) throw new ApiError(409, 'MAX_CONNECT_CONFIRMATION_REQUIRED', 'The user must explicitly confirm account creation.');
  const services = await maxAuthService.partnerServices<{ services: PartnerService[] }>(input.userId);
  const service = services.services?.find((item) => item.applicationId === input.applicationId);
  if (!service || !service.connectorBaseUrl || !service.approvedScopes.includes('partner.accounts.provision')) {
    throw new ApiError(404, 'MAX_CONNECT_SERVICE_NOT_AVAILABLE', 'This service is not available for MAX Connect account provisioning.');
  }

  const auth = await maxAuthService.partnerProvisionToken<{
    connectorBaseUrl: string; token: string; expiresIn: number; audience: string;
  }>(input.userId, {
    applicationId: input.applicationId,
    conversationId: input.conversationId,
    confirmed: true,
    ...(input.displayName ? { displayName: input.displayName.slice(0, 120) } : {})
  });
  const baseUrl = await safeConnectorUrl(auth.connectorBaseUrl);
  const idempotencyKey = createHash('sha256')
    .update(input.userId + ':' + input.applicationId + ':' + input.conversationId)
    .digest('hex');
  let response: Response;
  try {
    response = await fetch(baseUrl + '/max-connect/accounts/provision', {
      method: 'POST',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/json',
        Authorization: 'Bearer ' + auth.token,
        'Idempotency-Key': idempotencyKey
      },
      body: JSON.stringify({
        version: 1,
        idempotencyKey,
        user: {
          maxUserId: input.userId,
          ...(input.displayName ? { displayName: input.displayName.slice(0, 120) } : {})
        }
      }),
      cache: 'no-store',
      redirect: 'error',
      signal: AbortSignal.timeout(12000)
    });
  } catch {
    throw new ApiError(502, 'MAX_CONNECT_PARTNER_UNREACHABLE', 'The partner service could not be reached. No successful account creation was confirmed.');
  }
  const payload = await response.json().catch(() => ({})) as Record<string, unknown>;
  if (!response.ok) {
    const code = typeof (payload.error as Record<string, unknown> | undefined)?.code === 'string'
      ? String((payload.error as Record<string, unknown>).code) : 'MAX_CONNECT_PROVISION_FAILED';
    throw new ApiError(response.status >= 500 ? 502 : response.status, code, 'The partner could not create the account. Please try again or contact the service.');
  }
  const data = (payload.data && typeof payload.data === 'object' ? payload.data : payload) as Record<string, unknown>;
  const partnerCustomerId = typeof data.partnerCustomerId === 'string' ? data.partnerCustomerId.trim() : '';
  const externalAccountId = typeof data.externalAccountId === 'string' ? data.externalAccountId.trim() : '';
  if (!partnerCustomerId || partnerCustomerId.length > 180 || externalAccountId.length > 180) {
    throw new ApiError(502, 'MAX_CONNECT_RESPONSE_INVALID', 'The partner returned an invalid account-provisioning response.');
  }

  const linked = await maxAuthService.createPartnerAccountLink<{
    link: { id: string; partnerCustomerId: string; externalAccountId?: string | null; linked: boolean };
  }>(input.userId, {
    applicationId: input.applicationId,
    partnerCustomerId,
    ...(externalAccountId ? { externalAccountId } : {}),
    confirmed: true
  });
  return {
    service: { applicationId: service.applicationId, name: service.name, websiteUrl: service.websiteUrl },
    account: { partnerCustomerId, ...(externalAccountId ? { externalAccountId } : {}) },
    link: linked.link,
    outcome: data.outcome === 'existing' ? 'existing_account_linked' : 'account_created_and_linked'
  };
}
