import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { hashSchoolInvitationToken, schoolOrganisationAuthHeaders, schoolSlugBase, validateEducationOrganisation } from './schools.js';

describe('MAX school API helpers', () => {
  it('creates readable URL-safe school slug bases', () => {
    expect(schoolSlugBase('The Tron Forge Academy')).toBe('the-tron-forge-academy');
    expect(schoolSlugBase('École & Science')).toBe('ecole-science');
    expect(schoolSlugBase('!!!')).toBe('school');
  });

  it('stores only a SHA-256 digest of an invitation token', () => {
    const token = 'test-invitation-token';
    const digest = hashSchoolInvitationToken(token);
    expect(digest).toBe(createHash('sha256').update(token).digest('hex'));
    expect(digest).not.toBe(token);
    expect(digest).toHaveLength(64);
  });
});


describe('validateEducationOrganisation', () => {
  const expectErrorCode = (callback: () => unknown, code: string) => {
    try {
      callback();
      throw new Error('Expected validation to fail');
    } catch (error) {
      expect(error).toMatchObject({ code });
    }
  };

  const verifiedOwner = {
    id: 'business-1',
    role: 'OWNER',
    businessType: 'EDUCATION',
    status: 'ACTIVE',
    verificationStatus: 'VERIFIED'
  };

  it('accepts an active, verified Education organisation owned by the authenticated user', () => {
    expect(validateEducationOrganisation(verifiedOwner)).toBe(verifiedOwner);
  });

  it('allows a pending Education organisation to submit its first school application', () => {
    expect(validateEducationOrganisation({ ...verifiedOwner, verificationStatus: 'PENDING' })).toMatchObject({ verificationStatus: 'PENDING' });
  });

  it('rejects an organisation whose MAX verification was rejected', () => {
    expectErrorCode(() => validateEducationOrganisation({ ...verifiedOwner, verificationStatus: 'REJECTED' }), 'EDUCATION_ORGANISATION_NOT_VERIFIED');
  });

  it('rejects inactive Education organisations', () => {
    expectErrorCode(() => validateEducationOrganisation({ ...verifiedOwner, status: 'SUSPENDED' }), 'EDUCATION_ORGANISATION_INACTIVE');
  });

  it('rejects non-Education organisations and non-owners', () => {
    expectErrorCode(() => validateEducationOrganisation({ ...verifiedOwner, businessType: 'RETAIL' }), 'EDUCATION_ORGANISATION_REQUIRED');
    expectErrorCode(() => validateEducationOrganisation({ ...verifiedOwner, role: 'MEMBER' }), 'ORGANISATION_OWNER_REQUIRED');
  });
});


describe('schoolOrganisationAuthHeaders', () => {
  const expectAuthRequired = (callback: () => unknown) => {
    try {
      callback();
      throw new Error('Expected authentication to be rejected');
    } catch (error) {
      expect(error).toMatchObject({ code: 'AUTH_REQUIRED' });
    }
  };

  it('forwards an existing bearer credential unchanged', async () => {
    const headers = schoolOrganisationAuthHeaders({ authorization: 'Bearer oauth-access-token' });
    expect(headers).toEqual({ Authorization: 'Bearer oauth-access-token' });
  });

  it('forwards only the Schools access cookie and trusted origin to MAX Auth', () => {
    const headers = schoolOrganisationAuthHeaders({
      cookie: '__Secure-max_schools_access=access-token; __Secure-max_schools_refresh=refresh-secret; other=value',
      origin: 'https://schools.max-ai.name.ng'
    });
    expect(headers).toEqual({
      Cookie: '__Secure-max_schools_access=access-token',
      Origin: 'https://schools.max-ai.name.ng'
    });
    expect(JSON.stringify(headers)).not.toContain('refresh-secret');
    expect(JSON.stringify(headers)).not.toContain('other=value');
  });

  it('rejects a cookie session from an untrusted or missing origin', () => {
    expectAuthRequired(() => schoolOrganisationAuthHeaders({
      cookie: '__Secure-max_schools_access=access-token',
      origin: 'https://attacker.example'
    }));
    expectAuthRequired(() => schoolOrganisationAuthHeaders({
      cookie: '__Secure-max_schools_access=access-token'
    }));
  });

  it('rejects a missing Schools access cookie', () => {
    expectAuthRequired(() => schoolOrganisationAuthHeaders({
      cookie: '__Secure-max_schools_refresh=refresh-secret',
      origin: 'https://schools.max-ai.name.ng'
    }));
  });
});
