import { describe, expect, it } from 'vitest';
import { isInterestProfileConsentEnabled } from './personalization.service.js';

describe('isInterestProfileConsentEnabled', () => {
  it('enables persistent interest signals only for an explicit boolean opt-in', () => {
    expect(isInterestProfileConsentEnabled({
      preferences: { personalization: { interestProfile: { enabled: true } } }
    })).toBe(true);
  });

  it.each([
    ['missing profile', undefined],
    ['missing preferences', {}],
    ['missing consent object', { preferences: { personalization: {} } }],
    ['false consent', { preferences: { personalization: { interestProfile: { enabled: false } } } }],
    ['truthy non-boolean consent', { preferences: { personalization: { interestProfile: { enabled: 'true' } } } }],
    ['malformed preferences', { preferences: ['invalid'] }]
  ])('does not infer consent from %s', (_label, profile) => {
    expect(isInterestProfileConsentEnabled(profile)).toBe(false);
  });
});
