import { describe, expect, it } from 'vitest';
import { resolveRequestToken } from '../src/middleware/auth.js';

function request(headers: Record<string, string> = {}) {
  return {
    header(name: string) {
      return headers[name.toLowerCase()];
    }
  } as any;
}

describe('MAX first-party browser session cookie resolution', () => {
  const chatCookie = '__Secure-max_chat_access=chat-access-token';
  const schoolsCookie = '__Secure-max_schools_access=schools-access-token';

  it('selects the chat session from its trusted Origin', () => {
    expect(resolveRequestToken(request({
      origin: 'https://chat.max-ai.name.ng',
      cookie: `${chatCookie}; ${schoolsCookie}`
    }))).toEqual({
      token: 'chat-access-token',
      usingCookieSession: true,
      cookieClientId: 'max_client_OHnbfpb_bEfwe1z9'
    });
  });

  it('uses a trusted Referer when a safe browser request omits Origin', () => {
    expect(resolveRequestToken(request({
      referer: 'https://chat.max-ai.name.ng/max.html',
      cookie: chatCookie
    }))).toEqual({
      token: 'chat-access-token',
      usingCookieSession: true,
      cookieClientId: 'max_client_OHnbfpb_bEfwe1z9'
    });
  });

  it('uses the only present first-party cookie when both source headers are absent', () => {
    expect(resolveRequestToken(request({ cookie: schoolsCookie }))).toEqual({
      token: 'schools-access-token',
      usingCookieSession: true,
      cookieClientId: 'max_client_vA5p1zFbyNHuilFx'
    });
  });

  it('does not guess when multiple app cookies are present without a source origin', () => {
    expect(resolveRequestToken(request({ cookie: `${chatCookie}; ${schoolsCookie}` }))).toEqual({
      token: '',
      usingCookieSession: false,
      cookieClientId: undefined
    });
  });

  it('does not use a first-party cookie for an untrusted explicit Origin', () => {
    expect(resolveRequestToken(request({
      origin: 'https://untrusted.example',
      cookie: chatCookie
    }))).toEqual({
      token: '',
      usingCookieSession: false,
      cookieClientId: undefined
    });
  });

  it('retains bearer-token authentication for non-browser clients', () => {
    expect(resolveRequestToken(request({
      authorization: 'Bearer api-access-token',
      origin: 'https://untrusted.example',
      cookie: chatCookie
    }))).toEqual({
      token: 'api-access-token',
      usingCookieSession: false,
      cookieClientId: undefined
    });
  });
});
