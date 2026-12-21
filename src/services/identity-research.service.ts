import { searchWeb } from './browser.service.js';

export type IdentityProfile = {
  displayName: string;
  headline: string;
  summary: string;
  facts: string[];
  profiles: Array<{ platform: string; title: string; url: string }>;
  sources: Array<{ title: string; url: string; host: string }>;
  image?: { url: string; originalUrl: string; sourceUrl: string; title: string; license: string };
  confidence: 'supported' | 'limited';
};
export type IdentityResearchResult = IdentityProfile & { subject: string };

const GENERIC_SUBJECT = /^(?:you|yourself|your\b.*|me|myself|my\b.*|us|we|everyone|everything|anything|something|nothing|max|max ai|ai|how\b.*|what\b.*|why\b.*|when\b.*|where\b.*|which\b.*|a|an)$/i;
export const NO_INFO_SUMMARY = 'Public sources did not provide enough consistent information for a detailed biography.';

export function getIdentityResearchSubject(prompt: string): string | null {
  const value = String(prompt ?? '').trim();
  if (!value || value.length > 300) return null;
  const match = value.match(/\b(who\s+is|who's|tell\s+me\s+about|give\s+me\s+information\s+about)\s+(.+?)(?:\?|$)/i);
  if (!match) return null;
  const subject = String(match[2] ?? '')
    .replace(/\s*(?:[,;]|\s(?:and\s+(?:what|how|why|where|when|who)|please|pls)\b).*$/i, '')
    .replace(/^["'“‘]+|["'”’.!]+$/g, '')
    .replace(/\s+/g, ' ').trim().slice(0, 120);
  if (!subject || subject.split(' ').length > 6) return null;
  if (/^the\s+[a-z]/.test(subject)) return null;
  if (/^(?:he|she|they|him|her|them|it|this|that|someone|somebody)$/i.test(subject) || GENERIC_SUBJECT.test(subject)) return null;
  // The broad "tell me about" phrase is only an identity request for proper nouns.
  if (/^tell/i.test(match[1] ?? '') && !/^[A-Z@]/.test(subject)) return null;
  return subject;
}
function safeSource(url: string): { url: string; host: string } | null {
  try {
    const parsed = new URL(url);
    if (!['https:', 'http:'].includes(parsed.protocol) || parsed.username || parsed.password) return null;
    return { url: parsed.toString(), host: parsed.hostname.replace(/^www\./, '') };
  } catch { return null; }
}
function cleanString(value: unknown, max = 500): string {
  return String(value ?? '').replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
}
function parseProfile(text: string, subject: string): Pick<IdentityProfile, 'displayName' | 'headline' | 'summary' | 'facts' | 'profiles' | 'confidence'> {
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start >= 0 && end > start) {
    try {
      const parsed = JSON.parse(text.slice(start, end + 1)) as Record<string, unknown>;
      const facts = Array.isArray(parsed.facts) ? parsed.facts.map(item => cleanString(item, 220)).filter(Boolean).slice(0, 5) : [];
      const profiles = Array.isArray(parsed.profiles) ? parsed.profiles.flatMap(item => {
        if (!item || typeof item !== 'object') return [];
        const value = item as Record<string, unknown>;
        const safe = safeSource(String(value.url ?? ''));
        return safe ? [{ platform: cleanString(value.platform, 40), title: cleanString(value.title, 100), url: safe.url }] : [];
      }).slice(0, 8) : [];
      const summary = cleanString(parsed.summary, 700);
      return {
        displayName: cleanString(parsed.displayName, 120) || subject,
        headline: cleanString(parsed.headline, 180),
        summary: summary || NO_INFO_SUMMARY,
        facts, profiles, confidence: facts.length || summary ? 'supported' : 'limited'
      };
    } catch { /* Use a cautious text fallback below. */ }
  }
  return {
    displayName: subject, headline: '',
    summary: cleanString(text, 900) || 'I could not retrieve enough reliable public information to build a profile.',
    facts: [], profiles: [], confidence: 'limited'
  };
}
export async function researchPublicIdentity(subject: string, indexEntry?: { referenceUrl: string | null; notes: string }): Promise<IdentityResearchResult> {
  const indexGuidance = indexEntry?.referenceUrl
    ? 'A curated identity index contains this user-supplied discovery reference: ' + indexEntry.referenceUrl + '. Open or search this reference as a lead, but do not treat the URL, its title, or its existence as proof. Confirm the exact person independently and cite only sources actually retrieved. Registry note: ' + indexEntry.notes
    : '';
  const query = [
    indexGuidance,
    'Research the public identity of the exact person or entity named "' + subject + '".',
    'Search official websites and public profiles on Instagram, TikTok, YouTube, LinkedIn, X, Facebook, company pages, interviews, news and independent publications.',
    'Only include a social profile URL when search evidence explicitly connects it to this exact subject. A matching name or username alone is not proof.',
    'Cross-check identity, professional affiliations and achievements. Prefer official sources and independent reporting. Do not infer sensitive personal details.',
    'If a curated discovery reference is supplied, inspect it first when possible, then search the open web for independent corroboration. If the reference is unavailable, continue with ordinary web research; never stop because one link fails.',
    'Return ONLY a valid JSON object with schema {"displayName":"...","headline":"short public role","summary":"2-4 sentence factual biography","facts":["verified fact"],"profiles":[{"platform":"LinkedIn","title":"Official profile","url":"https://..."}]}.',
    'Use empty facts or profiles arrays when there is no reliable evidence. Do not invent URLs, credentials, titles, dates or affiliations. If identity remains ambiguous, say so and do not merge facts about different people.'
  ].join(' ');
  const result = await searchWeb(query, {
    maxResults: 10,
    responseInstruction: 'Return one valid JSON object only, following the requested schema. Do not wrap it in Markdown. Use only facts supported by search results. Do not include sources in JSON; source URLs will be attached separately from retrieved citations.'
  });
  const profile = parseProfile(result.text, subject);
  const sources = [...new Map(result.citations.flatMap(citation => {
    const safe = safeSource(citation.url);
    return safe ? [{ title: cleanString(citation.title || safe.host, 180), ...safe }] : [];
  }).map(item => [item.url, item])).values()].slice(0, 10);
  const sourceUrls = new Set(sources.map(source => source.url));
  const profiles = profile.profiles.filter(item => sourceUrls.has(item.url));
  return {
    subject,
    ...profile,
    profiles,
    confidence: sources.length && profile.summary ? 'supported' : 'limited',
    sources
  };
}

const WIKI_UA = 'MAXAI/1.0 (https://max-ai.name.ng)';
const nameWords = (value: string) => value.toLowerCase().normalize('NFKD').replace(/[^a-z0-9\s]/g, ' ').split(/\s+/).filter(Boolean);

/**
 * Key-free fallback used when AI web research is unavailable (quota, outage).
 * Accepts only a Wikipedia article whose title matches the requested name.
 */
export async function researchViaWikipedia(subject: string, fetchImpl: typeof fetch = fetch): Promise<IdentityResearchResult | null> {
  const headers = { 'User-Agent': WIKI_UA, Accept: 'application/json' };
  const search = await fetchImpl('https://en.wikipedia.org/w/api.php?' + new URLSearchParams({ action: 'opensearch', search: subject, limit: '1', namespace: '0', format: 'json' }), { headers, signal: AbortSignal.timeout(8000) });
  if (!search.ok) return null;
  const found = await search.json() as [string, string[]];
  const title = found?.[1]?.[0];
  if (!title) return null;
  const wanted = nameWords(subject);
  const got = new Set(nameWords(title));
  if (!wanted.length || !wanted.every(word => got.has(word))) return null;
  const summaryResponse = await fetchImpl('https://en.wikipedia.org/api/rest_v1/page/summary/' + encodeURIComponent(title.replace(/ /g, '_')), { headers, signal: AbortSignal.timeout(8000) });
  if (!summaryResponse.ok) return null;
  const page = await summaryResponse.json() as { type?: string; title?: string; description?: string; extract?: string; content_urls?: { desktop?: { page?: string } }; thumbnail?: { source?: string } };
  if (page.type !== 'standard' || !page.extract) return null;
  const pageUrl = page.content_urls?.desktop?.page || 'https://en.wikipedia.org/wiki/' + encodeURIComponent(title.replace(/ /g, '_'));
  const thumb = page.thumbnail?.source && page.thumbnail.source.startsWith('https://') ? page.thumbnail.source : '';
  return {
    subject,
    displayName: cleanString(page.title || title, 120),
    headline: cleanString(page.description || '', 160),
    summary: cleanString(page.extract, 900),
    facts: [],
    profiles: [],
    sources: [{ title: cleanString((page.title || title) + ' - Wikipedia', 180), url: pageUrl, host: 'en.wikipedia.org' }],
    ...(thumb ? { image: { url: thumb, originalUrl: thumb, sourceUrl: pageUrl, title: cleanString(page.title || title, 120), license: 'Wikipedia' } } : {}),
    confidence: 'supported'
  };
}
