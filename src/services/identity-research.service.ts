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

export function getIdentityResearchSubject(prompt: string): string | null {
  const value = String(prompt ?? '').trim();
  if (!value || value.length > 500) return null;
  const match = value.match(/\b(?:who\s+is|who's|tell\s+me\s+about)\s+(.+?)(?:\?|$)/i);
  if (!match) return null;
  const subject = String(match[1] ?? '').replace(/[.!]+$/g, '').replace(/\s+/g, ' ').trim().slice(0, 120);
  if (!subject || /^(?:he|she|they|him|her|them|it|this|that|someone|somebody)$/i.test(subject)) return null;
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

function parseProfile(text: string, subject: string): Pick<IdentityProfile, 'displayName' | 'headline' | 'summary' | 'facts' | 'profiles'> {
  const normalized = String(text ?? '').replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '').trim();
  const start = normalized.indexOf('{');
  const end = normalized.lastIndexOf('}');
  if (start >= 0 && end > start) {
    try {
      const parsed = JSON.parse(normalized.slice(start, end + 1)) as Record<string, unknown>;
      const facts = Array.isArray(parsed.facts)
        ? [...new Set(parsed.facts.map(item => cleanString(item, 220)).filter(Boolean))].slice(0, 8)
        : [];
      const profiles = Array.isArray(parsed.profiles) ? parsed.profiles.flatMap(item => {
        if (!item || typeof item !== 'object') return [];
        const value = item as Record<string, unknown>;
        const safe = safeSource(String(value.url ?? ''));
        return safe ? [{ platform: cleanString(value.platform, 40), title: cleanString(value.title, 100), url: safe.url }] : [];
      }).slice(0, 8) : [];
      return {
        displayName: cleanString(parsed.displayName, 120) || subject,
        headline: cleanString(parsed.headline, 180),
        summary: cleanString(parsed.summary, 700),
        facts,
        profiles
      };
    } catch { /* Use a cautious text fallback below. */ }
  }
  return {
    displayName: subject,
    headline: '',
    summary: cleanString(normalized, 700),
    facts: [],
    profiles: []
  };
}

function identityResearchPrompt(subject: string, scope: 'broad' | 'cross-check'): string {
  const base = [
    'Research the exact public identity of "' + subject + '".',
    'Do not combine people with similar names. Do not infer sensitive personal information.',
    'Return ONLY one valid JSON object with schema {"displayName":"...","headline":"short public role","summary":"2-4 sentence factual biography","facts":["one independently checkable fact"],"profiles":[{"platform":"LinkedIn","title":"Official profile","url":"https://..."}]}.',
    'Every fact must be supported by the web results for this exact person. Prefer official personal websites, company founder/about pages, verified professional profiles, and reputable independent publications.',
    'Only include social profile URLs when a search result explicitly connects the URL to this exact person. A matching username alone is insufficient.',
    'Do not invent facts, URLs, dates, credentials, roles, or affiliations. If evidence is weak or identity is ambiguous, return empty facts and profiles.'
  ];
  if (scope === 'cross-check') {
    base.push('Independently cross-check the person's name and professional affiliations against company pages, product founder pages, interviews, and independent directories. Do not simply repeat an unverified biography.');
  } else {
    base.push('Search the exact name together with official website, founder, company, professional profile, and public work references. Collect several distinct, verifiable facts when available.');
  }
  return base.join(' ');
}

export function hasSupportedIdentityEvidence(profile: Pick<IdentityProfile, 'facts' | 'sources'>): boolean {
  return Array.isArray(profile.facts) && profile.facts.length > 0
    && Array.isArray(profile.sources) && profile.sources.length > 0;
}

export async function researchPublicIdentity(subject: string): Promise<IdentityResearchResult> {
  // Two independent grounded searches make this less brittle than a single
  // broad prompt and allow one provider failure without discarding the other.
  const searches = await Promise.allSettled([
    searchWeb(identityResearchPrompt(subject, 'broad'), {
      maxResults: 10,
      responseInstruction: 'Return one valid JSON object only. Ground every fact in the search results and preserve exact public source URLs in citations.'
    }),
    searchWeb(identityResearchPrompt(subject, 'cross-check'), {
      maxResults: 10,
      responseInstruction: 'Return one valid JSON object only. Independently verify the exact identity and facts. Do not invent sources or profile URLs.'
    })
  ]);

  const usable = searches.flatMap(result => {
    if (result.status !== 'fulfilled') return [];
    const citations = [...new Map(result.value.citations.flatMap(citation => {
      const safe = safeSource(citation.url);
      return safe ? [{ title: cleanString(citation.title || safe.host, 180), ...safe }] : [];
    }).map(item => [item.url, item])).values()];
    // Do not accept model-generated facts from a response that has no
    // attributable search citations.
    if (!citations.length) return [];
    return [{ parsed: parseProfile(result.value.text, subject), citations }];
  });

  const sources = [...new Map(usable.flatMap(item => item.citations).map(item => [item.url, item])).values()].slice(0, 12);
  const sourceUrls = new Set(sources.map(source => source.url));
  const facts = [...new Set(usable.flatMap(item => item.parsed.facts))].slice(0, 8);
  const profiles = [...new Map(usable.flatMap(item => item.parsed.profiles)
    .filter(item => sourceUrls.has(item.url))
    .map(item => [item.url, item])).values()].slice(0, 8);
  const summaries = [...new Set(usable.map(item => item.parsed.summary).filter(Boolean))];
  const supported = hasSupportedIdentityEvidence({ facts, sources });
  const best = usable.find(item => item.parsed.facts.length) ?? usable[0];

  return {
    subject,
    displayName: best?.parsed.displayName || subject,
    headline: supported ? (best?.parsed.headline || 'Public professional profile') : 'Public information not yet verified',
    summary: supported
      ? (summaries[0] || 'Public sources support the facts listed below.')
      : 'MAX could not verify enough attributable public facts about this person. The available search results did not provide sufficient evidence for a reliable profile.',
    facts: supported ? facts : [],
    profiles: supported ? profiles : [],
    sources,
    confidence: supported ? 'supported' : 'limited'
  };
}

export function formatIdentityResearchForChat(result: IdentityResearchResult): string {
  return '\n\n[[MAX_PUBLIC_PROFILE:' + encodeURIComponent(JSON.stringify(result)) + ']]';
}
