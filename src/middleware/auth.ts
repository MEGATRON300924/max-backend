import type { NextFunction, Response } from 'express';
import { corsOrigins, env } from '../config/env.js';
import { ApiError } from './errors.js';
import type { AuthenticatedRequest, AuthPrincipal } from '../types/auth.js';

interface IntrospectionResponse {
  active?: boolean;
  client_id?: string;
  user?: {
    id?: string;
    email?: string | null;
    username?: string | null;
    displayName?: string | null;
    avatarUrl?: string | null;
    status?: string;
    verificationStatus?: string;
  };
  scopes?: string[];
  business_id?: string;
  business_name?: string;
  business_role?: string;
  exp?: number;
}

function readCookie(header: string | undefined, name: string): string {
  if (!header) return '';
  for (const part of header.split(';')) {
    const separator = part.indexOf('=');
    if (separator < 0 || part.slice(0, separator).trim() !== name) continue;
    try { return decodeURIComponent(part.slice(separator + 1).trim()); } catch { return ''; }
  }
  return '';
}

function principalFromIntrospection(result: IntrospectionResponse): AuthPrincipal {
  const user = result.user;

  if (!user || typeof user.id !== 'string' || user.id.length === 0) {
    throw new ApiError(401, 'INVALID_AUTH_TOKEN', 'MAX Auth did not return a valid account for this token');
  }

  return {
    subject: user.id,
    email: typeof user.email === 'string' ? user.email : undefined,
    username: typeof user.username === 'string' ? user.username : undefined,
    name: typeof user.displayName === 'string' ? user.displayName : undefined,
    picture: typeof user.avatarUrl === 'string' ? user.avatarUrl : undefined,
    claims: result as Record<string, unknown>
  };
}

export function resolveRequestToken(req: Pick<AuthenticatedRequest, 'header'>) {
  const authorization = req.header('authorization');
  const bearerToken = authorization && /^Bearer\s+/i.test(authorization)
    ? authorization.replace(/^Bearer\s+/i, '').trim()
    : '';
  const origin = req.header('origin') || '';
  const cookieName = origin === 'https://chat.max-ai.name.ng'
    ? '__Secure-max_chat_access'
    : origin === 'https://schools.max-ai.name.ng' || origin === 'https://teachers.max-ai.name.ng'
      ? '__Secure-max_schools_access'
      : '';
  const cookieToken = cookieName ? readCookie(req.header('cookie'), cookieName) : '';
  // First-party MAX browser applications authenticate with the shared HttpOnly
  // domain cookie. Prefer it over any stale in-memory bearer token when present.
  return { token: cookieToken || bearerToken, usingCookieSession: Boolean(cookieToken) };
}

export async function requireAuth(req: AuthenticatedRequest, _res: Response, next: NextFunction) {
  try {
    const { token, usingCookieSession } = resolveRequestToken(req);
    if (!token) {
      throw new ApiError(401, 'AUTH_REQUIRED', 'A MAX Auth browser session or access token is required');
    }

    // SameSite cookies reduce cross-site delivery, but same-site sibling
    // origins can still initiate requests. Require an explicitly trusted
    // ecosystem Origin for every state-changing cookie-authenticated request.
    if (usingCookieSession && !['GET', 'HEAD', 'OPTIONS'].includes(req.method.toUpperCase())) {
      const origin = req.header('origin') || '';
      if (!origin || !corsOrigins.includes(origin)) {
        throw new ApiError(403, 'CSRF_ORIGIN_REJECTED', 'This browser request did not originate from an approved MAX application');
      }
    }

    if (!env.MAX_AUTH_SERVICE_TOKEN) {
      throw new ApiError(503, 'AUTH_NOT_CONFIGURED', 'MAX Auth service integration is not configured');
    }

    let response: globalThis.Response;
    try {
      response = await fetch(`${env.MAX_AUTH_API_URL.replace(/\/$/, '')}/oauth/introspect`, {
        method: 'POST',
        headers: {
          Accept: 'application/json',
          'Content-Type': 'application/json',
          'X-MAX-Service-Token': env.MAX_AUTH_SERVICE_TOKEN
        },
        body: JSON.stringify({ token }),
        signal: AbortSignal.timeout(8000)
      });
    } catch {
      throw new ApiError(503, 'AUTH_SERVICE_UNAVAILABLE', 'MAX Auth could not be reached');
    }

    if (!response.ok) {
      throw new ApiError(503, 'AUTH_SERVICE_ERROR', 'MAX Auth could not validate this session');
    }

    let result: IntrospectionResponse;
    try {
      result = await response.json() as IntrospectionResponse;
    } catch {
      throw new ApiError(503, 'AUTH_SERVICE_ERROR', 'MAX Auth returned an invalid response');
    }

    if (result.active !== true) {
      throw new ApiError(401, 'INVALID_AUTH_TOKEN', 'Authentication token is invalid, revoked, or expired');
    }
    if (usingCookieSession && !['max_client_OHnbfpb_bEfwe1z9', 'max_client_vA5p1zFbyNHuilFx'].includes(result.client_id || '')) {
      throw new ApiError(401, 'INVALID_BROWSER_SESSION', 'This OAuth application is not approved for MAX browser-session access');
    }

    req.auth = principalFromIntrospection(result);
    // Preserve the token that passed introspection for downstream user-scoped
    // MAX Auth calls. First-party sessions may authenticate via HttpOnly cookie.
    req.accessToken = token;
    next();
  } catch (error) {
    next(error);
  }
}
