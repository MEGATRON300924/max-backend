import { searchWeb } from './browser.service.js';

export type IdentityResearchResult = {
  subject: string;
  summary: string;
  sources: Array<{ title: string; url: string; host: string }>;
};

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
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null;
    if (parsed.username || parsed.password) return null;
    return { url: parsed.toString(), host: parsed.hostname.replace(/^www\./, '') };
  } catch {
    return null;
  }
}

export async function researchPublicIdentity(subject: string): Promise<IdentityResearchResult> {
  const query = [
    'Research the public identity of the exact person or entity named "' + subject + '".',
    'Search official websites and public profiles on Instagram, TikTok, YouTube, LinkedIn, X, Facebook, company pages, interviews, news and independent publications.',
    'Find candidate social profile URLs only when search results explicitly identify the subject. Do not infer account ownership from a matching name or username.',
    'Cross-check names, biographies, professional affiliations and links between official properties. Separate first-party claims, independent reporting, likely matches and unverified candidates.',
    'Do not infer or disclose sensitive personal details. Do not guess missing facts. Return a concise factual summary and the exact source URLs you actually inspected.'
  ].join(' ');

  const result = await searchWeb(query, { maxResults: 10 });
  const sources = result.citations.flatMap((citation) => {
    const safe = safeSource(citation.url);
    return safe ? [{ title: String(citation.title || safe.host).slice(0, 180), ...safe }] : [];
  });
  return { subject, summary: result.text, sources: [...new Map(sources.map((item) => [item.url, item])).values()].slice(0, 10) };
}

export function formatIdentityResearchForChat(result: IdentityResearchResult): string {
  const sourceLines = result.sources.map((source) => '- [' + source.title.replace(/[\[\]]/g, '') + '](' + source.url + ') — ' + source.host);
  const sourceBlock = sourceLines.length ? sourceLines.join('\n') : 'No source URLs were returned by the search provider.';
  const googleLink = 'https://www.google.com/search?q=' + encodeURIComponent(result.subject);
  return [
    '',
    '',
    '---',
    '',
    '**Public identity research and sources**',
    '',
    result.summary,
    '',
    '**Retrieved source links**',
    sourceBlock,
    '',
    '[Open Google Search results for ' + result.subject.replace(/[\[\]]/g, '') + '](' + googleLink + ')',
    '',
    '_Social profiles are not treated as verified accounts unless the sources provide direct corroboration. A matching name alone is not proof of identity._'
  ].join('\n');
}
