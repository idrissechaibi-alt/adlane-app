// Données live MULTI-SOURCES gratuites : LiveScore, FotMob, 365Scores, ESPN,
// TheSportsDB et AllSportsApi (clé). Toutes répondent sans blocage d'IP.
// Principe : une source qui n'a pas une statistique (1ère mi-temps, corners,
// cartons, score à la pause…) est complétée par la suivante, match par match.
// Sert au pipe fictif ET de secours au pipe réel quand API-Football n'a plus
// de requêtes. Les matchs sont rapprochés entre sources par noms d'équipe.

import AsyncStorage from '../../core/kvStore';
import { getAPIConfig } from '../multiAPIManager';
import { namesLikelyMatch, normalizeTeamName } from '../../core/teamNameMatch';
import { isRunningOnServer } from '../../core/serverMode';
import {
  SofaEvent,
  SofaPeriodStats,
  SofaStats,
  fetchLiveScoreDate,
  fetchLiveScoreEvent,
  fetchLiveScoreLive,
  fetchLiveScoreStats,
  fetchSofaEvent,
  fetchSofaOnlyLive,
  fetchSofaOnlyScheduled,
  fetchSofaStats,
} from './sofaScore';

export type HubProviderName = 'LiveScore' | 'FotMob' | '365Scores' | 'ESPN' | 'TheSportsDB' | 'AllSportsApi' | 'SofaScore' | 'MatchEnDirect';

export interface HubMatch extends SofaEvent {
  provider: HubProviderName;
  /** Identifiant du match chez ce fournisseur. */
  ref: string;
  /** false = le fournisseur ne publie pas le score à la pause dans sa liste. */
  hasHalfTime: boolean;
}

interface HubDetail {
  stats: SofaStats;
  /** Score à la pause, quand le fournisseur le donne dans le détail. */
  ht?: [number, number];
  /** Arbitre désigné et ses stats de carrière (FotMob), dès qu'il est connu (souvent 1-2 jours avant). */
  referee?: RefereeInfo | null;
}

export interface RefereeInfo {
  id: number | null;
  name: string;
  country: string | null;
  /** Matchs arbitrés connus de FotMob. */
  matches: number | null;
  yellowPerMatch: number | null;
  /** Moyenne de la compétition pour le même indicateur. */
  leagueYellowAvg: number | null;
  foulsPerMatch: number | null;
  leagueFoulsAvg: number | null;
  reds: number | null;
  penalties: number | null;
}

function fotMobReferee(r: any): RefereeInfo | null {
  if (!r?.text) return null;
  const stat = (type: string) => (r.stats ?? []).find((x: any) => x?.type === type);
  const val = (type: string) => (stat(type)?.value != null ? num(stat(type).value) : null);
  const avg = (type: string) => (stat(type)?.average != null ? num(stat(type).average) : null);
  return {
    id: r.id != null ? Number(r.id) : null,
    name: String(r.text),
    country: r.country ?? null,
    matches: val('matches'),
    yellowPerMatch: val('yellowCards'),
    leagueYellowAvg: avg('yellowCards'),
    foulsPerMatch: val('fouls'),
    leagueFoulsAvg: avg('fouls'),
    reds: val('redCards'),
    penalties: val('penalties'),
  };
}

interface Provider {
  name: HubProviderName;
  live(): Promise<HubMatch[]>;
  byDate(dateKey: string): Promise<HubMatch[]>;
  /** Délai minimal entre deux interrogations (sources à quota serré). */
  minTtlMs?: number;
  detail?(match: HubMatch): Promise<HubDetail>;
}

const UA = 'Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Mobile Safari/537.36';

async function getJson(url: string, timeoutMs = 15_000): Promise<any> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(url, { headers: { 'User-Agent': UA, Accept: 'application/json' }, signal: controller.signal });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return await response.json();
  } finally {
    clearTimeout(timer);
  }
}

const num = (v: unknown): number => {
  const n = parseFloat(String(v ?? '').replace('%', ''));
  return Number.isFinite(n) ? n : 0;
};

function utcDay(offsetDays = 0): string {
  return new Date(Date.now() + offsetDays * 86_400_000).toISOString().slice(0, 10);
}

/** "57'" → 57, "45+2'" → 47, "90'+5'" → 95. */
function parseMinute(text: unknown): number | null {
  const m = /(\d+)\s*'?\s*(?:\+\s*(\d+))?/.exec(String(text ?? ''));
  return m ? Number(m[1]) + Number(m[2] ?? 0) : null;
}

function buildPeriod(p: {
  cornersHome: number; cornersAway: number; cardsHome: number; cardsAway: number;
  foulsHome?: number; foulsAway?: number; onTargetHome?: number; onTargetAway?: number;
  shotsHome?: number; shotsAway?: number; possessionHome?: number; redCards?: number;
  xgHome?: number; xgAway?: number; bigChancesHome?: number; bigChancesAway?: number;
  advanced?: Partial<SofaPeriodStats>;
}): SofaPeriodStats | null {
  const total = p.cornersHome + p.cornersAway + p.cardsHome + p.cardsAway + (p.foulsHome ?? 0) + (p.foulsAway ?? 0) + (p.onTargetHome ?? 0) + (p.onTargetAway ?? 0);
  if (total === 0) return null; // pas de statistiques publiées : jamais de faux zéro
  return {
    corners: p.cornersHome + p.cornersAway,
    cards: p.cardsHome + p.cardsAway,
    fouls: (p.foulsHome ?? 0) + (p.foulsAway ?? 0),
    shotsOnTargetHome: p.onTargetHome ?? 0,
    shotsOnTargetAway: p.onTargetAway ?? 0,
    shotsTotalHome: p.shotsHome ?? 0,
    shotsTotalAway: p.shotsAway ?? 0,
    cornersHome: p.cornersHome,
    cornersAway: p.cornersAway,
    cardsHome: p.cardsHome,
    cardsAway: p.cardsAway,
    foulsHome: p.foulsHome ?? 0,
    foulsAway: p.foulsAway ?? 0,
    possessionHome: p.possessionHome,
    redCards: p.redCards,
    xgHome: p.xgHome,
    xgAway: p.xgAway,
    bigChancesHome: p.bigChancesHome,
    bigChancesAway: p.bigChancesAway,
    ...(p.advanced ?? {}),
  };
}

// ---------------------------------------------------------------- LiveScore

const liveScore: Provider = {
  name: 'LiveScore',
  async live() {
    return (await fetchLiveScoreLive()).map((e) => ({ ...e, provider: 'LiveScore', ref: String(-e.eventId), hasHalfTime: true }));
  },
  async byDate(dateKey) {
    return (await fetchLiveScoreDate(dateKey)).map((e) => ({ ...e, provider: 'LiveScore', ref: String(-e.eventId), hasHalfTime: true }));
  },
  async detail(match) {
    const eid = Number(match.ref);
    const [stats, event] = await Promise.all([fetchLiveScoreStats(eid), fetchLiveScoreEvent(eid).catch(() => null)]);
    return { stats, ht: event && event.statusShort !== '1H' ? [event.homeGoalsHT, event.awayGoalsHT] : undefined };
  },
};

// ---------------------------------------------------------------- FotMob

function mapFotMob(m: any, league: any): HubMatch | null {
  const homeTeam = m?.home?.longName || m?.home?.name;
  const awayTeam = m?.away?.longName || m?.away?.name;
  if (!m?.id || !homeTeam || !awayTeam) return null;
  const st = m.status ?? {};
  let statusShort = 'NS';
  let minute = 0;
  const reason = String(st.reason?.short ?? '');
  const liveShort = String(st.liveTime?.short ?? '');
  if (st.cancelled || st.awarded) statusShort = 'OTHER';
  else if (st.finished) {
    statusShort = /pen|aet|ET/i.test(reason) ? 'FT' : 'FT';
    minute = 90;
  } else if (st.started) {
    if (reason === 'HT' || liveShort === 'HT') {
      statusShort = 'HT';
      minute = 45;
    } else {
      minute = parseMinute(liveShort) ?? 0;
      statusShort = st.halfs?.secondHalfStarted ? '2H' : '1H';
      if (minute > 95) statusShort = 'OTHER'; // prolongation
    }
  }
  return {
    eventId: 0,
    provider: 'FotMob',
    ref: String(m.id),
    homeTeam,
    awayTeam,
    league: league?.name || 'Compétition inconnue',
    country: league?.ccode || '',
    statusShort,
    minute,
    homeGoals: num(m.home?.score),
    awayGoals: num(m.away?.score),
    homeGoalsHT: 0,
    awayGoalsHT: 0,
    hasHalfTime: false,
    startTimestamp: Date.parse(st.utcTime ?? '') / 1000 || 0,
  };
}

async function fotMobDate(dateKey: string): Promise<HubMatch[]> {
  const data = await getJson(`https://www.fotmob.com/api/data/matches?date=${dateKey.replace(/-/g, '')}&timezone=UTC`);
  const out: HubMatch[] = [];
  for (const league of data?.leagues ?? []) {
    for (const m of league.matches ?? []) {
      const mapped = mapFotMob(m, league);
      if (mapped) out.push(mapped);
    }
  }
  return out;
}

function fotMobPeriod(period: any): SofaPeriodStats | null {
  const values = new Map<string, [number, number]>();
  const rawValues = new Map<string, [unknown, unknown]>();
  for (const group of period?.stats ?? []) {
    for (const s of group.stats ?? []) {
      if (Array.isArray(s.stats) && s.stats.length === 2 && !values.has(s.key)) {
        values.set(s.key, [num(s.stats[0]), num(s.stats[1])]);
        rawValues.set(s.key, [s.stats[0], s.stats[1]]);
      }
    }
  }
  if (values.size === 0) return null;
  const v = (k: string) => values.get(k) ?? [0, 0];
  const pair = (k: string): [number, number] | undefined => (values.has(k) ? v(k) : undefined);
  // « 4 (14%) » centres réussis → centres tentés ≈ 4 / 14 %.
  const attempted = (k: string): [number, number] | undefined => {
    const raw = rawValues.get(k);
    if (!raw) return undefined;
    const one = (x: unknown) => {
      const m = /(\d+)\s*\((\d+)%\)/.exec(String(x));
      return m ? (Number(m[2]) > 0 ? Math.round(Number(m[1]) / (Number(m[2]) / 100)) : Number(m[1])) : num(x);
    };
    return [one(raw[0]), one(raw[1])];
  };
  const box = pair('touches_opp_box');
  const opp = pair('opposition_half_passes');
  const cross = attempted('accurate_crosses');
  const inBox = pair('shots_inside_box');
  const duels = pair('duel_won');
  const advanced: Partial<SofaPeriodStats> = {
    ...(box ? { boxTouchesHome: box[0], boxTouchesAway: box[1] } : {}),
    ...(opp ? { oppHalfPassesHome: opp[0], oppHalfPassesAway: opp[1] } : {}),
    ...(cross ? { crossesHome: cross[0], crossesAway: cross[1] } : {}),
    ...(inBox ? { shotsInBoxHome: inBox[0], shotsInBoxAway: inBox[1] } : {}),
    ...(duels ? { duelsWonHome: duels[0], duelsWonAway: duels[1] } : {}),
  };
  return buildPeriod({
    advanced,
    cornersHome: v('corners')[0], cornersAway: v('corners')[1],
    cardsHome: v('yellow_cards')[0], cardsAway: v('yellow_cards')[1], // cartons JAUNES seulement : c'est le marché des bookmakers
    foulsHome: v('fouls')[0], foulsAway: v('fouls')[1],
    onTargetHome: v('ShotsOnTarget')[0], onTargetAway: v('ShotsOnTarget')[1],
    shotsHome: v('total_shots')[0], shotsAway: v('total_shots')[1],
    possessionHome: values.has('BallPossesion') ? v('BallPossesion')[0] : undefined,
    redCards: values.has('red_cards') ? v('red_cards')[0] + v('red_cards')[1] : undefined,
    xgHome: values.has('expected_goals') && v('expected_goals')[0] + v('expected_goals')[1] > 0 ? v('expected_goals')[0] : undefined,
    xgAway: values.has('expected_goals') && v('expected_goals')[0] + v('expected_goals')[1] > 0 ? v('expected_goals')[1] : undefined,
    bigChancesHome: values.has('big_chance') ? v('big_chance')[0] : undefined,
    bigChancesAway: values.has('big_chance') ? v('big_chance')[1] : undefined,
  });
}

const fotMob: Provider = {
  name: 'FotMob',
  async live() {
    return (await fotMobDate(utcDay())).filter((m) => ['1H', 'HT', '2H'].includes(m.statusShort));
  },
  byDate: fotMobDate,
  async detail(match) {
    const d = await getJson(`https://www.fotmob.com/api/data/matchDetails?matchId=${match.ref}`);
    const periods = d?.content?.stats?.Periods ?? {};
    const events: any[] = d?.content?.matchFacts?.events?.events ?? [];
    const half = events.find((e) => e?.type === 'Half' && e?.halfStrShort === 'HT');
    const all = fotMobPeriod(periods.All);
    // Momentum minute par minute (positif = domicile domine) : moyenne des 10 dernières minutes relevées.
    // Les minutes pas encore jouées sont présentes avec une valeur nulle : écartées.
    const mom: Array<{ minute: number; value: number }> = (d?.content?.momentum?.main?.data ?? []).filter((x: any) => x?.value != null);
    if (all && mom.length >= 5) {
      const lastMin = Math.max(...mom.map((x) => num(x.minute)));
      const recent = mom.filter((x) => num(x.minute) > lastMin - 10);
      all.momentum = Math.round(recent.reduce((a, x) => a + num(x.value), 0) / recent.length);
    }
    return {
      stats: { all, firstHalf: fotMobPeriod(periods.FirstHalf) },
      ht: half ? [num(half.homeScore), num(half.awayScore)] : undefined,
      referee: fotMobReferee(d?.content?.matchFacts?.infoBox?.Referee),
    };
  },
};

// ---------------------------------------------------------------- 365Scores

const S365 = 'https://webws.365scores.com/web';
const S365_COMMON = 'appTypeId=5&langId=1&timezoneName=UTC&userCountryId=-1';

function map365(g: any, competitions: Map<number, any>): HubMatch | null {
  const homeTeam = g?.homeCompetitor?.name;
  const awayTeam = g?.awayCompetitor?.name;
  if (!g?.id || !homeTeam || !awayTeam) return null;
  const group = Number(g.statusGroup);
  const text = String(g.shortStatusText ?? g.statusText ?? '');
  let statusShort = 'OTHER';
  let minute = 0;
  if (group === 2) statusShort = 'NS';
  else if (group === 3) {
    if (/half\s*time|^HT$/i.test(text)) {
      statusShort = 'HT';
      minute = 45;
    } else {
      minute = Math.floor(num(g.gameTime));
      statusShort = /2nd/i.test(text) ? '2H' : /1st/i.test(text) ? '1H' : minute > 45 ? '2H' : '1H';
      if (/extra|penalt/i.test(text)) statusShort = 'OTHER';
    }
  } else if (group === 4 && /ended|final|after|aet|pen/i.test(text)) {
    statusShort = 'FT';
    minute = 90;
  }
  const competition = competitions.get(Number(g.competitionId));
  return {
    eventId: 0,
    provider: '365Scores',
    ref: String(g.id),
    homeTeam,
    awayTeam,
    league: competition?.name || g.competitionDisplayName || 'Compétition inconnue',
    country: '',
    statusShort,
    minute,
    homeGoals: Math.max(0, num(g.homeCompetitor?.score)),
    awayGoals: Math.max(0, num(g.awayCompetitor?.score)),
    homeGoalsHT: 0,
    awayGoalsHT: 0,
    hasHalfTime: false,
    startTimestamp: Date.parse(g.startTime ?? '') / 1000 || 0,
  };
}

function list365(data: any): HubMatch[] {
  const competitions = new Map<number, any>((data?.competitions ?? []).map((c: any) => [Number(c.id), c]));
  return (data?.games ?? []).map((g: any) => map365(g, competitions)).filter((m: HubMatch | null): m is HubMatch => m !== null);
}

const scores365: Provider = {
  name: '365Scores',
  async live() {
    return list365(await getJson(`${S365}/games/current/?${S365_COMMON}&sports=1`)).filter((m) => ['1H', 'HT', '2H'].includes(m.statusShort));
  },
  async byDate(dateKey) {
    const [y, mo, d] = dateKey.split('-');
    const day = `${d}/${mo}/${y}`;
    return list365(await getJson(`${S365}/games/allscores/?${S365_COMMON}&sports=1&startDate=${day}&endDate=${day}&onlyMajorGames=false&showOdds=false`));
  },
  async detail(match) {
    const d = await getJson(`${S365}/game/stats/?${S365_COMMON}&games=${match.ref}`);
    const homeId = Number(d?.games?.[0]?.homeCompetitor?.id);
    const pick = (names: string[]): [number, number] => {
      const out: [number, number] = [0, 0];
      for (const s of d?.statistics ?? []) {
        if (!names.includes(String(s.name))) continue;
        out[Number(s.competitorId) === homeId ? 0 : 1] = num(s.value);
      }
      return out;
    };
    const corners = pick(['Corners']);
    const yellow = pick(['Yellow Cards']);
    const red = pick(['Red Cards']);
    const fouls = pick(['Fouls', 'Fouls Committed']);
    const onTarget = pick(['Shots On Target']);
    const shots = pick(['Total Shots']);
    const possession = pick(['Possession']);
    const more: Record<string, [number, number]> = {};
    for (const s of d?.statistics ?? []) if (s?.name) (more[String(s.name)] ??= [0, 0])[Number(s.competitorId) === homeId ? 0 : 1] = num(s.value);
    const all = buildPeriod({
      cornersHome: corners[0], cornersAway: corners[1],
      cardsHome: yellow[0], cardsAway: yellow[1],
      foulsHome: fouls[0], foulsAway: fouls[1],
      onTargetHome: onTarget[0], onTargetAway: onTarget[1],
      shotsHome: shots[0], shotsAway: shots[1],
      possessionHome: possession[0] || undefined,
      redCards: red[0] + red[1],
    });
    return { stats: { all: all && { ...all, more }, firstHalf: null } };
  },
};

// ---------------------------------------------------------------- ESPN

const ESPN = 'https://site.api.espn.com/apis/site/v2/sports/soccer/all';

function mapEspn(e: any): HubMatch | null {
  const comp = e?.competitions?.[0];
  const home = comp?.competitors?.find((c: any) => c.homeAway === 'home');
  const away = comp?.competitors?.find((c: any) => c.homeAway === 'away');
  if (!e?.id || !home?.team?.displayName || !away?.team?.displayName) return null;
  const type = e.status?.type ?? {};
  let statusShort = 'OTHER';
  let minute = 0;
  if (type.state === 'pre') statusShort = 'NS';
  else if (type.state === 'post' && type.completed) {
    statusShort = 'FT';
    minute = 90;
  } else if (type.state === 'in') {
    if (/HALFTIME/.test(String(type.name))) {
      statusShort = 'HT';
      minute = 45;
    } else {
      minute = parseMinute(e.status?.displayClock) ?? 0;
      const period = Number(e.status?.period);
      statusShort = period === 1 ? '1H' : period === 2 ? '2H' : 'OTHER';
    }
  }
  return {
    eventId: 0,
    provider: 'ESPN',
    ref: String(e.id),
    homeTeam: home.team.displayName,
    awayTeam: away.team.displayName,
    league: e.season?.slug || 'Compétition inconnue',
    country: '',
    statusShort,
    minute,
    homeGoals: num(home.score),
    awayGoals: num(away.score),
    homeGoalsHT: 0,
    awayGoalsHT: 0,
    hasHalfTime: false,
    startTimestamp: Date.parse(e.date ?? '') / 1000 || 0,
  };
}

const espn: Provider = {
  name: 'ESPN',
  async live() {
    const d = await getJson(`${ESPN}/scoreboard`, 30_000); // ~1 Mo : 15 s ne suffisent pas toujours en 4G
    return (d?.events ?? []).map(mapEspn).filter((m: HubMatch | null): m is HubMatch => !!m && ['1H', 'HT', '2H'].includes(m.statusShort));
  },
  async byDate(dateKey) {
    const d = await getJson(`${ESPN}/scoreboard?dates=${dateKey.replace(/-/g, '')}`, 30_000);
    return (d?.events ?? []).map(mapEspn).filter((m: HubMatch | null): m is HubMatch => m !== null);
  },
  async detail(match) {
    const d = await getJson(`${ESPN}/summary?event=${match.ref}`);
    const competitors: any[] = d?.header?.competitions?.[0]?.competitors ?? [];
    const homeId = String(competitors.find((c) => c.homeAway === 'home')?.team?.id ?? '');
    const teams: any[] = d?.boxscore?.teams ?? [];
    const homeT = teams.find((t) => String(t.team?.id) === homeId) ?? teams[0];
    const awayT = teams.find((t) => t !== homeT);
    const stat = (t: any, name: string) => num((t?.statistics ?? []).find((s: any) => s.name === name)?.displayValue);
    const homeC = competitors.find((c) => c.homeAway === 'home');
    const awayC = competitors.find((c) => c.homeAway === 'away');
    const htH = homeC?.linescores?.[0]?.displayValue;
    const htA = awayC?.linescores?.[0]?.displayValue;
    return {
      stats: {
        all: homeT && awayT ? buildPeriod({
          cornersHome: stat(homeT, 'wonCorners'), cornersAway: stat(awayT, 'wonCorners'),
          cardsHome: stat(homeT, 'yellowCards'), cardsAway: stat(awayT, 'yellowCards'),
          foulsHome: stat(homeT, 'foulsCommitted'), foulsAway: stat(awayT, 'foulsCommitted'),
          onTargetHome: stat(homeT, 'shotsOnTarget'), onTargetAway: stat(awayT, 'shotsOnTarget'),
          shotsHome: stat(homeT, 'totalShots'), shotsAway: stat(awayT, 'totalShots'),
          possessionHome: stat(homeT, 'possessionPct') || undefined,
          redCards: stat(homeT, 'redCards') + stat(awayT, 'redCards'),
        }) : null,
        firstHalf: null,
      },
      ht: htH != null && htA != null ? [num(htH), num(htA)] : undefined,
    };
  },
};

// ---------------------------------------------------------------- TheSportsDB

function mapSportsDb(x: any): HubMatch | null {
  if (!x?.strHomeTeam || !x?.strAwayTeam) return null;
  const s = String(x.strStatus ?? '');
  let statusShort = 'OTHER';
  let minute = 0;
  if (s === '1H' || s === '2H') {
    statusShort = s;
    minute = num(x.strProgress);
  } else if (s === 'HT') {
    statusShort = 'HT';
    minute = 45;
  } else if (/^(FT|AET|PEN|Match Finished)$/i.test(s)) {
    statusShort = 'FT';
    minute = 90;
  } else if (/^(NS|Not Started)$/i.test(s) || !s) statusShort = 'NS';
  return {
    eventId: 0,
    provider: 'TheSportsDB',
    ref: String(x.idEvent ?? x.idLiveScore),
    homeTeam: x.strHomeTeam,
    awayTeam: x.strAwayTeam,
    league: x.strLeague || 'Compétition inconnue',
    country: x.strCountry || '',
    statusShort,
    minute,
    homeGoals: num(x.intHomeScore),
    awayGoals: num(x.intAwayScore),
    homeGoalsHT: 0,
    awayGoalsHT: 0,
    hasHalfTime: false,
    startTimestamp: Date.parse(`${x.strTimestamp ?? ''}Z`) / 1000 || 0,
  };
}

const sportsDb: Provider = {
  name: 'TheSportsDB',
  // Clé gratuite « 123 » : quelques requêtes par minute seulement (HTTP 429 au-delà) → interrogée toutes les 3 min.
  minTtlMs: 3 * 60_000,
  async live() {
    const d = await getJson('https://www.thesportsdb.com/api/v1/json/123/livescore.php?s=Soccer');
    return (d?.livescore ?? []).map(mapSportsDb).filter((m: HubMatch | null): m is HubMatch => !!m && ['1H', 'HT', '2H'].includes(m.statusShort));
  },
  async byDate(dateKey) {
    const d = await getJson(`https://www.thesportsdb.com/api/v1/json/123/eventsday.php?d=${dateKey}&s=Soccer`);
    return (d?.events ?? []).map(mapSportsDb).filter((m: HubMatch | null): m is HubMatch => m !== null);
  },
};

// ---------------------------------------------------------------- AllSportsApi (clé)

const ALLSPORTS = 'https://apiv2.allsportsapi.com/football/';
const allSportsRaw = new Map<string, any>();

function mapAllSports(x: any): HubMatch | null {
  if (!x?.event_key || !x?.event_home_team || !x?.event_away_team) return null;
  const status = String(x.event_status ?? '');
  const score = /(\d+)\s*-\s*(\d+)/.exec(String(x.event_final_result ?? ''));
  const ht = /(\d+)\s*-\s*(\d+)/.exec(String(x.event_halftime_result ?? ''));
  let statusShort = 'NS';
  let minute = 0;
  if (/finished|after/i.test(status)) {
    statusShort = 'FT';
    minute = 90;
  } else if (/half\s*time/i.test(status)) {
    statusShort = 'HT';
    minute = 45;
  } else if (String(x.event_live) === '1') {
    minute = parseMinute(status) ?? 0;
    statusShort = minute > 45 ? '2H' : '1H';
  } else if (/postp|cancel|aband/i.test(status)) statusShort = 'OTHER';
  allSportsRaw.set(String(x.event_key), x);
  return {
    eventId: 0,
    provider: 'AllSportsApi',
    ref: String(x.event_key),
    homeTeam: String(x.event_home_team),
    awayTeam: String(x.event_away_team),
    league: x.league_name || 'Compétition inconnue',
    country: x.country_name || '',
    statusShort,
    minute,
    homeGoals: score ? Number(score[1]) : 0,
    awayGoals: score ? Number(score[2]) : 0,
    homeGoalsHT: ht ? Number(ht[1]) : 0,
    awayGoalsHT: ht ? Number(ht[2]) : 0,
    hasHalfTime: Boolean(ht),
    startTimestamp: Date.parse(`${x.event_date}T${x.event_time || '00:00'}:00Z`) / 1000 || 0,
  };
}

async function allSportsKey(): Promise<string> {
  const key = (await getAPIConfig()).allSports?.trim();
  if (!key) throw new Error('clé absente');
  return key;
}

const allSports: Provider = {
  name: 'AllSportsApi',
  async live() {
    const d = await getJson(`${ALLSPORTS}?met=Livescore&timezone=UTC&APIkey=${encodeURIComponent(await allSportsKey())}`);
    return (Array.isArray(d?.result) ? d.result : []).map(mapAllSports).filter((m: HubMatch | null): m is HubMatch => m !== null);
  },
  async byDate(dateKey) {
    const d = await getJson(`${ALLSPORTS}?met=Fixtures&timezone=UTC&APIkey=${encodeURIComponent(await allSportsKey())}&from=${dateKey}&to=${dateKey}`);
    return (Array.isArray(d?.result) ? d.result : []).map(mapAllSports).filter((m: HubMatch | null): m is HubMatch => m !== null);
  },
  async detail(match) {
    const x = allSportsRaw.get(match.ref);
    const stats: any[] = x?.statistics ?? [];
    const pair = (type: string): [number, number] => {
      const row = stats.find((s) => s?.type === type);
      return row ? [num(row.home), num(row.away)] : [0, 0];
    };
    const cards: any[] = Array.isArray(x?.cards) ? x.cards : [];
    const count = (side: 'home' | 'away', firstHalf: boolean) =>
      cards.filter((c) => !/red/i.test(String(c.card ?? c.type ?? '')) && (c.home_fault ? 'home' : c.away_fault ? 'away' : c.info) === side && (!firstHalf || num(c.time) <= 45)).length;
    const corners = pair('Corners');
    const onTarget = pair('On Target');
    return {
      stats: {
        all: buildPeriod({
          cornersHome: corners[0], cornersAway: corners[1],
          cardsHome: count('home', false), cardsAway: count('away', false),
          onTargetHome: onTarget[0], onTargetAway: onTarget[1],
        }),
        firstHalf: null,
      },
    };
  },
};

// ---------------------------------------------------------------- Agrégation

/** Ordre de priorité : la source la plus complète d'abord. */
// ---------------------------------------------------------------- SofaScore et Match en direct (SERVEUR PC seulement)
//
// Deux sources de plus pour le serveur du PC (qui relève les matchs minute par minute quand l'app n'est pas allumée) :
// SofaScore (scores, mi-temps, statistiques complètes) et Match en direct (scores et minutes, page HTML de près d'un Mo :
// trop lourde pour le téléphone). Elles entrent dans le hub comme les autres : un match déjà connu d'une autre source n'est
// jamais compté deux fois (même fusion par noms d'équipes), elles ajoutent un vote au score et complètent les statistiques.

const sofaScoreProvider: Provider = {
  name: 'SofaScore',
  async live() {
    return (await fetchSofaOnlyLive()).map((e) => ({ ...e, provider: 'SofaScore' as const, ref: String(e.eventId), hasHalfTime: true }));
  },
  async byDate(dateKey) {
    return (await fetchSofaOnlyScheduled(dateKey)).map((e) => ({ ...e, provider: 'SofaScore' as const, ref: String(e.eventId), hasHalfTime: true }));
  },
  async detail(match) {
    const eid = Number(match.ref);
    const [stats, event] = await Promise.all([fetchSofaStats(eid), fetchSofaEvent(eid).catch(() => null)]);
    return { stats, ht: event && event.statusShort !== '1H' ? [event.homeGoalsHT, event.awayGoalsHT] : undefined };
  },
};

async function getText(url: string, timeoutMs = 20_000): Promise<string> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(url, { headers: { 'User-Agent': 'adlane-collector/1.0 (usage personnel)', Accept: 'text/html' }, signal: controller.signal });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return await response.text();
  } finally {
    clearTimeout(timer);
  }
}

/** Heure de coup d'envoi « 21:00 » (heure de Paris, aujourd'hui) → secondes UTC. */
function parisToUtcSeconds(hhmm: string): number {
  const now = new Date();
  const day = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Paris', year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
  // Décalage Paris / UTC à cet instant (heure d'été ou d'hiver).
  const parisAsUtc = Date.parse(`${now.toLocaleString('sv-SE', { timeZone: 'Europe/Paris' }).replace(' ', 'T')}Z`);
  const offsetMs = parisAsUtc - Math.floor(now.getTime() / 1000) * 1000;
  return Math.floor((Date.parse(`${day}T${hhmm}:00Z`) - offsetMs) / 1000);
}

const decodeHtml = (t: string) =>
  t.replace(/&amp;/g, '&').replace(/&#0?39;|&apos;/g, "'").replace(/&quot;/g, '"').replace(/&nbsp;/g, ' ').replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim();

/** Page « live-foot » de Match en direct → matchs du jour (score, minute, statut). */
function parseMatchEnDirect(html: string): HubMatch[] {
  const out: HubMatch[] = [];
  for (const row of html.matchAll(/<tr data-matchId="(\d+)"[^>]*>([\s\S]*?)<\/tr>/gi)) {
    const id = Number(row[1]);
    const body = row[2];
    const comp = /data-competitionname="([^"]*)"/.exec(body)?.[1] ?? '';
    const home = /class="lm3_eq1"[^>]*>([\s\S]*?)<\/span>/.exec(body)?.[1];
    const away = /class="lm3_eq2"[^>]*>([\s\S]*?)<\/span>/.exec(body)?.[1];
    const score = /class="lm3_score[^"]*"[^>]*>([\s\S]*?)<\/span>/.exec(body)?.[1];
    const status = /class="lm2_timeXxX"[^>]*>([\s\S]*?)<\/span>/.exec(body)?.[1];
    if (!home || !away || status == null) continue;
    const st = decodeHtml(status);
    const sc = /(\d+)\s*-\s*(\d+)/.exec(decodeHtml(score ?? ''));
    let statusShort = 'OTHER';
    let minute = 0;
    if (/^\d{1,2}:\d{2}$/.test(st)) statusShort = 'NS';
    else if (st === 'MT') {
      statusShort = 'HT';
      minute = 45;
    } else if (st === 'TER') statusShort = 'FT';
    else if (/^\d+'?$/.test(st)) {
      minute = parseInt(st, 10);
      statusShort = minute > 45 ? '2H' : '1H';
    }
    const [country, ...league] = decodeHtml(comp).split(' : ');
    out.push({
      eventId: id,
      homeTeam: decodeHtml(home),
      awayTeam: decodeHtml(away),
      league: league.join(' : ') || country,
      country: league.length ? country : '',
      statusShort,
      minute,
      homeGoals: sc ? Number(sc[1]) : 0,
      awayGoals: sc ? Number(sc[2]) : 0,
      homeGoalsHT: 0,
      awayGoalsHT: 0,
      startTimestamp: statusShort === 'NS' ? parisToUtcSeconds(st) : 0,
      provider: 'MatchEnDirect',
      ref: String(id),
      hasHalfTime: false,
    });
  }
  return out;
}

const matchEnDirectProvider: Provider = {
  name: 'MatchEnDirect',
  minTtlMs: 45_000,
  async live() {
    return parseMatchEnDirect(await getText('https://www.matchendirect.fr/live-foot/')).filter((m) => ['1H', 'HT', '2H'].includes(m.statusShort));
  },
  async byDate(dateKey) {
    // La page ne donne que les matchs du jour (heure de Paris) : aucune autre date.
    const parisToday = new Date().toLocaleDateString('en-CA', { timeZone: 'Europe/Paris' });
    return dateKey === parisToday || dateKey === utcDay() ? parseMatchEnDirect(await getText('https://www.matchendirect.fr/live-foot/')) : [];
  },
};

const BASE_PROVIDERS: Provider[] = [liveScore, fotMob, scores365, espn, allSports, sportsDb];
const SERVER_PROVIDERS: Provider[] = [...BASE_PROVIDERS, sofaScoreProvider, matchEnDirectProvider];
/** Sources utilisées : les 6 habituelles ; sur le serveur PC, plus SofaScore et Match en direct (jamais de doublon, voir plus haut). */
const providers = (): Provider[] => (isRunningOnServer() ? SERVER_PROVIDERS : BASE_PROVIDERS);

/** Direct : 50 s sur le téléphone, 20 s sur le serveur PC (il relit chaque match toutes les 30 s). */
const liveTtl = () => (isRunningOnServer() ? 20_000 : 50_000);
const TODAY_TTL_MS = 10 * 60_000;
/** Serveur PC : le score « terminé » d'un match doit arriver en quelques minutes. */
const todayTtl = () => (isRunningOnServer() ? 2 * 60_000 : TODAY_TTL_MS);
const PAST_TTL_MS = 6 * 3_600_000;
const FAILURE_PAUSE_MS = 2 * 60_000;

const cache = new Map<string, { at: number; data: HubMatch[] }>();
const pausedUntil = new Map<string, number>();
const STATUS_KEY = '@live_data_hub_status';
const status: Record<string, { ok: boolean; count?: number; error?: string; at: string }> = {};
let statusDirty = false;

function noteStatus(provider: HubProviderName, ok: boolean, count?: number, error?: string) {
  // Échecs consécutifs : une coupure réseau d'un instant n'est pas une panne de la source.
  const failStreak = ok ? 0 : ((status[provider] as any)?.failStreak ?? 0) + 1;
  status[provider] = { ok, count, error, at: new Date().toISOString(), failStreak } as any;
  statusDirty = true;
}

async function flushStatus(): Promise<void> {
  if (!statusDirty) return;
  statusDirty = false;
  try {
    await AsyncStorage.setItem(STATUS_KEY, JSON.stringify(status));
  } catch {
    // diagnostic best-effort
  }
}

async function cachedList(provider: Provider, kind: 'live' | string): Promise<HubMatch[]> {
  const key = `${provider.name}|${kind}`;
  const ttl = Math.max(provider.minTtlMs ?? 0, kind === 'live' ? liveTtl() : kind >= utcDay(-1) ? todayTtl() : PAST_TTL_MS);
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < ttl) return hit.data;
  if ((pausedUntil.get(key) ?? 0) > Date.now()) return hit?.data ?? [];
  try {
    const fetchOnce = () => (kind === 'live' ? provider.live() : provider.byDate(kind));
    // Une relance après 2 s avant de conclure à un échec (réseau mobile instable, source lente un instant).
    const data = await fetchOnce().catch(async (e: any) => {
      if (/429/.test(String(e?.message))) throw e; // limite de requêtes : relancer tout de suite aggraverait
      await new Promise((r) => setTimeout(r, 2000));
      return fetchOnce();
    });
    cache.set(key, { at: Date.now(), data });
    if (kind === 'live') noteStatus(provider.name, true, data.length);
    return data;
  } catch (error: any) {
    // Limite de requêtes atteinte (429) : la source marche, elle demande seulement d'attendre → pause de 10 min, pas une panne.
    if (/429/.test(String(error?.message))) {
      pausedUntil.set(key, Date.now() + 10 * 60_000);
      return hit?.data ?? [];
    }
    // Serveur PC : une source qui refuse les robots (403) n'est réessayée que toutes les 30 min.
    pausedUntil.set(key, Date.now() + (isRunningOnServer() && /\b403\b/.test(String(error?.message)) ? 30 * 60_000 : FAILURE_PAUSE_MS));
    if (kind === 'live' && error?.message !== 'clé absente') noteStatus(provider.name, false, undefined, error?.message || 'injoignable');
    return hit?.data ?? [];
  }
}

// Noms normalisés mémorisés : la normalisation (accents, regex) recalculée
// des millions de fois par tour bloquait l'interface de l'app.
const normCache = new Map<string, string>();
function norm(name: string): string {
  let n = normCache.get(name);
  if (n === undefined) {
    n = normalizeTeamName(name);
    if (normCache.size > 20_000) normCache.clear();
    normCache.set(name, n);
  }
  return n;
}

function sameMatch(a: { homeTeam: string; awayTeam: string }, b: { homeTeam: string; awayTeam: string }): boolean {
  return namesLikelyMatch(norm(a.homeTeam), norm(b.homeTeam)) && namesLikelyMatch(norm(a.awayTeam), norm(b.awayTeam));
}

/** Clés d'index d'un nom : préfixe de 4 lettres de chaque mot (« Lyon » et
 * « Lyonnais » partagent « lyon »). */
function nameKeys(name: string): string[] {
  return norm(name).split(' ').filter((w) => w.length >= 3).map((w) => w.slice(0, 4));
}

/** Index par mot du nom d'équipe (domicile ET extérieur) d'une liste, pour ne
 * comparer un match qu'aux quelques candidats qui partagent un mot avec lui. */
const listIndex = new WeakMap<HubMatch[], Map<string, HubMatch[]>>();
function indexOf(list: HubMatch[]): Map<string, HubMatch[]> {
  let idx = listIndex.get(list);
  if (idx) return idx;
  idx = new Map();
  for (const m of list) {
    for (const word of new Set([...nameKeys(m.homeTeam), ...nameKeys(m.awayTeam)])) {
      const bucket = idx.get(word);
      if (bucket) bucket.push(m);
      else idx.set(word, [m]);
    }
  }
  listIndex.set(list, idx);
  return idx;
}

function findInList(list: HubMatch[], target: { homeTeam: string; awayTeam: string }): HubMatch | undefined {
  if (list.length === 0) return undefined;
  const idx = indexOf(list);
  const words = [...nameKeys(target.homeTeam), ...nameKeys(target.awayTeam)];
  const seen = new Set<HubMatch>();
  for (const word of words) {
    for (const m of idx.get(word) ?? []) {
      if (seen.has(m)) continue;
      seen.add(m);
      if (sameMatch(m, target)) return m;
    }
  }
  // Noms sans mot commun (abréviations) : repli sur un parcours complet.
  return words.length === 0 ? list.find((m) => sameMatch(m, target)) : undefined;
}

/** Tous les matchs en cours, toutes sources réunies (sans doublon, la
 * source prioritaire gardée pour chaque match). */
let liveMergedMemo: { lists: HubMatch[][]; merged: HubMatch[] } | null = null;

export async function hubLiveEvents(): Promise<HubMatch[]> {
  const lists = await Promise.all(providers().map((p) => cachedList(p, 'live')));
  await flushStatus();
  // Mêmes listes en cache qu'au dernier appel : fusion déjà faite.
  if (liveMergedMemo && liveMergedMemo.lists.every((l, i) => l === lists[i])) return liveMergedMemo.merged;
  const merged: HubMatch[] = [];
  const mergedIdx = new Map<string, HubMatch[]>();
  for (const list of lists) {
    for (const m of list) {
      if (!['1H', 'HT', '2H'].includes(m.statusShort)) continue;
      const keys = [...new Set([...nameKeys(m.homeTeam), ...nameKeys(m.awayTeam)])];
      const duplicate = keys.some((k) => (mergedIdx.get(k) ?? []).some((x) => sameMatch(x, m)));
      if (!duplicate) {
        merged.push(m);
        for (const k of keys) {
          const bucket = mergedIdx.get(k);
          if (bucket) bucket.push(m);
          else mergedIdx.set(k, [m]);
        }
      }
    }
  }
  liveMergedMemo = { lists, merged };
  return merged;
}

/** Ce match chez chaque fournisseur qui le connaît (ordre de priorité). */
async function findEverywhere(homeTeam: string, awayTeam: string, dateKey: string, includeLive: boolean): Promise<HubMatch[]> {
  const target = { homeTeam, awayTeam };
  const found: HubMatch[] = [];
  await Promise.all(
    providers().map(async (p, index) => {
      const lists = await Promise.all([cachedList(p, dateKey), includeLive ? cachedList(p, 'live') : Promise.resolve([])]);
      const live = findInList(lists[1], target);
      const dated = findInList(lists[0], target);
      const hit = live ?? dated;
      if (hit) found[index] = hit;
    })
  );
  return found.filter(Boolean);
}

const detailCache = new Map<string, { at: number; data: HubDetail }>();
/** Serveur PC : une source qui refuse le détail d'un match (403, 429) est laissée tranquille 10 min, jamais relancée en boucle. */
const detailPausedUntil = new Map<string, number>();

async function detailOf(match: HubMatch): Promise<HubDetail | null> {
  const provider = providers().find((p) => p.name === match.provider);
  if (!provider?.detail) return null;
  const key = `${match.provider}|${match.ref}|${match.statusShort}`;
  const hit = detailCache.get(key);
  const ttl = match.statusShort === 'FT' ? PAST_TTL_MS : liveTtl();
  if (hit && Date.now() - hit.at < ttl) return hit.data;
  if ((detailPausedUntil.get(provider.name) ?? 0) > Date.now()) return null;
  try {
    const data = await provider.detail(match);
    detailCache.set(key, { at: Date.now(), data });
    if (detailCache.size > 400) detailCache.delete(detailCache.keys().next().value as string);
    return data;
  } catch (e: any) {
    if (isRunningOnServer() && /\b(403|429)\b/.test(String(e?.message))) detailPausedUntil.set(provider.name, Date.now() + 10 * 60_000);
    return null;
  }
}

/**
 * Statistiques d'un match : celles déjà obtenues (`primary`) complétées,
 * période par période, par les autres sources jusqu'à avoir le match entier
 * ET la 1ère mi-temps.
 */
const ADVANCED_KEYS: Array<keyof SofaPeriodStats> = [
  'boxTouchesHome', 'boxTouchesAway', 'oppHalfPassesHome', 'oppHalfPassesAway', 'crossesHome', 'crossesAway',
  'shotsInBoxHome', 'shotsInBoxAway', 'duelsWonHome', 'duelsWonAway', 'momentum',
];

const refereeCache = new Map<string, { at: number; ref: RefereeInfo | null }>();

/** Arbitre d'un match (FotMob) : mis en cache ; « inconnu » retenté au bout de 2 h (désignation souvent tardive). */
export async function hubReferee(homeTeam: string, awayTeam: string, dateKey: string): Promise<RefereeInfo | null> {
  const key = `${dateKey}|${homeTeam}|${awayTeam}`;
  const hit = refereeCache.get(key);
  if (hit && (hit.ref || Date.now() - hit.at < 2 * 3_600_000)) return hit.ref;
  let ref: RefereeInfo | null = null;
  try {
    const fm = (await findEverywhere(homeTeam, awayTeam, dateKey, dateKey === utcDay())).find((m) => m.provider === 'FotMob');
    ref = fm ? (await detailOf(fm))?.referee ?? null : null;
  } catch {
    ref = null;
  }
  refereeCache.set(key, { at: Date.now(), ref });
  if (refereeCache.size > 600) refereeCache.delete(refereeCache.keys().next().value as string);
  return ref;
}

// ---------------------------------------------------------------- cartes de chaleur (FotMob)

/** Joueur d'un match : où il a été vu (terrain de 105 × 68, orienté dans le sens de l'attaque de son équipe). */
export interface HeatPlayer {
  id: string;
  name?: string;
  team: 'h' | 'a';
  gk?: boolean;
  /** Nombre de points de la carte de chaleur. */
  n: number;
  /** Position moyenne : x de 0 (son but) à 105 (but adverse), y de 0 à 68. */
  mx: number;
  my: number;
  /** Part des points dans le dernier tiers adverse (x > 70) et dans la surface adverse. */
  att: number;
  box: number;
}

export interface HeatTeam {
  n: number;
  /** Hauteur moyenne de l'équipe (0-105) hors gardien. */
  avgX: number;
  /** Part des points dans le dernier tiers adverse, dans la surface adverse, et dans son propre tiers défensif (x < 35). */
  att: number;
  box: number;
  def: number;
}

export interface HeatSummary {
  at: string;
  h: HeatTeam;
  a: HeatTeam;
  /** Les joueurs les plus présents dans le camp adverse (12 au plus). */
  players: HeatPlayer[];
}

const heatNames = new Map<string, { at: number; byOpta: Map<string, { name: string; team: 'h' | 'a'; gk: boolean }> }>();

async function heatNamesOf(ref: string): Promise<Map<string, { name: string; team: 'h' | 'a'; gk: boolean }>> {
  const hit = heatNames.get(ref);
  if (hit && Date.now() - hit.at < 10 * 60_000) return hit.byOpta;
  const d = await getJson(`https://www.fotmob.com/api/data/matchDetails?matchId=${ref}`);
  const homeId = d?.general?.homeTeam?.id;
  const byOpta = new Map<string, { name: string; team: 'h' | 'a'; gk: boolean }>();
  for (const v of Object.values<any>(d?.content?.playerStats ?? {})) {
    if (v?.optaId) byOpta.set(String(v.optaId), { name: String(v.name ?? ''), team: v.teamId === homeId ? 'h' : 'a', gk: !!v.isGoalkeeper });
  }
  heatNames.set(ref, { at: Date.now(), byOpta });
  if (heatNames.size > 60) heatNames.delete(heatNames.keys().next().value as string);
  return byOpta;
}

const round1 = (x: number) => Math.round(x * 10) / 10;
const round2 = (x: number) => Math.round(x * 100) / 100;

function teamHeat(points: Array<[number, number]>): HeatTeam {
  const n = points.length;
  if (!n) return { n: 0, avgX: 0, att: 0, box: 0, def: 0 };
  return {
    n,
    avgX: round1(points.reduce((a, p) => a + p[0], 0) / n),
    att: round2(points.filter((p) => p[0] > 70).length / n),
    box: round2(points.filter((p) => p[0] > 88.5 && p[1] > 13.85 && p[1] < 54.15).length / n),
    def: round2(points.filter((p) => p[0] < 35).length / n),
  };
}

/**
 * Cartes de chaleur EN DIRECT d'un match (FotMob, mises à jour pendant la rencontre) résumées par équipe et par joueur. Le terrain est
 * orienté dans le sens de l'attaque de chaque équipe (le gardien est près de x = 0). Null si la source n'en publie pas.
 */
export async function hubHeatmap(homeTeam: string, awayTeam: string, dateKey: string): Promise<HeatSummary | null> {
  try {
    const fm = (await findEverywhere(homeTeam, awayTeam, dateKey, dateKey === utcDay())).find((m) => m.provider === 'FotMob');
    if (!fm) return null;
    const url = `https://pub.fotmob.com/prod/db/api/heatmap/match/${fm.ref}`;
    const data = await getJson(`https://www.fotmob.com/api/data/heatmap/match/${fm.ref}/heatmaps?heatmapUrl=${encodeURIComponent(url)}`);
    const raw: Record<string, string> = data?.players ?? {};
    if (!Object.keys(raw).length) return null;
    const names = await heatNamesOf(fm.ref).catch(() => new Map<string, { name: string; team: 'h' | 'a'; gk: boolean }>());
    const all: Record<'h' | 'a', Array<[number, number]>> = { h: [], a: [] };
    const players: HeatPlayer[] = [];
    for (const [key, svg] of Object.entries(raw)) {
      const pts: Array<[number, number]> = [...String(svg).matchAll(/cx="([\d.]+)" cy="([\d.]+)"/g)].map((m) => [Number(m[1]), Number(m[2])]);
      const who = names.get(key.replace(/^p/, ''));
      if (!pts.length || !who) continue;
      if (!who.gk) all[who.team].push(...pts);
      const t = teamHeat(pts);
      players.push({ id: key.replace(/^p/, ''), name: who.name, team: who.team, ...(who.gk ? { gk: true } : {}), n: pts.length, mx: round1(pts.reduce((a, p) => a + p[0], 0) / pts.length), my: round1(pts.reduce((a, p) => a + p[1], 0) / pts.length), att: t.att, box: t.box });
    }
    if (!players.length) return null;
    return { at: new Date().toISOString(), h: teamHeat(all.h), a: teamHeat(all.a), players: players.filter((p) => !p.gk).sort((x, y) => y.att * y.n - x.att * x.n).slice(0, 12) };
  } catch {
    return null;
  }
}

export async function hubStats(
  homeTeam: string,
  awayTeam: string,
  dateKey: string,
  primary?: SofaStats | null,
  options: { needFirstHalf?: boolean } = {}
): Promise<SofaStats> {
  const needFirstHalf = options.needFirstHalf ?? true;
  const result: SofaStats = { all: primary?.all ?? null, firstHalf: primary?.firstHalf ?? null };
  const complete = () => !!result.all && (!!result.firstHalf || !needFirstHalf);
  const matches = await findEverywhere(homeTeam, awayTeam, dateKey, dateKey === utcDay());
  for (const m of complete() ? [] : matches) {
    const detail = await detailOf(m);
    if (!detail) continue;
    result.all ??= detail.stats.all;
    result.firstHalf ??= detail.stats.firstHalf;
    if (complete()) break;
  }
  // Marqueurs avancés (touches dans la surface, passes dans le camp adverse, centres, momentum) : FotMob seulement.
  // Quand une autre source a fourni les stats de base, FotMob complète ces marqueurs sans rien écraser.
  if (result.all && result.all.boxTouchesHome == null) {
    const fm = matches.find((m) => m.provider === 'FotMob');
    const adv = fm ? (await detailOf(fm))?.stats.all : null;
    if (adv) {
      const extra: Partial<SofaPeriodStats> = {};
      for (const k of ADVANCED_KEYS) if (adv[k] != null) (extra as any)[k] = adv[k];
      if (result.all.xgHome == null && adv.xgHome != null) Object.assign(extra, { xgHome: adv.xgHome, xgAway: adv.xgAway });
      if (result.all.bigChancesHome == null && adv.bigChancesHome != null) Object.assign(extra, { bigChancesHome: adv.bigChancesHome, bigChancesAway: adv.bigChancesAway });
      result.all = { ...result.all, ...extra };
    }
  }
  // Serveur PC : 365Scores complète toujours la source principale (xG, attaques, tirs dans la surface… jusqu'à 45 statistiques).
  if (isRunningOnServer() && result.all) {
    const s365 = matches.find((m) => m.provider === '365Scores');
    const plus = result.all.more ? result.all : s365 ? (await detailOf(s365))?.stats.all : null;
    if (plus?.more && Object.keys(plus.more).length) {
      const all = { ...result.all, more: plus.more }, xg = plus.more['Expected Goals'], big = plus.more['Big Chances Created'], box = plus.more['Shots Inside The Box'];
      if (xg && all.xgHome == null) Object.assign(all, { xgHome: xg[0], xgAway: xg[1] });
      if (big && all.bigChancesHome == null) Object.assign(all, { bigChancesHome: big[0], bigChancesAway: big[1] });
      if (box && all.shotsInBoxHome == null) Object.assign(all, { shotsInBoxHome: box[0], shotsInBoxAway: box[1] });
      if (!all.fouls && plus.fouls) Object.assign(all, { fouls: plus.fouls, foulsHome: plus.foulsHome, foulsAway: plus.foulsAway });
      result.all = all;
    }
  }
  // Sources relevées à des instants différents : le match entier ne peut pas
  // compter moins que sa 1ère mi-temps — on garde la valeur la plus récente.
  if (result.all && result.firstHalf) {
    const all = { ...result.all };
    const fh = result.firstHalf;
    if (fh.corners > all.corners) Object.assign(all, { corners: fh.corners, cornersHome: fh.cornersHome, cornersAway: fh.cornersAway });
    if (fh.cards > all.cards) Object.assign(all, { cards: fh.cards, cardsHome: fh.cardsHome, cardsAway: fh.cardsAway });
    if (fh.fouls > all.fouls) Object.assign(all, { fouls: fh.fouls, foulsHome: fh.foulsHome, foulsAway: fh.foulsAway });
    result.all = all;
  }
  return result;
}

/** Une source de données connaît-elle ce match ce jour-là (même pas commencé) ? */
export async function hubKnowsMatch(homeTeam: string, awayTeam: string, dateKey: string): Promise<boolean> {
  return (await findEverywhere(homeTeam, awayTeam, dateKey, false)).length > 0;
}

/**
 * Score en direct CROISÉ entre les sources : chaque fournisseur qui suit le match donne son score ; le score retenu est celui
 * sur lequel le plus de sources s'accordent. `agree` = nombre de sources d'accord, `sources` = nombre de sources qui le suivent.
 * Un verdict définitif (pari gagné / perdu) ne doit jamais reposer sur une source isolée.
 */
export async function hubLiveConsensus(homeTeam: string, awayTeam: string): Promise<{ match: HubMatch; agree: number; sources: number } | null> {
  const found = (await findEverywhere(homeTeam, awayTeam, utcDay(), true)).filter((m) => ['1H', 'HT', '2H'].includes(m.statusShort));
  if (found.length === 0) return null;
  const votes = new Map<string, HubMatch[]>();
  for (const m of found) {
    const k = `${m.homeGoals}-${m.awayGoals}`;
    votes.set(k, [...(votes.get(k) ?? []), m]);
  }
  const best = [...votes.values()].sort((a, b) => b.length - a.length || b[0].minute - a[0].minute)[0];
  return { match: best[0], agree: best.length, sources: found.length };
}

/** Statut en direct d'un match (score, minute) depuis la première source qui le suit. */
export async function hubLiveStatus(homeTeam: string, awayTeam: string): Promise<HubMatch | null> {
  const live = await hubLiveEvents();
  return findInList(live, { homeTeam, awayTeam }) ?? null;
}

export interface HubFinalResult {
  goalsHome: number;
  goalsAway: number;
  htHome: number;
  htAway: number;
  corners1H?: number;
  cards1H?: number;
  /** Corners / cartons du match entier. */
  cornersFT?: number;
  cardsFT?: number;
  /** Corners de chaque équipe sur le match entier. */
  cornersHomeFT?: number;
  cornersAwayFT?: number;
  /** Fautes (absentes = la source ne les publie pas). */
  fouls1H?: number;
  foulsFT?: number;
  sources: HubProviderName[];
}

/**
 * Résultat final d'un match terminé. Le score retenu est celui sur lequel le
 * plus de sources s'accordent (la source prioritaire départage) ; le score à
 * la pause et les stats de 1ère mi-temps viennent de la première source qui
 * les publie. null tant qu'aucune source ne le donne terminé, ou sans score
 * à la pause (indispensable aux marchés 1ère mi-temps).
 */
export async function hubFinalResult(homeTeam: string, awayTeam: string, dateKey: string, options: { needHalfTime?: boolean } = {}): Promise<HubFinalResult | null> {
  const needHalfTime = options.needHalfTime ?? true;
  let matches = (await findEverywhere(homeTeam, awayTeam, dateKey, false)).filter((m) => m.statusShort === 'FT');
  if (matches.length === 0) {
    // Fuseaux différents selon la source : match tard le soir rangé au lendemain.
    const next = new Date(Date.parse(`${dateKey}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
    if (next <= utcDay()) matches = (await findEverywhere(homeTeam, awayTeam, next, false)).filter((m) => m.statusShort === 'FT');
  }
  if (matches.length === 0) return null;

  const votes = new Map<string, number>();
  for (const m of matches) votes.set(`${m.homeGoals}-${m.awayGoals}`, (votes.get(`${m.homeGoals}-${m.awayGoals}`) ?? 0) + 1);
  const best = [...votes.entries()].sort((a, b) => b[1] - a[1])[0][0];
  const [goalsHome, goalsAway] = best.split('-').map(Number);
  const agreeing = matches.filter((m) => `${m.homeGoals}-${m.awayGoals}` === best);

  let ht: [number, number] | undefined;
  const fromList = agreeing.find((m) => m.hasHalfTime);
  if (fromList) ht = [fromList.homeGoalsHT, fromList.awayGoalsHT];
  let firstHalf: SofaPeriodStats | null = null;
  let all: SofaPeriodStats | null = null;
  for (const m of agreeing) {
    if (ht && firstHalf && all) break;
    const detail = await detailOf(m);
    if (!detail) continue;
    ht ??= detail.ht;
    firstHalf ??= detail.stats.firstHalf;
    all ??= detail.stats.all;
  }
  // Pari sur le match entier : le score à la pause n'est pas nécessaire (0-0 par défaut, jamais utilisé).
  if (!ht && !needHalfTime) ht = [0, 0];
  if (!ht) return null;
  if (ht[0] > goalsHome || ht[1] > goalsAway) return null; // incohérent : on n'invente rien

  return {
    goalsHome,
    goalsAway,
    htHome: ht[0],
    htAway: ht[1],
    corners1H: firstHalf?.corners,
    cards1H: firstHalf?.cards,
    cornersFT: all?.corners,
    // Seulement si la source a vraiment le détail (la somme retombe sur le total).
    ...(all && all.cornersHome + all.cornersAway === all.corners ? { cornersHomeFT: all.cornersHome, cornersAwayFT: all.cornersAway } : {}),
    cardsFT: all?.cards,
    fouls1H: firstHalf?.fouls || undefined,
    foulsFT: all?.fouls || undefined,
    sources: agreeing.map((m) => m.provider),
  };
}


export interface HubPlayerShots {
  name: string;
  team: 'home' | 'away';
  position: string;
  starter: boolean;
  /** Tirs cadrés / tirs totaux déjà pris (ESPN, relevé joueur par joueur). */
  sot: number;
  shots: number;
  goals?: number;
  assists?: number;
  fouls?: number;
  yellow?: number;
  red?: number;
  /** Entré en jeu / remplacé. */
  subIn?: boolean;
  subOut?: boolean;
}

/** Tirs cadrés par joueur (ESPN, gratuit) : en direct comme après le match. */
export async function hubPlayerShots(homeTeam: string, awayTeam: string, dateKey: string): Promise<HubPlayerShots[] | null> {
  let matches = (await findEverywhere(homeTeam, awayTeam, dateKey, dateKey === utcDay())).filter((m) => m.provider === 'ESPN');
  if (matches.length === 0) {
    const live = await hubLiveEvents().catch(() => [] as HubMatch[]);
    const m = findInList(live.filter((x) => x.provider === 'ESPN'), { homeTeam, awayTeam });
    if (m) matches = [m];
  }
  const match = matches[0];
  if (!match) return null;
  try {
    const d = await getJson(`${ESPN}/summary?event=${match.ref}`);
    const out: HubPlayerShots[] = [];
    for (const r of d?.rosters ?? []) {
      const side = r.homeAway === 'home' ? 'home' : 'away';
      for (const p of r.roster ?? []) {
        const stat = (name: string) => num((p.stats ?? []).find((s: any) => s.name === name)?.value);
        const name = p.athlete?.displayName;
        if (!name) continue;
        out.push({
          name,
          team: side,
          position: String(p.position?.abbreviation ?? ''),
          starter: !!p.starter,
          sot: stat('shotsOnTarget'),
          shots: stat('totalShots'),
          goals: stat('totalGoals'),
          assists: stat('goalAssists'),
          fouls: stat('foulsCommitted'),
          yellow: stat('yellowCards'),
          red: stat('redCards'),
          subIn: !!p.subbedIn,
          subOut: !!p.subbedOut,
        });
      }
    }
    return out.length > 0 ? out : null;
  } catch {
    return null;
  }
}

/** Buts marqués en 1ère mi-temps d'après les événements ESPN (minute de chaque but) ; null si ESPN ne connaît pas le match. */
export async function hubFirstHalfGoals(homeTeam: string, awayTeam: string, dateKey: string): Promise<number | null> {
  try {
    let matches = (await findEverywhere(homeTeam, awayTeam, dateKey, dateKey === utcDay())).filter((m) => m.provider === 'ESPN');
    if (matches.length === 0) {
      const live = await hubLiveEvents().catch(() => [] as HubMatch[]);
      const m = findInList(live.filter((x) => x.provider === 'ESPN'), { homeTeam, awayTeam });
      if (m) matches = [m];
    }
    if (!matches[0]) return null;
    const d = await getJson(`${ESPN}/summary?event=${matches[0].ref}`);
    const events: any[] = d?.keyEvents ?? [];
    if (events.length === 0) return null;
    return events.filter((e) => e.scoringPlay && Number(e.period?.number) === 1).length;
  } catch {
    return null;
  }
}

/** Composition officielle (FotMob, gratuit) : système et titulaires de chaque équipe, dès qu'elle est publiée (~1 h avant). */
export interface HubLineup {
  home: { formation: string | null; starters: Array<{ id: number; name: string }> };
  away: { formation: string | null; starters: Array<{ id: number; name: string }> };
}

export async function hubLineup(homeTeam: string, awayTeam: string, dateKey: string): Promise<HubLineup | null> {
  try {
    const m = (await findEverywhere(homeTeam, awayTeam, dateKey, true)).find((x) => x.provider === 'FotMob');
    if (!m) return null;
    const d = await getJson(`https://www.fotmob.com/api/data/matchDetails?matchId=${m.ref}`);
    const lu = d?.content?.lineup;
    const side = (t: any) => ({ formation: t?.formation ?? null, starters: (t?.starters ?? []).map((p: any) => ({ id: Number(p.id), name: String(p.name) })) });
    if (!lu?.homeTeam?.starters?.length || !lu?.awayTeam?.starters?.length) return null;
    return { home: side(lu.homeTeam), away: side(lu.awayTeam) };
  } catch {
    return null;
  }
}

/** Un indisponible annoncé par une source : blessé ou suspendu, avec sa cause et son retour quand elle les donne. */
export interface MissingPlayer {
  name: string;
  reason: string | null;
  back: string | null;
}

/** Composition d'un match telle que la publie UNE source (noms bruts, côté domicile / extérieur tel que la source les range). */
export interface SourceSide {
  formation: string | null;
  starters: string[];
  subs: string[];
  missing: MissingPlayer[];
}

export interface SourceLineup {
  provider: HubProviderName;
  /** true = la source l'annonce confirmée, false = prévue, null = elle ne le dit pas. */
  official: boolean | null;
  home: SourceSide;
  away: SourceSide;
}

const LINEUP_LOOKUP = ['FotMob', '365Scores', 'ESPN', 'LiveScore'];

/** Compositions du match chez chaque source qui les publie (FotMob, 365Scores, ESPN, LiveScore) : onze, remplaçants, blessés. */
export async function hubLineups(homeTeam: string, awayTeam: string, dateKey: string): Promise<SourceLineup[]> {
  const hits = (await findEverywhere(homeTeam, awayTeam, dateKey, true).catch(() => [] as HubMatch[])).filter((m) => LINEUP_LOOKUP.includes(m.provider));
  const out = await Promise.all(
    hits.map(async (m): Promise<SourceLineup | null> => {
      try {
        const empty = (): SourceSide => ({ formation: null, starters: [], subs: [], missing: [] });
        if (m.provider === 'FotMob') {
          const d = await getJson(`https://www.fotmob.com/api/data/matchDetails?matchId=${m.ref}`);
          const lu = d?.content?.lineup;
          const side = (t: any): SourceSide => ({
            formation: t?.formation ?? null,
            starters: (t?.starters ?? []).map((p: any) => String(p.name)),
            subs: (t?.subs ?? []).map((p: any) => String(p.name)),
            missing: (t?.unavailable ?? []).map((p: any) => ({ name: String(p.name), reason: p.unavailability?.type ?? null, back: p.unavailability?.expectedReturn ?? null })),
          });
          if (!lu?.homeTeam?.starters?.length) return null;
          return { provider: 'FotMob', official: null, home: side(lu.homeTeam), away: side(lu.awayTeam) };
        }
        if (m.provider === '365Scores') {
          const d = await getJson(`${S365}/game/?${S365_COMMON}&gameId=${m.ref}`);
          const g = d?.game;
          const names = new Map<number, string>((g?.members ?? []).map((x: any) => [Number(x.id), String(x.name)]));
          const side = (c: any): SourceSide => {
            const ms: any[] = c?.lineups?.members ?? [];
            const nm = (x: any) => names.get(Number(x.id)) ?? '';
            return {
              formation: c?.lineups?.formation ?? null,
              starters: ms.filter((x) => x.status === 1).map(nm).filter(Boolean),
              subs: ms.filter((x) => x.status === 2).map(nm).filter(Boolean),
              missing: ms.filter((x) => x.status === 3).map((x) => ({ name: nm(x), reason: x.injury?.reason ?? null, back: x.injury?.expectedReturn ?? null })).filter((x) => x.name),
            };
          };
          const home = side(g?.homeCompetitor);
          if (home.starters.length === 0) return null;
          const st = String(g?.homeCompetitor?.lineups?.status ?? '').toLowerCase();
          return { provider: '365Scores', official: st ? st === 'confirmed' : null, home, away: side(g?.awayCompetitor) };
        }
        if (m.provider === 'ESPN') {
          const d = await getJson(`${ESPN}/summary?event=${m.ref}`);
          const rosters: any[] = d?.rosters ?? [];
          const side = (r: any): SourceSide => ({
            formation: r?.formation ?? null,
            starters: (r?.roster ?? []).filter((p: any) => p.starter).map((p: any) => String(p.athlete?.displayName)),
            subs: (r?.roster ?? []).filter((p: any) => !p.starter).map((p: any) => String(p.athlete?.displayName)),
            missing: [],
          });
          const h = rosters.find((r) => r.homeAway === 'home') ?? rosters[0];
          const a = rosters.find((r) => r.homeAway === 'away') ?? rosters[1];
          if (!h || !a || side(h).starters.length === 0) return null;
          return { provider: 'ESPN', official: null, home: side(h), away: side(a) };
        }
        // LiveScore : identifiant négatif dans le hub ; Pos 1 à 4 = onze de départ, 5 = remplaçants, 10 = entraîneur.
        const eid = Math.abs(Number(m.ref));
        const d = await getJson(`https://prod-public-api.livescore.com/v1/api/app/lineups/soccer/${eid}?locale=en`);
        const teams: any[] = d?.Lu ?? [];
        const side = (t: any): SourceSide => {
          const nm = (p: any) => `${p.Fn ? p.Fn + ' ' : ''}${p.Ln ?? p.Snm ?? ''}`.trim();
          const ps: any[] = t?.Ps ?? [];
          return {
            formation: Array.isArray(t?.Fo) && t.Fo.length ? t.Fo.join('-') : null,
            starters: ps.filter((p) => p.Pos >= 1 && p.Pos <= 4).map(nm),
            subs: ps.filter((p) => p.Pos === 5).map(nm),
            missing: (t?.IS ?? []).map((p: any) => ({ name: nm(p), reason: p.Rs ?? null, back: p.RtonS ?? null })),
          };
        };
        const h = teams.find((t) => t.Tnb === 1);
        const a = teams.find((t) => t.Tnb === 2);
        if (!h || !a || side(h).starters.length === 0) return null;
        return { provider: 'LiveScore', official: null, home: side(h), away: side(a) };
      } catch {
        return null;
      }
    })
  );
  return out.filter((x): x is SourceLineup => !!x);
}

/** Ville du stade (ESPN, gratuit) : sert à la météo du match. */
export async function hubVenueCity(homeTeam: string, awayTeam: string, dateKey: string): Promise<string | null> {
  try {
    let matches = (await findEverywhere(homeTeam, awayTeam, dateKey, dateKey === utcDay())).filter((m) => m.provider === 'ESPN');
    if (matches.length === 0) {
      const live = await hubLiveEvents().catch(() => [] as HubMatch[]);
      const m = findInList(live.filter((x) => x.provider === 'ESPN'), { homeTeam, awayTeam });
      if (m) matches = [m];
    }
    if (!matches[0]) return null;
    const d = await getJson(`${ESPN}/summary?event=${matches[0].ref}`);
    return d?.gameInfo?.venue?.address?.city ?? null;
  } catch {
    return null;
  }
}

/** État de chaque source au dernier relevé en direct (diagnostic / écran). */
export async function getHubStatus(): Promise<Record<string, { ok: boolean; count?: number; error?: string; at: string }>> {
  if (Object.keys(status).length > 0) return status;
  try {
    const raw = await AsyncStorage.getItem(STATUS_KEY);
    return raw ? JSON.parse(raw) : {};
  } catch {
    return {};
  }
}

export { utcDay as hubDateKey };

/** Programme d'une date (UTC), toutes sources réunies sans doublon (Match en direct exclu : pas d'heure de coup d'envoi fiable) :
 * LiveScore d'abord, complété par FotMob, 365Scores, ESPN, AllSportsApi. */
export async function hubScheduled(dateKey: string): Promise<HubMatch[]> {
  const lists = await Promise.all(providers().filter((p) => p.name !== 'TheSportsDB' && p.name !== 'MatchEnDirect').map((p) => cachedList(p, dateKey)));
  const merged: HubMatch[] = [];
  // Un même match a la même heure de coup d'envoi partout (±3 h selon les
  // fuseaux) et partage au moins un mot de nom : on ne compare qu'à ces
  // candidats-là (rapide même à 2 000 matchs, l'interface ne se fige pas).
  const idx = new Map<string, HubMatch[]>();
  for (const list of lists) {
    for (const m of list) {
      const keys = [...new Set([...nameKeys(m.homeTeam), ...nameKeys(m.awayTeam)])];
      const duplicate = keys.some((k) =>
        (idx.get(k) ?? []).some((x) => Math.abs(x.startTimestamp - m.startTimestamp) <= 3 * 3600 && sameMatch(x, m))
      );
      if (duplicate) continue;
      merged.push(m);
      for (const k of keys) {
        const bucket = idx.get(k);
        if (bucket) bucket.push(m);
        else idx.set(k, [m]);
      }
    }
  }
  return merged;
}
