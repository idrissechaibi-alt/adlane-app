// Polymarket : prix des marchés de foot, en LECTURE SEULE (API publique, sans clé, aucune mise).
// Un prix y est directement une probabilité (pas de marge de bookmaker). On le range à côté de la probabilité de l'app
// sur chaque pari concerné (1X2, total de buts) pour mesurer plus tard si le marché fait mieux, avant de l'utiliser.

import { fetchWithTimeout } from './httpTimeout';
import { namesLikelyMatch, normalizeTeamName } from './teamNameMatch';

const SERIES = [10188, 10193, 10203, 10194, 10195, 10204, 10209]; // PL, LaLiga, Serie A, Bundesliga, Ligue 1, LDC, LE
const TTL_MS = 5 * 60_000;

export interface PolyQuote {
  /** Probabilité du marché (prix Polymarket, 0-1). */
  p: number;
  /** Argent échangé sur ce marché précis, en dollars. */
  volume: number;
}

interface PolyMatch {
  home: string;
  away: string;
  ml: { home?: PolyQuote; draw?: PolyQuote; away?: PolyQuote };
  /** Plus de X buts : ligne -> prix de « Over ». */
  over: Record<string, PolyQuote>;
}

let cache: { at: number; matches: PolyMatch[] } = { at: 0, matches: [] };
let loading: Promise<void> | null = null;

async function fetchJson(url: string): Promise<any | null> {
  try {
    const r = await fetchWithTimeout(url, {}, 12_000);
    return r.ok ? await r.json() : null;
  } catch {
    return null;
  }
}

const quote = (m: any): PolyQuote | null => {
  try {
    const p = Number(JSON.parse(m.outcomePrices)[0]);
    return Number.isFinite(p) ? { p, volume: Number(m.volume) || 0 } : null;
  } catch {
    return null;
  }
};

/** Recharge (au plus toutes les 5 min) les matchs en cours et à venir. N'échoue jamais. */
export function refreshPolymarket(): Promise<void> {
  if (Date.now() - cache.at < TTL_MS) return Promise.resolve();
  if (loading) return loading;
  loading = (async () => {
    const since = new Date(Date.now() - 4 * 3_600_000).toISOString();
    const lists = await Promise.all(SERIES.map((id) => fetchJson(`https://gamma-api.polymarket.com/events?series_id=${id}&closed=false&limit=50&end_date_min=${since}&order=endDate&ascending=true`)));
    const events: any[] = lists.flatMap((l) => (Array.isArray(l) ? l : []));
    const byTitle = new Map<string, PolyMatch>();
    for (const e of events) {
      const t: string = e.title ?? '';
      const base = t.replace(/ - More Markets$/, '');
      if (!base.includes(' vs. ') || (/ - /.test(base))) continue;
      const [home, away] = base.split(' vs. ');
      const pm = byTitle.get(base) ?? { home, away, ml: {}, over: {} };
      for (const m of e.markets ?? []) {
        const q = quote(m);
        if (!q) continue;
        if (m.sportsMarketType === 'moneyline') {
          const side = /draw/i.test(m.question) ? 'draw' : namesLikelyMatch(normalizeTeamName(m.question.replace(/^Will /, '')), normalizeTeamName(home)) ? 'home' : 'away';
          pm.ml[side] = q;
        } else if (m.sportsMarketType === 'totals' && m.line != null) {
          pm.over[String(m.line)] = q;
        }
      }
      byTitle.set(base, pm);
    }
    if (byTitle.size > 0) cache = { at: Date.now(), matches: [...byTitle.values()] };
    else cache = { ...cache, at: Date.now() - TTL_MS + 60_000 }; // échec : on réessaie dans 1 min
  })().finally(() => {
    loading = null;
  });
  return loading;
}

/** Prix Polymarket du pari, si le match est coté et la ligne existe (lecture du cache, synchrone). */
export function polyForLeg(home: string, away: string, market: string, selection: string): PolyQuote | undefined {
  const nh = normalizeTeamName(home);
  const na = normalizeTeamName(away);
  const m = cache.matches.find((x) => namesLikelyMatch(normalizeTeamName(x.home), nh) && namesLikelyMatch(normalizeTeamName(x.away), na));
  if (!m) return undefined;
  if (market === 'total_buts') {
    const x = selection.match(/(Plus|Moins) de (\d+(?:\.\d+)?) buts \(total match\)/);
    const o = x && m.over[x[2]];
    if (!x || !o) return undefined;
    return x[1] === 'Plus' ? o : { p: 1 - o.p, volume: o.volume };
  }
  if (market === '1X2') {
    const s = normalizeTeamName(selection);
    if (/\bnul\b/.test(selection.toLowerCase())) return m.ml.draw;
    if (s.includes(nh)) return m.ml.home;
    if (s.includes(na)) return m.ml.away;
  }
  return undefined;
}
