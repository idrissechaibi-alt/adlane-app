// Module de calibration et boucle d'apprentissage (§6.3)
// Compare la probabilité moyenne annoncée au taux de réussite réel

import { Bet, Market, MarketCalibration } from '../types';

/**
 * Recalcule la calibration de tous les marchés à partir des paris réglés
 */
export function computeMarketCalibrations(bets: Bet[]): MarketCalibration[] {
  const settledBets = bets.filter(b => !b.excluded_from_pnl && ['won', 'lost'].includes(b.status));

  const marketStats = new Map<Market, { total: number; won: number; probSum: number }>();

  // Initialiser les marchés
  const allMarkets: Market[] = ['1X2', 'BTTS', 'OU_2_5', 'corners', 'shots_on_target', 'fouls', 'cards', 'saves', '1ere_mi_temps'];
  for (const m of allMarkets) {
    marketStats.set(m, { total: 0, won: 0, probSum: 0 });
  }

  // Agréger les résultats par marché
  for (const bet of settledBets) {
    for (const leg of bet.legs) {
      if (leg.is_void) continue;

      const stats = marketStats.get(leg.market);
      if (!stats) continue;

      stats.total += 1;
      if (leg.result === 'won') {
        stats.won += 1;
      }
      if (leg.estimated_prob) {
        stats.probSum += leg.estimated_prob;
      }
    }
  }

  // Construire les objets de calibration
  const calibrations: MarketCalibration[] = [];

  for (const [market, stats] of marketStats.entries()) {
    const actual_rate = stats.total > 0 ? stats.won / stats.total : 0;
    const avg_prob = stats.total > 0 ? stats.probSum / stats.total : 0;

    let status: 'calibre' | 'suspect' | 'non_calibre' = 'non_calibre';

    if (stats.total === 0) {
      status = 'non_calibre';
    } else if (stats.total >= 5) {
      // Si la proba annoncée dépasse le taux réel de plus de 15 points -> suspect
      if (avg_prob - actual_rate > 0.15) {
        status = 'suspect';
      } else {
        status = 'calibre';
      }
    } else {
      // Moins de 5 prédictions -> échantillon trop faible
      status = 'non_calibre';
    }

    calibrations.push({
      market,
      total_predictions: stats.total,
      predictions_won: stats.won,
      actual_success_rate: actual_rate,
      avg_predicted_prob: avg_prob,
      calibration_status: status,
      last_updated: new Date().toISOString()
    });
  }

  return calibrations;
}

/**
 * Vérifie si un marché peut être recommandé en confiance élevée
 * Règle métier : un marché non calibré ne peut jamais sortir en confiance Élevée
 */
export function isMarketReliable(market: Market, calibrations: MarketCalibration[]): boolean {
  const cal = calibrations.find(c => c.market === market);
  if (!cal) return false;
  return cal.calibration_status === 'calibre';
}

/** Départ des statistiques affichées : Claude sur le PC avec toutes les nouvelles données (demande du 24/12, 17 h 51). Rien n'est effacé avant. */
export const PC_COUNT_START = Date.parse('2026-12-24T16:51:00Z');
const DAY = 86_400_000;

export interface MarketStat {
  market: string; n: number; won: number;
  /** Moyennes entre 0 et 1 ; 0 sans pari réglé. */
  predicted: number; actual: number;
  /** Évolution de la réussite, en pour cent à 2 décimales (55 % puis 58,25 % : 3.25) : dernières 24 h contre les 24 h d'avant, 10 derniers jours contre les 10 d'avant. null : pas de pari dans l'une des deux périodes. */
  d1: number | null; d10: number | null;
}
type StatProposal = { id: string; createdAt: string; kind?: string; real?: boolean; legs: Array<{ market: string; prob: number; settled?: boolean; won?: boolean; voided?: boolean; fixtureId?: number; selection?: string }> };
const counted = (p: { id: string; createdAt: string }) => p.id.startsWith('pc-') && Date.parse(p.createdAt) >= PC_COUNT_START;

/**
 * Réussite par marché des paris du PC depuis le départ, fictif et réel séparés : paris réglés, un même pari compté une fois.
 * Les deux listes ont les mêmes marchés : un marché sans pari d'un côté y est à 0.
 */
export function marketStats(proposals: StatProposal[], now = Date.now()): { fictif: MarketStat[]; reel: MarketStat[] } {
  const sides = { fictif: new Map<string, Array<{ at: number; won: boolean; prob: number }>>(), reel: new Map<string, Array<{ at: number; won: boolean; prob: number }>>() };
  const seen = new Set<string>();
  for (const p of proposals) {
    if (!counted(p)) continue;
    const side = p.real === false ? 'fictif' : 'reel';
    for (const l of p.legs) {
      const key = `${side}|${l.fixtureId}|${l.market}|${l.selection}|${p.kind}`;
      if (!l.settled || l.voided || seen.has(key)) continue;
      seen.add(key);
      sides[side].set(l.market, [...(sides[side].get(l.market) ?? []), { at: Date.parse(p.createdAt), won: !!l.won, prob: l.prob || 0 }]);
    }
  }
  const markets = [...new Set([...sides.fictif.keys(), ...sides.reel.keys()])];
  const list = (m: typeof sides.fictif, order: string[]): MarketStat[] =>
    order.map((market) => {
      const l = m.get(market) ?? [], n = l.length, won = l.filter((b) => b.won).length;
      const rate = (from: number, to: number) => { const w = l.filter((b) => b.at > now - from * DAY && b.at <= now - to * DAY); return w.length ? w.filter((b) => b.won).length / w.length : null; };
      const change = (days: number) => { const last = rate(days, 0), before = rate(2 * days, days); return last == null || before == null ? null : Math.round((last - before) * 10_000) / 100 || 0; };
      return { market, n, won, predicted: n ? l.reduce((a, b) => a + b.prob, 0) / n : 0, actual: n ? won / n : 0, d1: change(1), d10: change(10) };
    }).sort((x, y) => y.n - x.n);
  const fictif = list(sides.fictif, markets);
  return { fictif, reel: list(sides.reel, fictif.map((r) => r.market)) };
}

/** Paris du PC depuis le départ : placés (= terminés + en attente ; annulés à part), réussis, et part de réussis parmi les terminés (null si aucun), fictif et réel séparés. */
export function pcCounter(proposals: Array<{ id: string; createdAt: string; real?: boolean; legs: Array<{ settled?: boolean; won?: boolean; voided?: boolean }> }>) {
  const count = (real: boolean) => {
    const l = proposals.filter((p) => counted(p) && (p.real !== false) === real && !p.legs.some((x) => x.voided));
    const settled = l.filter((p) => p.legs.every((x) => x.settled)), won = settled.filter((p) => p.legs.every((x) => x.won)).length;
    return { placed: l.length, settled: settled.length, won, rate: settled.length ? won / settled.length : null };
  };
  return { fictif: count(false), reel: count(true) };
}
