import { describe, expect, it } from 'vitest';
import { resolveMaxAuthGoogleUserId } from './max-auth-google.service.js';

describe('resolveMaxAuthGoogleUserId', () => {
  it('uses the authenticated MAX Auth subject instead of the backend ecosystem user ID', () => {
    expect(resolveMaxAuthGoogleUserId({
      userId: 'backend-ecosystem-user-id',
      authSubject: 'max-auth-user-id'
    })).toBe('max-auth-user-id');
  });

  it('does not fall back to the backend user ID when the MAX Auth subject is missing', () => {
    expect(() => resolveMaxAuthGoogleUserId({
      userId: 'backend-ecosystem-user-id'
    })).toThrowError(expect.objectContaining({
      code: 'MAX_AUTH_SUBJECT_REQUIRED'
    }));
  });

  it('rejects a blank MAX Auth subject', () => {
    expect(() => resolveMaxAuthGoogleUserId({
      userId: 'backend-ecosystem-user-id',
      authSubject: '   '
    })).toThrowError(expect.objectContaining({
      code: 'MAX_AUTH_SUBJECT_REQUIRED'
    }));
  });
});
