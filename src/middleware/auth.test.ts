import { describe, expect, it } from 'vitest';
import type { AuthenticatedRequest } from '../types/auth.js';
import { resolveRequestToken } from './auth.js';

function request(headers: Record<string, string>) {
  return {
    header(name: string) {
      return headers[name.toLowerCase()];
    }
  } as unknown as Pick<AuthenticatedRequest, 'header'>;
}

describe('resolveRequestToken', () => {
  it('prefers the MAX Chat HttpOnly session cookie over a stale bearer token', () => {
    expect(resolveRequestToken(request({
      origin: 'https://chat.max-ai.name.ng',
      cookie: '__Secure-max_chat_access=cookie-session-token',
      authorization: 'Bearer stale-token'
    }))).toEqual({ token: 'cookie-session-token', usingCookieSession: true, cookieClientId: 'max_client_OHnbfpb_bEfwe1z9' });
  });

  it('uses the bearer token when no first-party session cookie is present', () => {
    expect(resolveRequestToken(request({
      origin: 'https://chat.max-ai.name.ng',
      authorization: 'Bearer access-token'
    }))).toEqual({ token: 'access-token', usingCookieSession: false });
  });

  it('does not read the MAX Chat cookie from an untrusted origin', () => {
    expect(resolveRequestToken(request({
      origin: 'https://example.com',
      cookie: '__Secure-max_chat_access=cookie-session-token',
      authorization: 'Bearer access-token'
    }))).toEqual({ token: 'access-token', usingCookieSession: false });
  });
});
