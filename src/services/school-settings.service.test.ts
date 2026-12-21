import { describe, expect, it } from 'vitest';
import { publicSchoolLogoUrl } from './school-settings.service.js';

describe('public school branding', () => {
  it('returns a valid HTTPS logo URL from organisation settings', () => {
    expect(publicSchoolLogoUrl({ organisation: { logoUrl: 'https://cdn.example.com/school.png' } }))
      .toBe('https://cdn.example.com/school.png');
  });

  it('rejects HTTP, malformed and missing logo URLs', () => {
    expect(publicSchoolLogoUrl({ organisation: { logoUrl: 'http://cdn.example.com/logo.png' } })).toBeNull();
    expect(publicSchoolLogoUrl({ organisation: { logoUrl: 'javascript:alert(1)' } })).toBeNull();
    expect(publicSchoolLogoUrl({})).toBeNull();
  });
});
