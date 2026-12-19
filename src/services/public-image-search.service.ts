/**
 * Public image discovery for MAX Chat.
 *
 * The first provider is Wikimedia Commons because its public MediaWiki API
 * requires no API key. Results retain the original file URL, source page and
 * licence metadata so the UI can preview images without silently stripping
 * attribution or implying that MAX owns the media.
 */

export type PublicImageResult = {
  title: string;
  thumbnailUrl: string;
  originalUrl: string;
  sourceUrl: string;
  license: string;
  artist: string;
  description: string;
};

function plainText(value: unknown): string {
  return String(value ?? '')
    .replace(/<[^>]*>/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#039;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/\s+/g, ' ')
    .trim();
}

export function getImageSearchQuery(prompt: string): string | null {
  const value = String(prompt ?? '').trim();
  if (!value || value.length > 500) return null;

  const explicit = value.match(/\b(?:show|send|find|get|display|see)\s+(?:me\s+)?(?:a\s+)?(?:picture|photo|image)s?\s+(?:of|for)\s+(.+)/i);
  const identity = value.match(/\b(?:who\s+is|who's|tell\s+me\s+about)\s+(.+?)(?:\?|$)/i);
  const match = explicit?.[1] ?? identity?.[1];
  if (!match) return null;

  const query = match
    .replace(/[?!.]+$/g, '')
    .replace(/\b(?:please|right now|today)\b/gi, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 120);

  if (!query || /^(?:him|her|them|it|this|that|someone|somebody)$/i.test(query)) return null;
  return query;
}

export function isIdentityImageRequest(prompt: string): boolean {
  return /\b(?:who\s+is|who's|tell\s+me\s+about)\b/i.test(String(prompt ?? ''));
}

export async function searchPublicImages(query: string, maxResults = 3, requireNameMatch = false): Promise<PublicImageResult[]> {
  const search = String(query ?? '').trim().slice(0, 120);
  if (!search) return [];

  const params = new URLSearchParams({
    action: 'query',
    format: 'json',
    origin: '*',
    generator: 'search',
    gsrsearch: search,
    gsrnamespace: '6',
    gsrlimit: String(Math.max(1, Math.min(maxResults, 5))),
    prop: 'imageinfo',
    iiprop: 'url|extmetadata',
    iiurlwidth: '1000'
  });

  try {
    const response = await fetch('https://commons.wikimedia.org/w/api.php?' + params.toString(), {
      headers: { accept: 'application/json', 'user-agent': 'MAXAI/1.0 (https://max-ai.name.ng)' },
      signal: AbortSignal.timeout(12000)
    });
    if (!response.ok) return [];
    const payload = await response.json() as {
      query?: { pages?: Record<string, { title?: string; canonicalurl?: string; imageinfo?: Array<{ url?: string; thumburl?: string; descriptionurl?: string; extmetadata?: Record<string, { value?: string }> }> }> }
    };

    return Object.values(payload.query?.pages ?? {}).flatMap((page) => {
      const info = page.imageinfo?.[0];
      const metadata = info?.extmetadata ?? {};
      const originalUrl = info?.url;
      const thumbnailUrl = info?.thumburl || originalUrl;
      const sourceUrl = info?.descriptionurl || page.canonicalurl;
      const license = plainText(metadata.LicenseShortName?.value);
      if (!originalUrl || !thumbnailUrl || !sourceUrl || !license) return [];
      if (![originalUrl, thumbnailUrl, sourceUrl].every((url) => {
        try { return new URL(url).protocol === 'https:'; } catch { return false; }
      })) return [];

      const title = plainText(page.title).replace(/^File:/, '') || 'Wikimedia Commons image';
      const description = plainText(metadata.ImageDescription?.value).slice(0, 280);
      if (requireNameMatch) {
        const nameTokens = search.toLowerCase().split(/\s+/).filter((token) => token.length > 1);
        const evidence = (title + ' ' + description).toLowerCase();
        if (!nameTokens.length || !nameTokens.every((token) => evidence.includes(token))) return [];
      }
      return [{
        title,
        thumbnailUrl,
        originalUrl,
        sourceUrl,
        license,
        artist: plainText(metadata.Artist?.value),
        description
      }];
    });
  } catch {
    // Image discovery is supplemental; a provider outage must not fail chat.
    return [];
  }
}

export function formatPublicImagesForChat(images: PublicImageResult[], query = ''): string {
  if (!images.length) return '';
  const cards = images.map((image) => {
    const alt = image.title.replace(/[\[\]\\]/g, '').slice(0, 120);
    const details = [
      image.artist ? 'Creator: ' + image.artist : '',
      'Licence: ' + image.license,
      '[Download original image](' + image.originalUrl + ')',
      '[View source and licence](' + image.sourceUrl + ')'
    ].filter(Boolean).join(' · ');
    return '![' + alt + '](' + image.thumbnailUrl + ')\n\n' + details;
  });
  const searchLink = query ? '[Search Google for this subject](https://www.google.com/search?q=' + encodeURIComponent(query) + ')' : '';\n  return '\n\n---\n\n**Images from Wikimedia Commons**\n\n' + (searchLink ? searchLink + '\n\n' : '') + cards.join('\n\n');
}
