import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { hashSchoolInvitationToken, schoolSlugBase } from './schools.js';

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
