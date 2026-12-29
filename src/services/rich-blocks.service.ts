/**
 * Structured chat blocks (football scoreboard, public profile, image previews).
 *
 * Blocks are resolved on the server, sent to clients as a dedicated `rich_block`
 * stream event and saved in message metadata. They are never embedded in the
 * assistant text, so copy, read-aloud, history and non-web clients only ever see
 * plain prose. Images are referenced by their public URL (preview only); nothing
 * is downloaded or stored.
 */
import { logger } from '../config/logger.js';
import { searchKnowledgeGraph, selectExactKnowledgeGraphEntity } from './knowledge-graph.service.js';
import { findKnowledgeGraphIndexEntry } from './knowledge-graph-index.service.js';
import { getFootballMatch, getFootballOverview, type FootballOverview } from './football.service.js';
import { detectFootballOverview } from './football-overview-query.js';
import { searchWeb } from './browser.service.js';
import { NO_INFO_SUMMARY, getIdentityResearchSubject, researchPublicIdentity, researchViaWikipedia, type IdentityResearchResult } from './identity-research.service.js';
import { getImageSearchQuery, isIdentityImageRequest, searchAllPublicImages, type PublicImageResult } from './public-image-search.service.js';

type JsonRecord = Record<string, unknown>;
export type BlockImage = { url: string; sourceUrl: string; title: string; credit: string; license: string };
export type FootballBlock = { type: 'football'; match: JsonRecord };
export type ProfileBlock = {
  type: 'profile'; name: string; headline: string; facts: string[];
  links: Array<{ platform: string; title: string; url: string }>;
  sources: Array<{ title: string; url: string; host: string }>;
  images: BlockImage[];
};
export type ImagesBlock = { type: 'images'; query: string; images: BlockImage[] };
export type FootballOverviewBlock = { type: 'football_overview'; overview: FootballOverview };
export type EmailDraftBlock = { type: 'email_draft'; to: string; cc: string; bcc: string; subject: string; body: string };
export type ZoomMeetingBlock = {
  type: 'zoom_meeting'; meetingNumber: string; topic: string; joinUrl: string;
  startTime: string | null; duration: number | null; passcode: string | null;
};
export type RichBlock = FootballBlock | FootballOverviewBlock | ProfileBlock | ImagesBlock | EmailDraftBlock | ZoomMeetingBlock;

/** Build a safe in-chat card only from a successfully created Zoom meeting response. */
export function buildZoomMeetingBlock(value: unknown): ZoomMeetingBlock | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const meeting = value as Record<string, unknown>;
  const meetingNumber = String(meeting.id ?? '').trim();
  const topic = String(meeting.topic ?? '').trim();
  const joinUrl = String(meeting.join_url ?? '').trim();
  let parsedUrl: URL;
  try { parsedUrl = new URL(joinUrl); } catch { return null; }
  if (!meetingNumber || meetingNumber.length > 32 || !/^\\d+$/.test(meetingNumber)
    || !topic || topic.length > 200 || parsedUrl.protocol !== 'https:'
    || !/(^|\\.)zoom\\.us$/i.test(parsedUrl.hostname)) return null;
  const startTime = typeof meeting.start_time === 'string' && !Number.isNaN(Date.parse(meeting.start_time))
    ? meeting.start_time : null;
  const durationValue = Number(meeting.duration);
  const duration = Number.isInteger(durationValue) && durationValue > 0 && durationValue <= 1440 ? durationValue : null;
  const passcode = typeof meeting.password === 'string' && meeting.password.length <= 10 ? meeting.password : null;
  return { type: 'zoom_meeting', meetingNumber, topic, joinUrl: parsedUrl.toString(), startTime, duration, passcode };
}
export type RichResolution = { blocks: RichBlock[]; context: string; directText: string; liveGoalless?: { home: string; away: string } };

const EMPTY: RichResolution = { blocks: [], context: '', directText: '' };

/** Client messages from older releases appended lookup context to the prompt. */
export function stripLegacyContext(prompt: string): string {
  return String(prompt ?? '')
    .replace(/\s*\[(?:VERIFIED FOOTBALL MATCH DATA|FOOTBALL LOOKUP RESULT)[\s\S]*$/i, '')
    .replace(/\s*\[Attached files supplied by the user\][\s\S]*$/i, '')
    .trim();
}

/** Removes any internal block markers from text before it reaches a model or user. */
export function stripBlockMarkers(text: string): string {
  return String(text ?? '')
    .replace(/\s*\[\[MAX_PUBLIC_PROFILE:[^\]]*\]\]/g, '')
    .replace(/\s*\[\[MAX_PUBLIC_PROFILE:[\s\S]*$/g, '')
    .replace(/\s*\[(?:VERIFIED FOOTBALL MATCH DATA|FOOTBALL LOOKUP RESULT)[\s\S]*?\[END [^\]]*\]/gi, '')
    .trim();
}

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_resolve, reject) => { timer = setTimeout(() => reject(new Error('timeout')), ms); });
  return Promise.race([promise, timeout]).finally(() => { if (timer) clearTimeout(timer); });
}

/* ------------------------------ Football ------------------------------ */

const FOOTBALL_WORDS = /\b(?:score|scores|result|live|match|fixture|football|soccer|kick.?off|goals?|winning|won|lineup|line-up|playing|game)\b/i;
const LEAD_WORDS = new Set(['what', "what's", 'whats', 'is', 'are', 'the', 'current', 'latest', 'live', 'final', 'score', 'scores', 'result', 'results', 'of', 'for', 'between', 'in', 'match', 'game', 'fixture', 'show', 'me', 'tell', 'give', 'check', 'who', "who's", 'winning', 'won', 'how', 'did', 'do', 'does', 'playing', 'today', 'tonight', 'now', 'please', 'pls', 'can', 'you', 'see', 'get', 'hey', 'hi', 'and', 'a', 'an', 'to']);
const TRAILING = /\s+(?:(?:what|whats|what's|who|who's|how|is|are|did|when|where|please|pls)\b|(?:live\s+)?(?:score|result|results|match|game|fixture|status|update|goals?|now|today|tonight|yesterday|tomorrow|currently|right\s+now|so\s+far|kick.?off)\b).*$/i;

function cleanSide(value: string, side: 'home' | 'away'): string {
  let tokens = String(value || '').replace(/[?!.,;:]+$/g, '').trim().split(/\s+/).filter(Boolean);
  if (side === 'home') {
    while (tokens.length > 1 && LEAD_WORDS.has((tokens[0] ?? '').toLowerCase())) tokens = tokens.slice(1);
  }
  let joined = tokens.join(' ');
  if (side === 'away') joined = joined.replace(TRAILING, '');
  return joined.replace(/[?!.,;:]+$/g, '').replace(/\s+/g, ' ').trim();
}

export function detectFootballQuery(prompt: string): { home: string; away: string; explicit: boolean } | null {
  const raw = stripLegacyContext(prompt).replace(/\s+/g, ' ').trim();
  if (!raw || raw.length > 140) return null;
  let left = '';
  let right = '';
  const versus = raw.match(/^(.*?)\s+(?:vs?\.?|versus|against)\s+(.+)$/i);
  const between = raw.match(/\bbetween\s+(.+?)\s+and\s+(.+)$/i);
  if (versus) { left = versus[1] ?? ''; right = versus[2] ?? ''; }
  else if (between && FOOTBALL_WORDS.test(raw)) { left = between[1] ?? ''; right = between[2] ?? ''; }
  else return null;
  const home = cleanSide(left, 'home');
  const away = cleanSide(right, 'away');
  const valid = (name: string) => name.length >= 2 && name.length <= 40 && name.split(' ').length <= 5 && /\p{L}/u.test(name) && !/[@#/\\()[\]{}=<>]/.test(name);
  if (!valid(home) || !valid(away) || home.toLowerCase() === away.toLowerCase()) return null;
  return { home, away, explicit: FOOTBALL_WORDS.test(raw) };
}

function statusLabel(status: string): string {
  return ({ live: 'live', full_time: 'finished', upcoming: 'not started', postponed: 'postponed', cancelled: 'cancelled' } as Record<string, string>)[status] || 'unknown';
}

export function buildFootballContext(match: JsonRecord): string {
  const home = (match.home || {}) as JsonRecord;
  const away = (match.away || {}) as JsonRecord;
  const score = home.score == null || away.score == null ? 'not available' : home.score + '-' + away.score;
  const goals = Array.isArray(match.goals) ? (match.goals as JsonRecord[]).map(goal =>
    (goal.minute || 0) + (goal.extraMinute ? '+' + goal.extraMinute : '') + "' " + goal.player + ' (' + (goal.side === 'home' ? home.name : away.name) + ')').join('; ') : '';
  const minute = match.status === 'live' ? 'Minute: ' + (match.minuteDisplay || (Number(match.minute || 0) + (match.extraMinute ? '+' + match.extraMinute : '') + "'")) : '';
  return [
    'Verified match data for the fixture the user asked about. Use only these facts:',
    'Fixture: ' + home.name + ' vs ' + away.name,
    'Competition: ' + (match.league || 'unknown'),
    'Status: ' + statusLabel(String(match.status)),
    'Score: ' + score,
    minute,
    goals ? 'Scorers: ' + goals : 'No scorers recorded.',
    'The user already sees a scoreboard with these details. Answer their question directly in one to three short sentences. Do not restate the whole scoreboard. Never mention data providers, lookups, verification, cards or automatic refreshing, and do not invent statistics.'
  ].filter(Boolean).join('\n');
}

export function buildFootballOverviewContext(club: string, overview: FootballOverview): string {
  const line = (label: string, m: FootballOverview['lastResult']) => {
    if (!m) return '';
    const home = m.home as { name?: string; score?: number | null };
    const away = m.away as { name?: string; score?: number | null };
    const score = home.score == null || away.score == null ? 'vs' : home.score + '-' + away.score;
    return label + ': ' + home.name + ' ' + score + ' ' + away.name + (m.league ? ' (' + m.league + ')' : '');
  };
  return [
    'The user asked for the latest on ' + club + ' and already sees a scoreboard card with their last result and next fixture. Verified football data:',
    line('Last result', overview.lastResult), line('Next fixture', overview.nextFixture),
    'Write a short, useful briefing about what is happening with ' + club + ' right now: the biggest current story (including any off-field, legal or league news), transfer news and rumours, injuries and team news, and what the last result and next fixture mean. Use web search if you have it and name sources and how recent they are. If you cannot find reliable current news, say so plainly. Do not invent facts and do not just repeat the scoreboard.'
  ].filter(Boolean).join('\n');
}

async function resolveFootball(prompt: string): Promise<RichResolution | null> {
  const query = detectFootballQuery(prompt);
  if (!query) return null;
  try {
    const match = await withTimeout(getFootballMatch(query.home, query.away), 14000) as JsonRecord;
    const home = match?.home as JsonRecord | undefined;
    const away = match?.away as JsonRecord | undefined;
    if (!match || !match.id || !home?.name || !away?.name) throw new Error('no fixture');
    const goalless = match.status === 'live' && home.score === 0 && away.score === 0;
    return {
      blocks: [{ type: 'football', match }],
      context: buildFootballContext(match) + (goalless ? '\nThe match is live and goalless. If you have web search, use it for reliable current match reports before commenting on chances or momentum.' : ''),
      directText: '',
      ...(goalless ? { liveGoalless: { home: String(home.name), away: String(away.name) } } : {})
    };
  } catch (error) {
    logger.info({ code: (error as { code?: string })?.code, message: (error as Error)?.message, home: query.home, away: query.away }, 'Football fixture lookup returned no match');
    if (!query.explicit) return EMPTY;
    return {
      blocks: [],
      context: 'The user asked about a football fixture (' + query.home + ' vs ' + query.away + ') but no live, recent or upcoming fixture could be found. Say briefly that you could not find that fixture and suggest the full club names. Do not invent scores, minutes, scorers or dates.',
      directText: ''
    };
  }
}

/** Overview requests never fall through to the general web-search/model path. */
export async function resolveFootballOverview(prompt: string, timezone = 'UTC'): Promise<RichResolution | null> {
  const query = detectFootballOverview(prompt);
  if (!query) return null;
  const subject = query.club || query.league || 'this club';
  let overview: FootballOverview;
  try {
    overview = await withTimeout(getFootballOverview({ ...query, timezone }), 15000);
  } catch (error) {
    logger.info({ message: (error as Error)?.message }, 'Football overview unavailable');
    return { blocks: [], context: '', directText: 'Football updates are temporarily unavailable. Please try again shortly.' };
  }
  const hasData = Boolean(overview.lastResult || overview.nextFixture || overview.fixtures.length || overview.results.length || overview.table.length);
  if (!hasData) return { blocks: [], context: '', directText: 'No football data was found for ' + subject + ' right now.' };
  let directText = 'Here is the latest football data for ' + subject + '.';
  let newsFound = false;
  // News is optional. A search failure must never suppress the structured football data.
  if (query.news && query.club) {
    try {
      const news = await withTimeout(searchWeb(query.club + ' latest football club news', {
        maxResults: 3,
        responseInstruction: 'Return only recent, verified club news with source links. If no reliable news is found, return no news. Do not include scores or fixtures.'
      }), 4500);
      const text = String(news.text || '').trim();
      if (news.citations.length && text && !/quota|rate.limit|unable to (?:retrieve|search|access)|search (?:failed|unavailable)|provider error|try again|cannot (?:retrieve|search|access)/i.test(text)) {
        directText += '\n\n' + text.slice(0, 2500);
        newsFound = true;
      }
    } catch { /* News is optional; do not expose provider errors. */ }
  }
  // The user asked for news but the search gave nothing usable: let the model write the briefing
  // instead of showing only the scoreboard card.
  if (query.news && query.club && !newsFound) {
    return { blocks: [{ type: 'football_overview', overview }], context: buildFootballOverviewContext(query.club, overview), directText: '' };
  }
  return { blocks: [{ type: 'football_overview', overview }], context: '', directText };
}

/* ------------------------------- Images ------------------------------- */

export function toBlockImage(image: PublicImageResult): BlockImage | null {
  if (!/^https:\/\//i.test(image.thumbnailUrl || '')) return null;
  return {
    url: image.thumbnailUrl,
    sourceUrl: /^https?:\/\//i.test(image.sourceUrl || '') ? image.sourceUrl : '',
    title: String(image.title || '').slice(0, 140),
    credit: String(image.artist || '').slice(0, 120),
    license: String(image.license || '').slice(0, 60)
  };
}

async function safeImages(query: string, count: number, requireNameMatch: boolean): Promise<BlockImage[]> {
  try {
    const images = await withTimeout(searchAllPublicImages(query, count, requireNameMatch), 12000);
    return images.map(toBlockImage).filter((item): item is BlockImage => Boolean(item));
  } catch (error) {
    logger.info({ message: (error as Error)?.message, query }, 'Public image search returned nothing');
    return [];
  }
}

async function resolveImages(prompt: string): Promise<RichResolution | null> {
  if (isIdentityImageRequest(prompt)) return null;
  const query = getImageSearchQuery(prompt);
  if (!query) return null;
  const images = await safeImages(query, 5, false);
  if (!images.length) return EMPTY;
  return {
    blocks: [{ type: 'images', query, images }],
    context: 'The user is already looking at ' + images.length + ' image preview' + (images.length === 1 ? '' : 's') + ' of "' + query + '". Reply with at most one short sentence. Do not describe licences, links, downloads or how the images were found.',
    directText: ''
  };
}

/* ------------------------------- Profile ------------------------------ */

/**
 * Ambiguous Knowledge Graph matches may only be resolved by independent web evidence.
 * Require multiple source hosts and at least one concrete fact; a name-only search
 * result or a single-source biography is not enough to select one person.
 */
export function hasDisambiguatingWebEvidence(research: IdentityResearchResult | null): research is IdentityResearchResult {
  if (!research || research.confidence !== 'supported' || !research.summary || research.summary === NO_INFO_SUMMARY || !research.facts.length) return false;
  const hosts = new Set(research.sources.map(source => source.host.toLowerCase().replace(/^www\./, '')).filter(Boolean));
  return hosts.size >= 2;
}

export function buildProfileBlock(research: IdentityResearchResult, images: BlockImage[]): ProfileBlock | null {
  const hasEvidence = research.sources.length > 0 && (research.facts.length > 0 || (Boolean(research.summary) && research.summary !== NO_INFO_SUMMARY));
  if (!hasEvidence) return null;
  return {
    type: 'profile',
    name: research.displayName || research.subject,
    headline: research.headline,
    facts: research.facts.slice(0, 5),
    links: research.profiles.slice(0, 6).map(item => ({ platform: item.platform, title: item.title, url: item.url })),
    sources: research.sources.slice(0, 6).map(item => ({ title: item.title, url: item.url, host: item.host })),
    images: images.slice(0, 4)
  };
}

async function resolveProfile(prompt: string, onStatus?: (label: string) => void): Promise<RichResolution | null> {
  const subject = getIdentityResearchSubject(prompt);
  if (!subject) return null;
  onStatus?.('Checking the identity index, Google Knowledge Graph and public sources');
  const indexEntry = await findKnowledgeGraphIndexEntry(subject);
  const [aiResearch, images, knowledgeGraph] = await Promise.all([
    withTimeout(researchPublicIdentity(subject, indexEntry ?? undefined), 45000).catch((error: Error) => {
      logger.warn({ message: error.message, subject }, 'Public identity research was unavailable');
      return null;
    }),
    safeImages(subject, 4, true),
    withTimeout(searchKnowledgeGraph(subject, { maxResults: 5 }), 12000).catch((error: Error) => {
      logger.info({ message: error.message, subject }, 'Google Knowledge Graph lookup was unavailable');
      return null;
    })
  ]);

  const exactGraphMatches = knowledgeGraph?.entities.filter(entity => entity.exactNameMatch) ?? [];
  const graphAmbiguous = exactGraphMatches.length > 1;
  const graphEntity = knowledgeGraph ? selectExactKnowledgeGraphEntity(knowledgeGraph) : null;

  // Public-web research runs concurrently with Knowledge Graph, so it is already
  // available as the fast fallback when Google has no exact result or is unavailable.
  let research = aiResearch && buildProfileBlock(aiResearch, images) ? aiResearch : null;
  const webSourceCount = research?.sources.length ?? 0;
  if (graphAmbiguous && !hasDisambiguatingWebEvidence(research)) {
    logger.info({ subject, exactMatchCount: exactGraphMatches.length, webSourceCount }, 'Knowledge Graph matches remained ambiguous after public-web research');
    images.splice(0, images.length);
    return {
      blocks: [],
      context: 'Google Knowledge Graph returned multiple distinct Person entities with the exact name "' + subject + '", and the public web research did not find enough independent evidence to identify one confidently. Do not choose a portrait or combine biographies. Explain briefly that the identity is still ambiguous and ask the user for one distinguishing detail (for example profession, organisation, or location).',
      directText: ''
    };
  }
  if (graphAmbiguous && research) {
    logger.info({ subject, exactMatchCount: exactGraphMatches.length, webSourceHosts: [...new Set(research.sources.map(source => source.host))] }, 'Public-web evidence disambiguated Knowledge Graph matches');
  }
  if (!research && !graphAmbiguous) {
    research = await withTimeout(researchViaWikipedia(subject), 12000).catch((error: Error) => {
      logger.warn({ message: error.message, subject }, 'Wikipedia fallback was unavailable');
      return null;
    });
  }

  if (graphEntity) {
    const graphSourceUrl = graphEntity.detailedDescriptionUrl || graphEntity.url;
    const graphSource = graphSourceUrl ? {
      title: 'Google Knowledge Graph — ' + graphEntity.name,
      url: graphSourceUrl,
      host: new URL(graphSourceUrl).hostname.replace(/^www\./, '')
    } : null;
    const graphImage = graphEntity.imageUrl ? {
      url: graphEntity.imageUrl,
      sourceUrl: graphEntity.imageSourceUrl || graphSourceUrl || '',
      title: graphEntity.name,
      credit: 'Google Knowledge Graph',
      license: graphEntity.imageLicense || ''
    } : null;

    if (research) {
      research = {
        ...research,
        headline: research.headline || graphEntity.description || '',
        summary: research.summary && research.summary !== NO_INFO_SUMMARY
          ? research.summary
          : graphEntity.detailedDescription || graphEntity.description || research.summary,
        sources: graphSource && !research.sources.some(source => source.url === graphSource.url)
          ? [...research.sources, graphSource].slice(0, 10)
          : research.sources,
        ...(graphImage ? { image: {
          url: graphImage.url,
          originalUrl: graphImage.url,
          sourceUrl: graphImage.sourceUrl,
          title: graphImage.title,
          license: graphImage.license
        } } : {})
      };
    } else if (graphSource && (graphEntity.detailedDescription || graphEntity.description)) {
      research = {
        subject,
        displayName: graphEntity.name,
        headline: graphEntity.description || '',
        summary: graphEntity.detailedDescription || graphEntity.description || NO_INFO_SUMMARY,
        facts: [],
        profiles: [],
        sources: [graphSource],
        ...(graphImage ? { image: {
          url: graphImage.url,
          originalUrl: graphImage.url,
          sourceUrl: graphImage.sourceUrl,
          title: graphImage.title,
          license: graphImage.license
        } } : {}),
        confidence: 'limited'
      };
    }
    if (graphImage && !images.some(image => image.url === graphImage.url)) images.unshift(graphImage);
  }

  if (!research) return EMPTY;
  if (!images.length && research.image?.url) images.push({ url: research.image.url, sourceUrl: research.image.sourceUrl, title: research.image.title, credit: '', license: research.image.license } as BlockImage);
  const block = buildProfileBlock(research, images);
  if (!block) return EMPTY;
  return { blocks: [block], context: '', directText: research.summary };
}

/* ------------------------------ Resolver ------------------------------ */

export async function resolveRichBlocks(prompt: string, onStatus?: (label: string) => void, timezone = 'UTC'): Promise<RichResolution> {
  const clean = stripLegacyContext(prompt);
  if (!clean) return EMPTY;
  try {
    const overview = await resolveFootballOverview(clean, timezone);
    if (overview) return overview;
    const football = await resolveFootball(clean);
    if (football) return football;
    const profile = await resolveProfile(clean, onStatus);
    if (profile) return profile;
    return (await resolveImages(clean)) || EMPTY;
  } catch (error) {
    logger.warn({ message: (error as Error)?.message }, 'Rich block resolution failed');
    return EMPTY;
  }
}
