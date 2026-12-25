import { describe, expect, it } from 'vitest';
import { publicSchoolLogoUrl } from './school-settings.service.js';

describe('public school branding', () => {
  it('returns a valid HTTPS Cloudinary logo URL from school branding settings', () => {
    const logoUrl = 'https://res.cloudinary.com/max-auth/image/upload/f_auto,q_auto/school.png';
    expect(publicSchoolLogoUrl({ branding: { logoUrl } })).toBe(logoUrl);
  });

  it('does not reuse the linked MAX Auth organisation logo', () => {
    expect(publicSchoolLogoUrl({ organisation: { logoUrl: 'https://res.cloudinary.com/max-auth/image/upload/business.png' } })).toBeNull();
  });

  it('rejects HTTP, untrusted hosts, malformed and missing logo URLs', () => {
    expect(publicSchoolLogoUrl({ branding: { logoUrl: 'http://res.cloudinary.com/max-auth/logo.png' } })).toBeNull();
    expect(publicSchoolLogoUrl({ branding: { logoUrl: 'https://cdn.example.com/logo.png' } })).toBeNull();
    expect(publicSchoolLogoUrl({ branding: { logoUrl: 'javascript:alert(1)' } })).toBeNull();
    expect(publicSchoolLogoUrl({})).toBeNull();
  });
});
