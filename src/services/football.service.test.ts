import { beforeEach, describe, expect, it, vi } from 'vitest';

process.env.PITCHAPI_API_KEY = 'test-key';
process.env.FOOTBALL_DATA_PROVIDER = 'pitchapi';

type Call = string;
const calls: Call[] = [];
function respond(body: unknown, status = 200) {
  return Promise.resolve(new Response(JSON.stringify(status === 200 ? { data: body } : { error: body }), { status }));
}
const today = () => new Date().toISOString().slice(0, 10);
function installFetch(handler: (path: string) => Promise<Response>) {
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    const path = String(url).replace('https://api.pitchapi.dev/v1', '');
    calls.push(path);
    return handler(path);
  }));
}
const team = (id: string, name: string) => ({ id, name, image_url: 'https://img.example/' + id + '.png' });
function match(id: string, status: string) {
  return { id, status, time_utc: new Date().toISOString(), score_home: 1, score_away: 0, home_team: team('t1', 'Arsenal'), away_team: team('t2', 'Chelsea'), league: { name: 'Premier League' } };
}

describe('PitchAPI football lookup', () => {
  beforeEach(() => { calls.length = 0; vi.resetModules(); });

  it('resolves a live fixture by team names and credits own goals to the opposite side', async () => {
    installFetch(path => {
      if (path.startsWith('/date/')) return respond({ matches: path.includes(today()) ? [match('m_aaaaaa', 'started')] : [] });
      if (path === '/matches/m_aaaaaa/live') return respond({
        status: 'started', live: true, score_home: 2, score_away: 0, home_team: team('t1', 'Arsenal'), away_team: team('t2', 'Chelsea'),
        clock: { minute: 63, added: 0, display: "63'", period: '2H' },
        events: [
          { type: 'goal', minute: 12, player: { name: 'Saka' }, team_id: 't1' },
          { type: 'own_goal', minute: 40, player: { name: 'James' }, team_id: 't2' },
          { type: 'yellow_card', minute: 50, player: { name: 'X' }, team_id: 't1' }
        ]
      });
      return respond({ code: 'NOT_FOUND' }, 404);
    });
    const { getFootballMatch } = await import('./football.service.js');
    const result = await getFootballMatch('arsenal', 'chelsea') as any;
    expect(result.status).toBe('live');
    expect(result.home.score).toBe(2);
    expect(result.goals.map((goal: any) => goal.side)).toEqual(['home', 'home']);
    expect(result.goals[1].player).toContain('(OG)');
  });

  it('does not request live data for an upcoming fixture', async () => {
    installFetch(path => path.startsWith('/date/') ? respond({ matches: path.includes(today()) ? [match('m_bbbbbb', 'not_started')] : [] }) : respond({ code: 'NOT_FOUND' }, 404));
    const { getFootballMatch } = await import('./football.service.js');
    const result = await getFootballMatch('Arsenal', 'Chelsea') as any;
    expect(result.status).toBe('upcoming');
    expect(calls.some(path => path.endsWith('/live'))).toBe(false);
  });

  it('keeps a finished fixture available when the scorer feed fails', async () => {
    installFetch(path => path.startsWith('/date/') ? respond({ matches: path.includes(today()) ? [match('m_cccccc', 'finished')] : [] }) : respond({ code: 'X' }, 500));
    const { getFootballMatch } = await import('./football.service.js');
    const result = await getFootballMatch('Arsenal', 'Chelsea') as any;
    expect(result.status).toBe('full_time');
    expect(result.goals).toEqual([]);
  });

  it('reports a missing fixture with a typed error', async () => {
    installFetch(path => respond({ matches: [] }));
    const { getFootballMatch } = await import('./football.service.js');
    await expect(getFootballMatch('Arsenal', 'Chelsea')).rejects.toMatchObject({ code: 'FOOTBALL_MATCH_NOT_FOUND' });
  });

  it('looks up a fixture directly by PitchAPI id', async () => {
    installFetch(path => path === '/matches/m_dddddd' ? respond(match('m_dddddd', 'finished')) : respond({ code: 'X' }, 500));
    const { getFootballMatch } = await import('./football.service.js');
    const result = await getFootballMatch('Arsenal', 'Chelsea', 'm_dddddd') as any;
    expect(result.id).toBe('m_dddddd');
  });
});
