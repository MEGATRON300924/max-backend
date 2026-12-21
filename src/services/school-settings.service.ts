export function publicSchoolLogoUrl(settings: unknown): string | null {
  if (!settings || typeof settings !== 'object' || Array.isArray(settings)) return null;
  const organisation = (settings as Record<string, unknown>).organisation;
  if (!organisation || typeof organisation !== 'object' || Array.isArray(organisation)) return null;
  const logoUrl = (organisation as Record<string, unknown>).logoUrl;
  if (typeof logoUrl !== 'string') return null;
  try {
    const parsed = new URL(logoUrl);
    return parsed.protocol === 'https:' ? parsed.toString() : null;
  } catch {
    return null;
  }
}
