export function publicSchoolLogoUrl(settings: unknown): string | null {
  if (!settings || typeof settings !== 'object' || Array.isArray(settings)) return null;
  const branding = (settings as Record<string, unknown>).branding;
  if (!branding || typeof branding !== 'object' || Array.isArray(branding)) return null;
  const logoUrl = (branding as Record<string, unknown>).logoUrl;
  if (typeof logoUrl !== 'string') return null;
  try {
    const parsed = new URL(logoUrl);
    return parsed.protocol === 'https:' && parsed.hostname === 'res.cloudinary.com' ? parsed.toString() : null;
  } catch {
    return null;
  }
}
