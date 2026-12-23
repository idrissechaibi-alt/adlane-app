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

/** Anciens paris posés hors direct : leur code de marché → celui des propositions. */
const MARKET_TO_TRACKED: Record<Market, string> = {
  '1X2': '1X2', OU_2_5: 'total_buts', BTTS: 'btts', '1ere_mi_temps': 'buts_1ere_mt',
  corners: 'corners', cards: 'cartons', fouls: 'fautes', shots_on_target: 'tirs_cadres', saves: 'Arrêts du gardien',
};

export interface MarketStat { market: string; n: number; won: number; /** Moyennes entre 0 et 1. */ predicted: number; actual: number }
type StatProposal = { kind?: string; real?: boolean; legs: Array<{ market: string; prob: number; settled?: boolean; won?: boolean; voided?: boolean; fixtureId?: number; selection?: string }> };

/**
 * Réussite par marché sur tout l'historique, fictif et réel séparés : paris réglés (jambe par jambe), un même pari compté
 * une fois. Les anciens paris posés hors direct comptent dans le réel ; ceux posés en direct (« live-… ») y sont déjà par
 * leur proposition.
 */
export function marketStats(bets: Bet[], proposals: StatProposal[]): { fictif: MarketStat[]; reel: MarketStat[] } {
  const sums = { fictif: new Map<string, { n: number; won: number; prob: number }>(), reel: new Map<string, { n: number; won: number; prob: number }>() };
  const add = (side: 'fictif' | 'reel', market: string, won: boolean, prob: number) => {
    const e = sums[side].get(market) ?? { n: 0, won: 0, prob: 0 };
    e.n += 1;
    if (won) e.won += 1;
    e.prob += prob || 0;
    sums[side].set(market, e);
  };
  for (const bet of bets) {
    if (bet.id.startsWith('live-') || bet.excluded_from_pnl || !['won', 'lost'].includes(bet.status)) continue;
    for (const leg of bet.legs) if (!leg.is_void) add('reel', MARKET_TO_TRACKED[leg.market] ?? leg.market, leg.result === 'won', leg.estimated_prob ?? 0);
  }
  const seen = new Set<string>();
  for (const p of proposals) {
    const side = p.real === false ? 'fictif' : 'reel';
    for (const l of p.legs) {
      const key = `${side}|${l.fixtureId}|${l.market}|${l.selection}|${p.kind}`;
      if (!l.settled || l.voided || seen.has(key)) continue;
      seen.add(key);
      add(side, l.market, !!l.won, l.prob);
    }
  }
  const list = (m: Map<string, { n: number; won: number; prob: number }>): MarketStat[] =>
    [...m].map(([market, e]) => ({ market, n: e.n, won: e.won, predicted: e.prob / e.n, actual: e.won / e.n })).sort((x, y) => y.n - x.n);
  return { fictif: list(sums.fictif), reel: list(sums.reel) };
}

/** Départ du compteur de la nouvelle méthode (paris du PC), demandé par l'utilisateur le 23/12 à 15 h 50. */
export const PC_COUNT_START = Date.parse('2026-12-23T14:50:00Z');

/** Paris du PC depuis ce départ : combien placés, combien réussis, fictif et réel séparés. */
export function pcCounter(proposals: Array<{ id: string; createdAt: string; real?: boolean; legs: Array<{ settled?: boolean; won?: boolean }> }>) {
  const count = (real: boolean) => {
    const l = proposals.filter((p) => p.id.startsWith('pc-') && (p.real !== false) === real && Date.parse(p.createdAt) >= PC_COUNT_START);
    return { placed: l.length, won: l.filter((p) => p.legs.every((x) => x.settled && x.won)).length };
  };
  return { fictif: count(false), reel: count(true) };
}
