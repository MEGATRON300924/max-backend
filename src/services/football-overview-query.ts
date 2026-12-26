// Snapshot of MAX Chat onboarding club slugs and names. Keep in sync with
// js/max-personalisation-onboarding.js when the onboarding catalogue changes.
export const ONBOARDING_CLUBS: ReadonlyArray<readonly [string, string]> = [
  [
    "arsenal",
    "Arsenal"
  ],
  [
    "aston-villa",
    "Aston Villa"
  ],
  [
    "afc-bournemouth",
    "Bournemouth"
  ],
  [
    "brentford",
    "Brentford"
  ],
  [
    "brighton-and-hove-albion",
    "Brighton"
  ],
  [
    "chelsea",
    "Chelsea"
  ],
  [
    "crystal-palace",
    "Crystal Palace"
  ],
  [
    "everton",
    "Everton"
  ],
  [
    "fulham",
    "Fulham"
  ],
  [
    "leeds-united",
    "Leeds United"
  ],
  [
    "liverpool-fc",
    "Liverpool FC"
  ],
  [
    "manchester-city",
    "Manchester City"
  ],
  [
    "manchester-united",
    "Manchester United"
  ],
  [
    "newcastle-united",
    "Newcastle United"
  ],
  [
    "nottingham-forest",
    "Nottingham Forest"
  ],
  [
    "sunderland",
    "Sunderland"
  ],
  [
    "tottenham-hotspur",
    "Tottenham"
  ],
  [
    "aek-athens",
    "AEK Athens (ΑΕΚ Αθήνα)"
  ],
  [
    "atletico-madrid",
    "Atletico Madrid"
  ],
  [
    "bayern-munich",
    "Bayern Munich"
  ],
  [
    "borussia-dortmund",
    "Borussia Dortmund"
  ],
  [
    "club-brugge",
    "Club Brugge"
  ],
  [
    "como-1907",
    "Como 1907"
  ],
  [
    "fc-barcelona",
    "FC Barcelona"
  ],
  [
    "fc-porto",
    "FC Porto"
  ],
  [
    "fenerbahce",
    "Fenerbahçe"
  ],
  [
    "feyenoord",
    "Feyenoord"
  ],
  [
    "fk-bodo-glimt",
    "FK Bodø/Glimt"
  ],
  [
    "galatasaray",
    "Galatasaray"
  ],
  [
    "inter-milan",
    "Inter Milan"
  ],
  [
    "lask",
    "LASK"
  ],
  [
    "losc-lille",
    "LOSC Lille"
  ],
  [
    "napoli",
    "Napoli"
  ],
  [
    "paris-saint-germain-psg",
    "Paris Saint-Germain (PSG)"
  ],
  [
    "psv-eindhoven",
    "PSV Eindhoven"
  ],
  [
    "rb-leipzig",
    "RB Leipzig"
  ],
  [
    "rc-lens",
    "RC Lens"
  ],
  [
    "real-betis-balompie",
    "Real Betis Balompié"
  ],
  [
    "real-madrid",
    "Real Madrid"
  ],
  [
    "roma",
    "AS Roma"
  ],
  [
    "sabah-fk",
    "Sabah FK"
  ],
  [
    "shakhtar-donetsk",
    "Shakhtar Donetsk (Шахтар)"
  ],
  [
    "sk-slovan-bratislava",
    "ŠK Slovan Bratislava"
  ],
  [
    "slavia-praha",
    "Slavia Praha (Slavia Prague)"
  ],
  [
    "sporting-cp",
    "Sporting CP (Lisbon)"
  ],
  [
    "vfb-stuttgart",
    "VfB Stuttgart"
  ],
  [
    "viking-fk",
    "Viking FK"
  ],
  [
    "villarreal-cf",
    "Villarreal CF"
  ]
];
const aliases: Record<string, string> = {
  'man city': 'manchester-city', 'man utd': 'manchester-united', 'man united': 'manchester-united',
  'spurs': 'tottenham-hotspur', 'tottenham': 'tottenham-hotspur', 'barca': 'fc-barcelona',
  'psg': 'paris-saint-germain-psg', 'inter': 'inter-milan', 'bayern': 'bayern-munich',
  'newcastle': 'newcastle-united', 'liverpool fc': 'liverpool-fc'
};
const norm = (s: string) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
export type FootballOverviewQuery = { club?: string; league?: string; news: boolean };
const canonicalClubNames: Record<string, string> = {
  'afc-bournemouth': 'AFC Bournemouth',
  'brighton-and-hove-albion': 'Brighton & Hove Albion',
  'tottenham-hotspur': 'Tottenham Hotspur'
};
const leagues: Array<[string, RegExp]> = [
  ['Premier League', /\b(?:english )?premier league\b/i],
  ['UEFA Champions League', /\b(?:uefa )?champions league\b/i],
  ['La Liga', /\bla liga\b/i], ['Serie A', /\bserie a\b/i],
  ['Bundesliga', /\bbundesliga\b/i], ['Ligue 1', /\bligue 1\b/i]
];
export function detectFootballOverview(prompt: string): FootballOverviewQuery | null {
  const raw = String(prompt || '').trim();
  if (!raw || raw.length > 500 || !/\b(latest|news|results?|fixtures?|standings|table|position|next match|next game|schedule|scores?)\b/i.test(raw)) return null;
  // Preserve the existing head-to-head scoreboard route.
  if (/\b(?:vs\.?|versus|against)\b/i.test(raw)) return null;
  const text = ' ' + norm(raw) + ' ';
  const candidates = new Map<string, string>();
  for (const [slug, name] of ONBOARDING_CLUBS) {
    candidates.set(norm(slug), slug);
    candidates.set(norm(name), slug);
    candidates.set(norm(name.replace(/\s*\([^)]*\)/g, '')), slug);
  }
  for (const [alias, slug] of Object.entries(aliases)) candidates.set(norm(alias), slug);
  const match = [...candidates.entries()].filter(([key]) => key && text.includes(' ' + key + ' ')).sort((a,b) => b[0].length - a[0].length)[0];
  const league = leagues.find(([, pattern]) => pattern.test(raw))?.[0];
  if (!match && !league) return null;
  const club = match ? (canonicalClubNames[match[1]] || ONBOARDING_CLUBS.find(([slug]) => slug === match[1])?.[1].replace(/\s*\([^)]*\)/g, '')) : undefined;
  return { ...(club ? { club } : {}), ...(league ? { league } : {}), news: /\b(?:news|latest|updates?|happening|transfers?|rumou?rs?|injur(?:y|ies)|stories|story)\b/i.test(raw) && !/\b(?:results?|fixtures?|standings|table|scores?)\b/i.test(raw.replace(/latest (?:results?|fixtures?|scores?)/gi,'')) || /\bnews\b/i.test(raw) };
}
