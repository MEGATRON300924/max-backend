import { env } from '../config/env.js';
import { ApiError } from '../middleware/errors.js';

type JsonRecord = Record<string, any>;
type CacheEntry = { expiresAt: number; value: any };
const cache = new Map<string, CacheEntry>();
const LIVE_STATUSES = new Set(['1H', 'HT', '2H', 'ET', 'P', 'LIVE', 'BT', 'INT']);
const FINISHED_STATUSES = new Set(['FT', 'AET', 'PEN']);
const UPCOMING_STATUSES = new Set(['NS', 'TBD', 'PST']);
const TEAM_ALIASES: Record<string, string> = {
  'man city': 'Manchester City', 'man utd': 'Manchester United', 'man united': 'Manchester United',
  'spurs': 'Tottenham', 'wolves': 'Wolverhampton', 'brighton': 'Brighton',
  'newcastle': 'Newcastle', 'west ham': 'West Ham', 'nottingham forest': 'Nottingham Forest',
  'inter': 'Inter', 'inter milan': 'Inter', 'ac milan': 'Milan', 'atletico': 'Atletico Madrid',
  'psg': 'Paris Saint Germain', 'bayern': 'Bayern Munich', 'barca': 'Barcelona'
};

function cached<T>(key: string): T | undefined {
  const item = cache.get(key);
  if (!item) return undefined;
  if (item.expiresAt <= Date.now()) { cache.delete(key); return undefined; }
  return item.value as T;
}
function store<T>(key: string, value: T, ttlMs: number) {
  cache.set(key, { value, expiresAt: Date.now() + ttlMs });
  if (cache.size > 500) {
    const now = Date.now();
    for (const [entryKey, entry] of cache) if (entry.expiresAt <= now) cache.delete(entryKey);
    while (cache.size > 500) cache.delete(cache.keys().next().value as string);
  }
}
function normalizeName(value: string) {
  return value.toLowerCase().replace(/&/g, 'and').replace(/[^a-z0-9]+/g, ' ').trim().replace(/\s+/g, ' ');
}
function providerTeamQuery(value: string) {
  return TEAM_ALIASES[normalizeName(value)] || value.trim();
}
async function providerGet(path: string, params: Record<string, string | number>) {
  if (!env.API_FOOTBALL_KEY) {
    throw new ApiError(503, 'FOOTBALL_PROVIDER_NOT_CONFIGURED', 'Live football data is not configured. Add API_FOOTBALL_KEY to MAX Backend.');
  }
  const url = new URL('https://v3.football.api-sports.io/' + path.replace(/^\//, ''));
  for (const [key, value] of Object.entries(params)) url.searchParams.set(key, String(value));
  let response: Response;
  try {
    response = await fetch(url, {
      method: 'GET',
      headers: { 'x-apisports-key': env.API_FOOTBALL_KEY, Accept: 'application/json' },
      cache: 'no-store',
      signal: AbortSignal.timeout(12000)
    });
  } catch {
    throw new ApiError(502, 'FOOTBALL_PROVIDER_UNAVAILABLE', 'The live football data provider could not be reached.');
  }
  const payload = await response.json().catch(() => ({})) as JsonRecord;
  if (!response.ok || (payload.errors && typeof payload.errors === 'object' && Object.keys(payload.errors).length > 0)) {
    throw new ApiError(502, 'FOOTBALL_PROVIDER_ERROR', 'The live football data provider returned an error.');
  }
  return Array.isArray(payload.response) ? payload.response as JsonRecord[] : [];
}
async function resolveTeam(name: string) {
  const query = providerTeamQuery(name);
  const key = 'team:' + normalizeName(query);
  const existing = cached<JsonRecord>(key);
  if (existing) return existing;
  const results = await providerGet('teams', { search: query });
  const normalized = normalizeName(query);
  const candidates = results.filter(item => item.team && Number.isFinite(Number(item.team.id)));
  const chosen = candidates.find(item => normalizeName(String(item.team.name || '')) === normalized) ||
    candidates.find(item => normalizeName(String(item.team.name || '')).startsWith(normalized)) ||
    candidates.find(item => normalizedNameContains(normalizeName(String(item.team.name || '')), normalized));
  if (!chosen?.team) throw new ApiError(404, 'FOOTBALL_TEAM_NOT_FOUND', 'MAX could not identify one of the teams. Try using its full club name.');
  const team = { id: Number(chosen.team.id), name: String(chosen.team.name || name), logo: safeLogo(chosen.team.logo), code: String(chosen.team.code || '') };
  store(key, team, 24 * 60 * 60 * 1000);
  return team;
}
function normalizedNameContains(name: string, query: string) {
  return Boolean(query && (name.includes(query) || query.includes(name)));
}
function safeLogo(value: unknown) {
  const url = typeof value === 'string' ? value : '';
  return /^https:\/\//i.test(url) ? url : '';
}
function fixtureStatus(short: string) {
  if (LIVE_STATUSES.has(short)) return 'live';
  if (FINISHED_STATUSES.has(short)) return 'full_time';
  if (UPCOMING_STATUSES.has(short)) return short === 'PST' ? 'postponed' : 'upcoming';
  if (['CANC', 'ABD', 'AWD', 'WO'].includes(short)) return 'cancelled';
  return 'unknown';
}
function normalizeGoalEvents(events: JsonRecord[], homeId?: unknown, awayId?: unknown) {
  return events.filter(event => {
    const type = String(event.type || '').toLowerCase();
    const detail = String(event.detail || '').toLowerCase();
    return type === 'goal' && !detail.includes('missed');
  }).map(event => ({
    type: 'goal',
    minute: Number(event.time?.elapsed || 0),
    extraMinute: Number(event.time?.extra || 0) || null,
    player: String(event.player?.name || 'Unknown scorer'),
    assist: String(event.assist?.name || ''),
    teamId: Number(event.team?.id || 0),
    side: (Number(event.team?.id || 0) === Number(homeId) ? 'home' : Number(event.team?.id || 0) === Number(awayId) ? 'away' : '') as 'home' | 'away' | '',
    detail: String(event.detail || 'Goal')
  })).filter(event => event.side !== '').sort((a, b) => a.minute - b.minute || (a.extraMinute || 0) - (b.extraMinute || 0));
}
function normalizeFixture(fixture: JsonRecord, events: JsonRecord[]) {
  const short = String(fixture.fixture?.status?.short || '');
  const status = fixtureStatus(short);
  const kickoffAt = Number(fixture.fixture?.timestamp || 0) * 1000;
  const home = fixture.teams?.home || {};
  const away = fixture.teams?.away || {};
  return {
    id: Number(fixture.fixture?.id || 0),
    status,
    statusShort: short,
    statusLong: String(fixture.fixture?.status?.long || ''),
    minute: Number(fixture.fixture?.status?.elapsed || 0),
    extraMinute: Number(fixture.fixture?.status?.extra || 0) || null,
    kickoffAt,
    observedAt: Date.now(),
    league: String(fixture.league?.name || ''),
    round: String(fixture.league?.round || ''),
    venue: String(fixture.fixture?.venue?.name || ''),
    home: { id: Number(home.id || 0), name: String(home.name || 'Home'), logo: safeLogo(home.logo), score: fixture.goals?.home === null || fixture.goals?.home === undefined ? null : Number(fixture.goals.home) },
    away: { id: Number(away.id || 0), name: String(away.name || 'Away'), logo: safeLogo(away.logo), score: fixture.goals?.away === null || fixture.goals?.away === undefined ? null : Number(fixture.goals.away) },
    goals: normalizeGoalEvents(events, home.id, away.id),
    refreshAfterSeconds: status === 'live' ? 120 : 0
  };
}
function selectFixture(fixtures: JsonRecord[]) {
  const now = Math.floor(Date.now() / 1000);
  const live = fixtures.filter(item => LIVE_STATUSES.has(String(item.fixture?.status?.short || '')));
  if (live.length) return live.sort((a, b) => Number(a.fixture?.timestamp || 0) - Number(b.fixture?.timestamp || 0))[0];
  const upcoming = fixtures.filter(item => UPCOMING_STATUSES.has(String(item.fixture?.status?.short || '')) && Number(item.fixture?.timestamp || 0) >= now - 6 * 60 * 60);
  if (upcoming.length) return upcoming.sort((a, b) => Number(a.fixture.timestamp) - Number(b.fixture.timestamp))[0];
  const finished = fixtures.filter(item => FINISHED_STATUSES.has(String(item.fixture?.status?.short || '')));
  if (finished.length) return finished.sort((a, b) => Number(b.fixture?.timestamp || 0) - Number(a.fixture?.timestamp || 0))[0];
  return fixtures.sort((a, b) => Math.abs(Number(a.fixture?.timestamp || 0) - now) - Math.abs(Number(b.fixture?.timestamp || 0) - now))[0];
}

async function getApiFootballMatch(homeName: string, awayName: string, fixtureId?: number) {
  const homeQuery = providerTeamQuery(homeName);
  const awayQuery = providerTeamQuery(awayName);
  const key = fixtureId ? 'fixture:' + fixtureId : 'match:' + normalizeName(homeQuery) + ':' + normalizeName(awayQuery);
  const existing = cached<JsonRecord>(key);
  if (existing) return existing;
  let fixture: JsonRecord | undefined;
  if (fixtureId) {
    const exactFixture = await providerGet('fixtures', { id: fixtureId, timezone: 'UTC' });
    fixture = exactFixture.find(item => Number(item.fixture?.id) === fixtureId);
  } else {
    const [home, away] = await Promise.all([resolveTeam(homeQuery), resolveTeam(awayQuery)]);
    const liveFixtures = await providerGet('fixtures', { live: 'all', team: home.id, timezone: 'UTC' });
    fixture = liveFixtures.find(item =>
      (Number(item.teams?.home?.id) === home.id && Number(item.teams?.away?.id) === away.id) ||
      (Number(item.teams?.home?.id) === away.id && Number(item.teams?.away?.id) === home.id)
    );
    if (!fixture) {
      const fixtures = await providerGet('fixtures/headtohead', {
        h2h: home.id + '-' + away.id, last: 1, next: 1, timezone: 'UTC'
      });
      fixture = selectFixture(fixtures);
    }
  }
  if (!fixture) throw new ApiError(404, 'FOOTBALL_MATCH_NOT_FOUND', 'MAX could not find a recent, live or upcoming fixture between those teams.');
  const status = fixtureStatus(String(fixture.fixture?.status?.short || ''));
  let events: JsonRecord[] = [];
  if (status === 'live' || status === 'full_time') {
    const resolvedFixtureId = Number(fixture.fixture?.id || 0);
    const eventKey = 'events:' + resolvedFixtureId;
    const cachedEvents = status === 'full_time' ? undefined : cached<JsonRecord[]>(eventKey);
    events = cachedEvents ?? [];
    if (cachedEvents === undefined) {
      try {
        events = await providerGet('fixtures/events', { fixture: resolvedFixtureId });
        store(eventKey, events, status === 'live' ? 5 * 60_000 : 24 * 60 * 60 * 1000);
      } catch {
        // Keep the verified score card available if the optional event feed is temporarily unavailable.
        events = [];
        store(eventKey, events, 60_000);
      }
    }
  }
  const match = normalizeFixture(fixture, events);
  const ttl = match.status === 'live' ? 115_000 : match.status === 'upcoming' ? 5 * 60_000 : 24 * 60 * 60_000;
  store(key, match, ttl);
  return match;
}

type PitchTeam = { id?: string; name?: string; image_url?: string | null };
type PitchMatch = { id: string; status?: string | null; time_utc?: string | null; score_home?: number | null; score_away?: number | null; home_team: PitchTeam; away_team: PitchTeam; league?: { name?: string } | null; round_name?: string | null; stadium?: string | null };
type PitchLive = { status: 'not_started' | 'started' | 'finished'; live: boolean; score_home: number | null; score_away: number | null; home_team: PitchTeam; away_team: PitchTeam; clock?: { minute?: number; added?: number; display?: string; period?: string } | null; events?: Array<{ type?: string; minute?: number; added?: number; player?: { name?: string }; assist?: { name?: string }; team_id?: string }>; stats?: Array<{ key?: string; title?: string; home?: string; away?: string; group?: string }>; fetched_at?: string | null; age_seconds?: number | null; stale?: boolean };

function pitchNormalize(value: string) {
  return normalizeName(value).replace(/\bfc\b|\bcf\b|\bafc\b/g, '').replace(/\s+/g, ' ').trim();
}
function pitchTeamMatches(actual: string, requested: string) {
  const a = pitchNormalize(actual);
  const r = pitchNormalize(providerTeamQuery(requested));
  return a === r || (r.length >= 4 && a.includes(r)) || (a.length >= 4 && r.includes(a));
}
function utcDateOffset(offset: number) {
  return new Date(Date.now() + offset * 86400000).toISOString().slice(0, 10);
}
function configuredPitchApiKey() { return env.PITCHAPI_API_KEY || env.PITCH_API_KEY; }
async function pitchGet<T>(path: string): Promise<T> {
  const apiKey = configuredPitchApiKey();
  if (!apiKey) throw new ApiError(503, 'FOOTBALL_PROVIDER_NOT_CONFIGURED', 'Add PITCH_API_KEY or PITCHAPI_API_KEY to MAX Backend.');
  let response: Response;
  try {
    response = await fetch('https://api.pitchapi.dev/v1' + path, { method: 'GET', headers: { 'X-API-KEY': apiKey, Accept: 'application/json' }, cache: 'no-store', signal: AbortSignal.timeout(12000) });
  } catch {
    throw new ApiError(502, 'FOOTBALL_PROVIDER_UNAVAILABLE', 'PitchAPI could not be reached.');
  }
  const payload = await response.json().catch(() => ({})) as JsonRecord;
  if (!response.ok || payload.error) {
    const providerCode = String(payload.error?.code || '');
    if (response.status === 404 && providerCode === 'ANALYTICS_UNAVAILABLE') {
      throw new ApiError(404, 'FOOTBALL_ANALYTICS_UNAVAILABLE', 'PitchAPI has this match, but its event feed has not been rated for advanced analytics yet.');
    }
    if (response.status === 404) throw new ApiError(404, 'FOOTBALL_MATCH_NOT_FOUND', 'MAX could not find that fixture.');
    if (response.status === 429) throw new ApiError(503, 'FOOTBALL_PROVIDER_RATE_LIMITED', 'PitchAPI request limit reached. Please retry shortly.');
    if (response.status === 401) throw new ApiError(503, 'FOOTBALL_PROVIDER_AUTH_FAILED', 'PitchAPI rejected the configured API key.');
    if (response.status === 403 && providerCode === 'PLAN_UPGRADE_REQUIRED') {
      throw new ApiError(403, 'FOOTBALL_PROVIDER_PLAN_REQUIRED', 'PitchAPI requires a plan upgrade for this data.');
    }
    throw new ApiError(502, 'FOOTBALL_PROVIDER_ERROR', 'PitchAPI returned an error while retrieving match data.');
  }
  return payload.data as T;
}
async function pitchDateMatches(date: string) {
  const key = 'pitch:date:' + date;
  const existing = cached<PitchMatch[]>(key);
  if (existing) return existing;
  const result = await pitchGet<{ matches: PitchMatch[] }>('/date/' + date + '?status=all');
  const matches = Array.isArray(result?.matches) ? result.matches : [];
  store(key, matches, 10 * 60_000);
  return matches;
}
function pitchStatus(status: string | null | undefined): 'live' | 'full_time' | 'upcoming' | 'postponed' | 'cancelled' | 'unknown' {
  const value = String(status || '').toLowerCase();
  if (value === 'started' || value === 'live') return 'live';
  if (value === 'finished' || value === 'ft') return 'full_time';
  if (value === 'not_started' || value === 'scheduled' || value === 'upcoming') return 'upcoming';
  if (value.includes('postpon')) return 'postponed';
  if (value.includes('cancel') || value.includes('abandon')) return 'cancelled';
  return 'unknown';
}
function normalizePitchMatch(match: PitchMatch, live?: PitchLive) {
  const home = live?.home_team || match.home_team || {};
  const away = live?.away_team || match.away_team || {};
  const status = pitchStatus(live?.status || match.status);
  const homeId = String(home.id || match.home_team?.id || '');
  const awayId = String(away.id || match.away_team?.id || '');
  const events = (live?.events || []).filter(event => ['goal', 'own_goal', 'penalty'].includes(String(event.type || '').toLowerCase())).map(event => {
    const type = String(event.type || '').toLowerCase();
    const teamId = String(event.team_id || '');
    const ownGoal = type === 'own_goal';
    const scoringId = ownGoal ? (teamId === homeId ? awayId : homeId) : teamId;
    return {
      type: 'goal', minute: Number(event.minute || 0), extraMinute: Number(event.added || 0) || null,
      player: String(event.player?.name || 'Unknown scorer') + (ownGoal ? ' (OG)' : ''), assist: String(event.assist?.name || ''),
      teamId: scoringId, side: (scoringId === homeId ? 'home' : scoringId === awayId ? 'away' : '') as 'home' | 'away' | '', detail: type
    };
  }).filter(event => event.side !== '').sort((a, b) => a.minute - b.minute || (a.extraMinute || 0) - (b.extraMinute || 0));
  const kickoffAt = match.time_utc ? Date.parse(match.time_utc) : 0;
  return {
    id: match.id, status, statusShort: String(live?.clock?.period || match.status || ''),
    statusLong: String(match.status || ''), minute: Number(live?.clock?.minute || 0),
    extraMinute: Number(live?.clock?.added || 0) || null, minuteDisplay: live?.clock?.display || '',
    kickoffAt: Number.isFinite(kickoffAt) ? kickoffAt : 0,
    observedAt: live?.fetched_at ? Date.parse(live.fetched_at) : Date.now(),
    dataAgeSeconds: live?.age_seconds ?? null, dataStale: Boolean(live?.stale),
    league: String(match.league?.name || ''), round: String(match.round_name || ''),
    venue: String(match.stadium || ''),
    home: { id: String(home.id || match.home_team?.id || ''), name: String(home.name || match.home_team?.name || 'Home'), logo: safeLogo(home.image_url || match.home_team?.image_url), score: live?.score_home ?? match.score_home ?? null },
    away: { id: String(away.id || match.away_team?.id || ''), name: String(away.name || match.away_team?.name || 'Away'), logo: safeLogo(away.image_url || match.away_team?.image_url), score: live?.score_away ?? match.score_away ?? null },
    goals: events, stats: (live?.stats || []).map(stat => ({ key: String(stat.key || ''), title: String(stat.title || ''), home: String(stat.home ?? ''), away: String(stat.away ?? ''), group: String(stat.group || '') })),
    refreshAfterSeconds: status === 'live' ? 30 : 0, source: 'pitchapi'
  };
}
async function getPitchApiMatch(homeName: string, awayName: string, fixtureId?: string | number) {
  const cacheKey = fixtureId ? 'pitch:match:' + String(fixtureId) : 'pitch:query:' + pitchNormalize(homeName) + ':' + pitchNormalize(awayName);
  const existing = cached<JsonRecord>(cacheKey);
  if (existing) return existing;
  let match: PitchMatch | undefined;
  if (fixtureId) {
    const id = String(fixtureId);
    if (!/^m_[A-Za-z0-9]{6}$/.test(id)) throw new ApiError(400, 'FOOTBALL_FIXTURE_ID_INVALID', 'The PitchAPI fixture ID is invalid.');
    match = await pitchGet<PitchMatch>('/matches/' + encodeURIComponent(id));
  } else {
    // PitchAPI has no team-name search endpoint; resolve a fixture from a bounded date catalogue.
    const offsets = [-3, -2, -1, 0, 1, 2, 3, 4, 5, 6, 7];
    const dateResults = await Promise.all(offsets.map(offset => pitchDateMatches(utcDateOffset(offset))));
    const candidates = dateResults.flat();
    const matching = candidates.filter(item => pitchTeamMatches(item.home_team?.name || '', homeName) && pitchTeamMatches(item.away_team?.name || '', awayName));
    if (!matching.length) throw new ApiError(404, 'FOOTBALL_MATCH_NOT_FOUND', 'PitchAPI has no matching fixture in its recent/upcoming date window. Try full club names or retry closer to kickoff.');
    const now = Date.now();
    matching.sort((a, b) => {
      const priority = (status: string) => status === 'live' ? 0 : status === 'upcoming' ? 1 : status === 'full_time' ? 2 : 3;
      const p = priority(pitchStatus(a.status)) - priority(pitchStatus(b.status));
      if (p) return p;
      return Math.abs(Date.parse(a.time_utc || '') - now) - Math.abs(Date.parse(b.time_utc || '') - now);
    });
    match = matching[0];
  }
  if (!match?.id) throw new ApiError(404, 'FOOTBALL_MATCH_NOT_FOUND', 'PitchAPI did not return a matching fixture.');
  let live: PitchLive | undefined;
  const baseStatus = pitchStatus(match.status);
  if (baseStatus === 'live' || baseStatus === 'full_time' || baseStatus === 'unknown') {
    try { live = await pitchGet<PitchLive>('/matches/' + encodeURIComponent(match.id) + '/live'); }
    catch (error) { if (baseStatus === 'live') throw error; }
  }
  const normalized = normalizePitchMatch(match, live);
  store(cacheKey, normalized, normalized.status === 'live' ? 25_000 : normalized.status === 'upcoming' ? 5 * 60_000 : 60 * 60_000);
  return normalized;
}
export async function getFootballPassNetwork(fixtureId: string) {
  if (!/^m_[A-Za-z0-9]{6}$/.test(fixtureId)) {
    throw new ApiError(400, 'FOOTBALL_FIXTURE_ID_INVALID', 'The PitchAPI fixture ID is invalid.');
  }
  const provider = env.FOOTBALL_DATA_PROVIDER || (configuredPitchApiKey() ? 'pitchapi' : 'api-football');
  if (provider !== 'pitchapi') {
    throw new ApiError(501, 'FOOTBALL_PASS_NETWORK_UNAVAILABLE', 'Pass-network analytics are currently available through the PitchAPI provider.');
  }
  const key = 'pitch:network:' + fixtureId;
  const existing = cached<JsonRecord>(key);
  if (existing) return existing;
  const network = await pitchGet<JsonRecord>('/matches/' + encodeURIComponent(fixtureId) + '/advanced/network');
  store(key, network, 15 * 60_000);
  return network;
}

export async function getFootballMatch(homeName: string, awayName: string, fixtureId?: string | number) {
  const provider = env.FOOTBALL_DATA_PROVIDER || (configuredPitchApiKey() ? 'pitchapi' : 'api-football');
  if (provider === 'pitchapi') return getPitchApiMatch(homeName, awayName, fixtureId);
  const numericFixtureId = typeof fixtureId === 'number' ? fixtureId : fixtureId ? Number(fixtureId) : undefined;
  return getApiFootballMatch(homeName, awayName, numericFixtureId);
}


// Overview requests are resolved from the football feed, independently of web search.
export type FootballOverview = {
  subject: string;
  lastResult: ReturnType<typeof normalizePitchMatch> | null;
  nextFixture: ReturnType<typeof normalizePitchMatch> | null;
  fixtures: ReturnType<typeof normalizePitchMatch>[];
  results: ReturnType<typeof normalizePitchMatch>[];
  table: Array<{ rank: number; team: string; points: number }>;
};

export function footballWeekBounds(timezone: string, now = new Date()): { start: string; end: string } {
  let parts: Intl.DateTimeFormatPart[];
  try {
    parts = new Intl.DateTimeFormat('en-CA', { timeZone: timezone || 'UTC', year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(now);
  } catch {
    parts = new Intl.DateTimeFormat('en-CA', { timeZone: 'UTC', year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(now);
  }
  const part = (type: string) => Number(parts.find(p => p.type === type)?.value);
  const date = new Date(Date.UTC(part('year'), part('month') - 1, part('day')));
  date.setUTCDate(date.getUTCDate() - (date.getUTCDay() + 6) % 7);
  const start = date.toISOString().slice(0, 10);
  date.setUTCDate(date.getUTCDate() + 7);
  return { start, end: date.toISOString().slice(0, 10) };
}

function localDate(timestamp: number, timezone: string): string {
  try {
    const parts = new Intl.DateTimeFormat('en-CA', { timeZone: timezone || 'UTC', year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(new Date(timestamp));
    const part = (type: string) => parts.find(p => p.type === type)?.value || '';
    return [part('year'), part('month'), part('day')].join('-');
  } catch { return new Date(timestamp).toISOString().slice(0, 10); }
}

type PitchLeague = { id: string; name: string; country?: string | { name?: string } };
async function pitchLeagueMatches(name: string): Promise<PitchMatch[]> {
  const key = 'pitch:league-matches:' + name;
  const existing = cached<PitchMatch[]>(key);
  if (existing) return existing;
  const catalogue = await pitchGet<{ leagues: PitchLeague[] } | PitchLeague[]>('/leagues');
  const leagues = Array.isArray(catalogue) ? catalogue : catalogue?.leagues || [];
  const league = leagues.find(item => {
    const country = typeof item.country === 'string' ? item.country : item.country?.name;
    return normalizeName(item.name) === normalizeName(name) &&
      (name !== 'Premier League' || /england|english/i.test(country || ''));
  });
  if (!league?.id || !/^l_[A-Za-z0-9]{6}$/.test(league.id)) return [];
  const data = await pitchGet<{ matches: PitchMatch[] }>('/leagues/' + encodeURIComponent(league.id) + '/matches?status=all');
  const matches = Array.isArray(data?.matches) ? data.matches : [];
  store(key, matches, 5 * 60_000);
  return matches;
}

export function summarizeFootballMatches(matches: ReturnType<typeof normalizePitchMatch>[], subject: string, timezone: string): FootballOverview {
  const now = Date.now();
  const week = footballWeekBounds(timezone);
  const sorted = matches.filter(m => m.id && m.kickoffAt > 0).sort((a, b) => a.kickoffAt - b.kickoffAt);
  const played = sorted.filter(m => m.status === 'full_time' && m.kickoffAt <= now);
  const upcoming = sorted.filter(m => m.status === 'upcoming' && m.kickoffAt >= now);
  const inWeek = (m: typeof sorted[number]) => {
    const day = localDate(m.kickoffAt, timezone);
    return day >= week.start && day < week.end;
  };
  return {
    subject, lastResult: played.at(-1) || null, nextFixture: upcoming[0] || null,
    fixtures: sorted.filter(m => (m.status === 'upcoming' || m.status === 'live') && inWeek(m)),
    results: played.filter(inWeek).length ? played.filter(inWeek).reverse() : played.slice(-5).reverse(), table: []
  };
}

export async function getFootballOverview(input: { club?: string; league?: string; timezone?: string }): Promise<FootballOverview> {
  const timezone = input.timezone || 'UTC';
  const subject = input.club || input.league || '';
  const provider = env.FOOTBALL_DATA_PROVIDER || (configuredPitchApiKey() ? 'pitchapi' : 'api-football');
  let matches: ReturnType<typeof normalizePitchMatch>[] = [];
  let table: FootballOverview['table'] = [];
  if (provider === 'pitchapi') {
    if (input.club) {
      // The date catalogue includes domestic cups and continental matches as well as league games.
      // Bounded window; never infer a fixture outside the provider's returned data.
      const offsets = Array.from({ length: 29 }, (_, i) => i - 14);
      const days: PitchMatch[][] = [];
      const batch = await Promise.allSettled(offsets.map(offset => pitchDateMatches(utcDateOffset(offset))));
      for (const result of batch) if (result.status === 'fulfilled') days.push(result.value);
      if (!days.length) throw new Error('Football feed unavailable');
      const seen = new Set<string>();
      matches = days.flat().filter(m => {
        if (!m.id || seen.has(m.id)) return false;
        seen.add(m.id);
        return pitchTeamMatches(m.home_team?.name || '', input.club!) || pitchTeamMatches(m.away_team?.name || '', input.club!);
      }).map(m => normalizePitchMatch(m));
    } else if (input.league) {
      matches = (await pitchLeagueMatches(input.league)).map(m => normalizePitchMatch(m));
    }
    // PitchAPI's documented league endpoint does not provide standings.
  } else {
    const team = input.club ? await resolveTeam(input.club) : null;
    let leagueId: number | undefined;
    let season: number | undefined;
    if (input.league || team) {
      const leagueName = input.league || 'Premier League';
      const leagues = await providerGet('leagues', { search: leagueName, ...(leagueName === 'Premier League' ? { country: 'England' } : {}) });
      const league = leagues.find(l => normalizeName(String(l.league?.name || '')) === normalizeName(leagueName));
      leagueId = Number(league?.league?.id) || undefined;
      const current = Array.isArray(league?.seasons) ? league.seasons.find((s: JsonRecord) => s.current) : undefined;
      season = Number(current?.year) || undefined;
    }
    if (team) {
      const [last, next] = await Promise.all([
        providerGet('fixtures', { team: team.id, last: 1, timezone: 'UTC' }),
        providerGet('fixtures', { team: team.id, next: 1, timezone: 'UTC' })
      ]);
      matches = [...last, ...next].map(m => normalizeFixture(m, [])) as unknown as typeof matches;
    } else if (leagueId && season) {
      const week = footballWeekBounds(timezone);
      const fixtures = await providerGet('fixtures', { league: leagueId, season, from: week.start, to: week.end, timezone: 'UTC' });
      matches = fixtures.map(m => normalizeFixture(m, [])) as unknown as typeof matches;
    }
    if (leagueId && season) {
      try {
        const standings = await providerGet('standings', { league: leagueId, season });
        const rows = standings[0]?.league?.standings?.[0];
        if (Array.isArray(rows)) table = rows.filter((r: JsonRecord) => !team || Number(r.team?.id) === team.id)
          .filter((r: JsonRecord) => typeof r.rank === 'number' && typeof r.points === 'number' && r.team?.name)
          .map((r: JsonRecord) => ({ rank: r.rank, team: String(r.team.name), points: r.points }));
      } catch { /* Standings are optional; keep fixtures. */ }
    }
  }
  const overview = summarizeFootballMatches(matches, subject, timezone);
  overview.table = table;
  if (input.club) { overview.fixtures = []; overview.results = []; }
  return overview;
}
