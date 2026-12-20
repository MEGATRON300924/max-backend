import { env } from '../config/env.js';
import { ApiError } from '../middleware/errors.js';

type KnowledgeGraphRawEntity = {
  '@id'?: string;
  '@type'?: string[];
  name?: string;
  description?: string;
  url?: string;
  image?: { contentUrl?: string; url?: string; license?: string };
  detailedDescription?: { articleBody?: string; url?: string; license?: string };
};

type KnowledgeGraphEntity = {
  id: string | null;
  name: string;
  types: string[];
  description: string | null;
  detailedDescription: string | null;
  detailedDescriptionUrl: string | null;
  url: string | null;
  imageUrl: string | null;
  imageSourceUrl: string | null;
  imageLicense: string | null;
  resultScore: number | null;
  exactNameMatch: boolean;
};

function normalizeName(value: string) {
  return value.normalize('NFKC').toLocaleLowerCase('en').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
}

function safePublicUrl(value: unknown, httpsOnly = false): string | null {
  if (typeof value !== 'string') return null;
  try {
    const parsed = new URL(value);
    if (parsed.username || parsed.password) return null;
    if (httpsOnly ? parsed.protocol !== 'https:' : !['https:', 'http:'].includes(parsed.protocol)) return null;
    return parsed.toString();
  } catch {
    return null;
  }
}

export function normalizeKnowledgeGraphResults(payload: unknown, query: string) {
  const root = payload && typeof payload === 'object' ? payload as { itemListElement?: unknown[] } : {};
  const items = Array.isArray(root.itemListElement) ? root.itemListElement : [];
  const entities: KnowledgeGraphEntity[] = items.flatMap((item) => {
    if (!item || typeof item !== 'object') return [];
    const candidate = (item as { result?: KnowledgeGraphRawEntity; resultScore?: number }).result;
    if (!candidate || typeof candidate.name !== 'string' || !candidate.name.trim()) return [];
    const types = Array.isArray(candidate['@type']) ? candidate['@type'].filter((type): type is string => typeof type === 'string') : [];
    const detailed = candidate.detailedDescription;
    const image = candidate.image;
    return [{
      id: typeof candidate['@id'] === 'string' ? candidate['@id'] : null,
      name: candidate.name.trim(),
      types,
      description: typeof candidate.description === 'string' ? candidate.description : null,
      detailedDescription: typeof detailed?.articleBody === 'string' ? detailed.articleBody : null,
      detailedDescriptionUrl: safePublicUrl(detailed?.url),
      url: safePublicUrl(candidate.url),
      imageUrl: safePublicUrl(image?.contentUrl, true),
      imageSourceUrl: safePublicUrl(image?.url),
      imageLicense: typeof image?.license === 'string' ? image.license : null,
      resultScore: typeof (item as { resultScore?: unknown }).resultScore === 'number'
        ? (item as { resultScore: number }).resultScore : null,
      exactNameMatch: normalizeName(candidate.name) === normalizeName(query)
    }];
  }).filter((entity) => entity.types.includes('Person'));
  return {
    query,
    provider: 'Google Knowledge Graph',
    exactMatchFound: entities.some((entity) => entity.exactNameMatch),
    entities
  };
}

export function selectExactKnowledgeGraphEntity(result: ReturnType<typeof normalizeKnowledgeGraphResults>) {
  const matches = result.entities.filter(entity => entity.exactNameMatch);
  return matches.length === 1 ? matches[0] : null;
}

export async function searchKnowledgeGraph(query: string, options?: { maxResults?: number }) {
  const apiKey = env.GOOGLE_KNOWLEDGE_GRAPH_API_KEY;
  if (!apiKey) {
    throw new ApiError(503, 'KNOWLEDGE_GRAPH_NOT_CONFIGURED', 'Google Knowledge Graph is not configured on MAX Backend yet.');
  }

  const url = new URL('https://kgsearch.googleapis.com/v1/entities:search');
  url.searchParams.set('query', query.trim());
  url.searchParams.set('types', 'Person');
  url.searchParams.set('languages', 'en');
  url.searchParams.set('limit', String(Math.min(Math.max(options?.maxResults ?? 5, 1), 10)));
  url.searchParams.set('key', apiKey);

  let response: Response;
  try {
    response = await fetch(url, {
      method: 'GET',
      headers: { Accept: 'application/json' },
      cache: 'no-store',
      signal: AbortSignal.timeout(12000)
    });
  } catch {
    throw new ApiError(502, 'KNOWLEDGE_GRAPH_UNAVAILABLE', 'MAX could not reach Google Knowledge Graph. Try the public web search instead.');
  }

  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    const message = typeof payload?.error?.message === 'string' ? payload.error.message : 'Google Knowledge Graph returned an error.';
    throw new ApiError(response.status === 429 ? 429 : 502, 'KNOWLEDGE_GRAPH_REQUEST_FAILED', message);
  }

  return normalizeKnowledgeGraphResults(payload, query);
}
