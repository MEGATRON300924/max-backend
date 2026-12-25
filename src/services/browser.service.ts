import { env } from '../config/env.js';
import { ApiError } from '../middleware/errors.js';
import { logger } from '../config/logger.js';

type BrowserCitation = { title?: string; url: string };

function extractGemini(payload: any) {
  const citations: BrowserCitation[] = [];
  const textParts: string[] = [];
  const collectBlock = (block: any) => {
    if (!block || typeof block !== 'object') return;
    if (typeof block.text === 'string') textParts.push(block.text);
    for (const annotation of block.annotations ?? []) {
      const url = typeof annotation?.url === 'string'
        ? annotation.url
        : typeof annotation?.uri === 'string' ? annotation.uri : '';
      if (annotation?.type === 'url_citation' && url) {
        citations.push({ title: annotation.title, url });
      }
    }
  };

  // Interactions responses expose model output in outputs; retain support
  // for steps because older provider responses used that envelope.
  for (const output of payload?.outputs ?? []) {
    if (output?.type === 'text' || typeof output?.text === 'string') collectBlock(output);
    for (const block of output?.content ?? []) collectBlock(block);
  }
  for (const step of payload?.steps ?? []) {
    if (step?.type !== 'model_output') continue;
    for (const block of step?.content ?? []) collectBlock(block);
  }

  const outputText = typeof payload?.output_text === 'string' ? payload.output_text.trim() : '';
  const text = outputText || textParts.join('').trim();
  return {
    text,
    citations: [...new Map(citations.map((item) => [item.url, item])).values()]
  };
}


function assertConfigured() {
  if (!env.GEMINI_API_KEY) {
    throw new ApiError(503, 'BROWSER_NOT_CONFIGURED', 'MAX Browser requires the Gemini provider to be configured.');
  }
}

async function geminiInteract(input: string, tools: Array<{ type: string }>) {
  if (!env.GEMINI_API_KEY) {
    throw new ApiError(503, 'BROWSER_NOT_CONFIGURED', 'Gemini web research is not configured.');
  }
  const response = await fetch('https://generativelanguage.googleapis.com/v1beta/interactions', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-goog-api-key': env.GEMINI_API_KEY },
    signal: AbortSignal.timeout(90000),
    body: JSON.stringify({ model: env.GEMINI_MODEL, input, tools })
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new ApiError(502, 'BROWSER_PROVIDER_ERROR', body?.error?.message || 'MAX Browser could not retrieve web information.');
  }
  const result = extractGemini(body);
  if (!result.text) throw new ApiError(502, 'BROWSER_EMPTY_RESPONSE', 'Gemini returned no usable web research content.');
  return result;
}


type SearchResult = { title?: string; url?: string; content?: string; text?: string; published_date?: string; publishedDate?: string };

function normalizeSearchResults(items: SearchResult[], maxResults: number) {
  const citations: BrowserCitation[] = [];
  const excerpts: string[] = [];
  for (const item of (Array.isArray(items) ? items : []).slice(0, maxResults)) {
    let url = '';
    try {
      const parsed = new URL(String(item.url || ''));
      if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') continue;
      url = parsed.toString();
    } catch { continue; }
    const title = String(item.title || url).trim().slice(0, 240);
    const excerpt = String(item.content || item.text || '').trim().slice(0, 2400);
    const published = String(item.published_date || item.publishedDate || '').trim().slice(0, 40);
    citations.push({ title, url });
    excerpts.push([title, published ? 'Published: ' + published : '', 'URL: ' + url, excerpt].filter(Boolean).join('\n'));
  }
  return { citations: [...new Map(citations.map(item => [item.url, item])).values()], text: excerpts.join('\n\n').slice(0, 16000) };
}

async function searchTavily(query: string, maxResults: number) {
  const response = await fetch('https://api.tavily.com/search', {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: 'Bearer ' + env.TAVILY_API_KEY },
    signal: AbortSignal.timeout(env.WEB_SEARCH_TIMEOUT_MS),
    body: JSON.stringify({
      query,
      search_depth: 'basic',
      topic: /\\b(news|latest|recent|today|current)\\b/i.test(query) ? 'news' : 'general',
      max_results: maxResults,
      include_answer: true,
      include_raw_content: false,
      include_images: false,
      include_usage: true
    })
  });
  if (!response.ok) throw new Error('Tavily HTTP ' + response.status);
  const payload = await response.json() as { answer?: string; results?: SearchResult[]; usage?: { credits?: number } };
  logger.info({ event: 'web_search.provider_succeeded', provider: 'tavily', credits: payload.usage?.credits, results: payload.results?.length || 0 }, 'Web search completed');
  const normalized = normalizeSearchResults(payload.results || [], maxResults);
  const text = [String(payload.answer || '').trim(), normalized.text].filter(Boolean).join('\n\n');
  if (!text && !normalized.citations.length) throw new Error('Tavily returned no usable results');
  return { text, citations: normalized.citations };
}

async function searchExa(query: string, maxResults: number) {
  const response = await fetch('https://api.exa.ai/search', {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: 'Bearer ' + env.EXA_API_KEY },
    signal: AbortSignal.timeout(env.WEB_SEARCH_TIMEOUT_MS),
    body: JSON.stringify({
      query,
      type: 'auto',
      numResults: maxResults,
      contents: { text: { maxCharacters: 2400 } }
    })
  });
  if (!response.ok) throw new Error('Exa HTTP ' + response.status);
  const payload = await response.json() as { results?: SearchResult[]; costDollars?: unknown; usage?: unknown };
  logger.info({ event: 'web_search.provider_succeeded', provider: 'exa', usage: payload.usage || payload.costDollars, results: payload.results?.length || 0 }, 'Web search completed');
  const normalized = normalizeSearchResults(payload.results || [], maxResults);
  if (!normalized.text && !normalized.citations.length) throw new Error('Exa returned no usable results');
  return normalized;
}

export async function searchWeb(query: string, options?: { maxResults?: number; responseInstruction?: string }) {
  const limit = Math.min(options?.maxResults ?? 8, 10);
  if (env.TAVILY_API_KEY) {
    try {
      const result = await searchTavily(query, limit);
      return { query, ...result };
    } catch (error) {
      logger.warn({ event: 'web_search.provider_failed', provider: 'tavily', error: error instanceof Error ? error.message : 'unknown' }, 'Primary web search provider failed; trying fallback');
    }
  }
  if (env.EXA_API_KEY) {
    try {
      const result = await searchExa(query, limit);
      return { query, ...result };
    } catch (error) {
      logger.warn({ event: 'web_search.provider_failed', provider: 'exa', error: error instanceof Error ? error.message : 'unknown' }, 'Fallback web search provider failed');
      throw new ApiError(503, 'WEB_SEARCH_UNAVAILABLE', 'Live web search is temporarily unavailable.');
    }
  }
  if (env.TAVILY_API_KEY || env.EXA_API_KEY) {
    throw new ApiError(503, 'WEB_SEARCH_UNAVAILABLE', 'Live web search is temporarily unavailable.');
  }
  // Preserve the existing Google Search integration until at least one dedicated
  // search provider is configured in the deployment environment.
  assertConfigured();
  const instruction = options?.responseInstruction
    ? `Search the public web for: ${query}. ${options.responseInstruction} Prefer primary and authoritative sources. Separate confirmed findings from uncertainty.`
    : `Search the public web for: ${query}. Return up to ${limit} distinct useful results. For each result provide its exact title, canonical URL, publication date when available, and a concise factual summary. Prefer primary and authoritative sources. Separate confirmed findings from uncertainty.`;
  const result = await geminiInteract(instruction, [{ type: 'google_search' }]);
  return { query, ...result };
}

export async function openWeb(url: string, prompt?: string) {
  let parsed: URL;
  try { parsed = new URL(url); } catch { throw new ApiError(400, 'BROWSER_INVALID_URL', 'The URL is invalid'); }
  if (!['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password) {
    throw new ApiError(400, 'BROWSER_PROTOCOL_NOT_ALLOWED', 'Only public HTTP and HTTPS URLs can be opened');
  }
  assertConfigured();
  const instruction = `Open and inspect this exact public web page: ${parsed.toString()}. ${prompt || 'Summarize the actual page content, identify its purpose and important sections, and list the canonical URL and any useful links you can verify. Do not merely guess from the URL.'}`;
  const result = await geminiInteract(instruction, [{ type: 'url_context' }]);
  return { url: parsed.toString(), ...result };
}
