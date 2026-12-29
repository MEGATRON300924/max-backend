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

const BROWSER_SESSION_COOKIES: ReadonlyArray<{ clientId: string; cookieName: string; origins: readonly string[] }> = [
  { clientId: 'max_client_OHnbfpb_bEfwe1z9', cookieName: '__Secure-max_chat_access', origins: ['https://chat.max-ai.name.ng'] },
  { clientId: 'max_client_vA5p1zFbyNHuilFx', cookieName: '__Secure-max_schools_access', origins: ['https://schools.max-ai.name.ng', 'https://teachers.max-ai.name.ng'] }
];

export function resolveRequestToken(req: Pick<AuthenticatedRequest, 'header'>) {
  const authorization = req.header('authorization');
  const bearerToken = authorization && /^Bearer\s+/i.test(authorization)
    ? authorization.replace(/^Bearer\s+/i, '').trim()
    : '';
  const origin = req.header('origin') || '';
  const referer = req.header('referer') || '';
  let sourceOrigin = origin;

  // Some safe browser requests omit Origin. Use a trusted Referer to identify
  // the first-party app without weakening the Origin checks for mutations.
  if (!sourceOrigin && referer) {
    try { sourceOrigin = new URL(referer).origin; } catch { sourceOrigin = ''; }
  }

  let cookieClient = BROWSER_SESSION_COOKIES.find((entry) => entry.origins.includes(sourceOrigin));
  const cookieHeader = req.header('cookie');

  // If both source headers are absent, accept a cookie only when exactly one
  // first-party MAX browser session is present. Never guess between app sessions.
  if (!sourceOrigin && !origin && !referer) {
    const present = BROWSER_SESSION_COOKIES.filter((entry) => readCookie(cookieHeader, entry.cookieName));
    if (present.length === 1) cookieClient = present[0];
  }

  const cookieToken = cookieClient ? readCookie(cookieHeader, cookieClient.cookieName) : '';
  // Prefer the HttpOnly cookie over a stale bearer token. The caller verifies
  // that the introspected OAuth client matches the cookie's owning app.
  return {
    token: cookieToken || bearerToken,
    usingCookieSession: Boolean(cookieToken),
    cookieClientId: cookieToken ? cookieClient?.clientId : undefined
  };
}

export async function requireAuth(req: AuthenticatedRequest, _res: Response, next: NextFunction) {
  try {
    const { token, usingCookieSession, cookieClientId } = resolveRequestToken(req);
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
    if (usingCookieSession && result.client_id !== cookieClientId) {
      throw new ApiError(401, 'INVALID_BROWSER_SESSION', 'This browser cookie does not belong to the OAuth application for this request');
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
