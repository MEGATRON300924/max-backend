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
function normalizeGoalEvents(events: JsonRecord[]) {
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
    detail: String(event.detail || 'Goal')
  })).sort((a, b) => a.minute - b.minute || (a.extraMinute || 0) - (b.extraMinute || 0));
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
    goals: normalizeGoalEvents(events).filter(event => event.teamId === Number(home.id) || event.teamId === Number(away.id)),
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

export async function getFootballMatch(homeName: string, awayName: string, fixtureId?: number) {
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
