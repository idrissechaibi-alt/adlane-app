// Stockage du corpus d'auto-apprentissage (boucle silencieuse).
//
// Trois fichiers, dans le dossier documents de l'app :
//   learning/markers-YYYY-MM-DD.jsonl  -> lignes d'entraînement étiquetées
//   learning/pending.json              -> instantanés en attente d'étiquetage
//   learning/model.json                -> poids appris + bilan des paris papier
//   learning/agent-digest.md           -> résumé lisible injecté aux agents IA
//
// Le format JSONL (une ligne = un JSON) permet d'ajouter des observations en
// continu sans relire/réécrire tout le fichier.

import type { LegProjection } from './deltaLearning';
import { Directory, EncodingType, File, Paths } from 'expo-file-system';

const LEARNING_DIR_NAME = 'learning';

export interface MarkerSet {
  shotsOnTargetHome?: number;
  shotsOnTargetAway?: number;
  shotsTotalHome?: number;
  shotsTotalAway?: number;
  cornersHome?: number;
  cornersAway?: number;
  dangerousAttacksHome?: number;
  dangerousAttacksAway?: number;
  possessionHome?: number;
  cardsHome?: number;
  cardsAway?: number;
  foulsHome?: number;
  foulsAway?: number;
}

/**
 * Marchés suivis dans la courbe d'évolution. Chaque prédiction émise par l'IA
 * est rattachée à l'un d'eux pour qu'on puisse juger sa fiabilité marché par
 * marché, et pas seulement globalement.
 */
export const TRACKED_MARKETS = [
  { key: '1X2', label: 'Victoire (1X2)' },
  { key: 'total_buts', label: 'Total de buts' },
  { key: 'btts', label: 'Les deux marquent' },
  { key: 'buts_1ere_mt', label: 'Buts 1ère mi-temps' },
  { key: 'corners', label: 'Corners' },
  { key: 'cartons', label: 'Cartons jaunes' },
  { key: 'fautes', label: 'Fautes' },
  { key: 'tirs_cadres', label: 'Tirs cadrés (joueur)' },
  { key: 'buts_equipe', label: 'Buts par équipe' },
  { key: 'corners_equipe', label: 'Corners par équipe' },
  { key: 'tirs_equipe', label: 'Tirs cadrés par équipe' },
] as const;

export type TrackedMarket = (typeof TRACKED_MARKETS)[number]['key'];

/** Premier jour de l'app (premiers relevés en direct) : les courbes et la calibration couvrent tout depuis ce jour. */
export const HISTORY_START = '2026-09-21';

/** Nombre de jours entre la création de l'app et aujourd'hui (inclus) : pour lire tout l'historique jour par jour. */
export function historyDays(): number {
  return Math.max(1, Math.ceil((Date.now() - Date.parse(`${HISTORY_START}T00:00:00Z`)) / 86_400_000) + 1);
}

export function marketLabel(key: string): string {
  return TRACKED_MARKETS.find((m) => m.key === key)?.label ?? key;
}

/** Instantané d'un match en cours, pris pendant la 1ère mi-temps. */
export interface MarkerSnapshot {
  ts: string;
  fixtureId: number;
  league: string;
  country: string;
  homeTeam: string;
  awayTeam: string;
  minute: number;
  goalsHome: number;
  goalsAway: number;
  markers: MarkerSet;
  /** true si le match appartient à une ligue sur laquelle l'utilisateur joue. */
  focus?: boolean;
  /**
   * Origine des marqueurs (corners/cartons/tirs) de cet instantané. Absent ou
   * 'api_football' = source structurée vérifiée. 'omniroute' = scrapé par les
   * agents Omniroute pour couvrir les matchs au-delà du quota API-Football —
   * n'est utilisé pour bâtir des règles de calibrage qu'une fois sa fiabilité
   * prouvée par recoupement (voir CrossCheckSample / consolidateLearning).
   */
  source?: 'api_football' | 'omniroute';
}

/** Ce qui s'est réellement produit pendant une fenêtre d'observation. */
export interface EventDeltas {
  goals: number;
  corners: number;
  cards: number;
  fouls: number;
  /** true si la fenêtre a été coupée (mi-temps atteinte avant son terme). */
  truncated: boolean;
}

/**
 * Horizons d'apprentissage, en minutes de jeu.
 * 10 = signal court (alerte immédiate).
 * 25 = fenêtre de pari visée : décision à la 20e, portant jusqu'à la pause.
 */
export const LEARNING_HORIZONS = [10, 25] as const;
export type LearningHorizon = (typeof LEARNING_HORIZONS)[number];

/**
 * Instantané encore ouvert : on cumule ce qui se passe après lui, fenêtre par
 * fenêtre, jusqu'à ce que chaque horizon soit atteint.
 */
export interface PendingObservation extends MarkerSnapshot {
  baselineCorners: number;
  baselineCards: number;
  baselineFouls: number;
  /** Horizon (en minutes, clé texte) -> ce qui s'est produit pendant celui-ci. */
  frozen: Record<string, EventDeltas>;
}

/** Instantané clôturé : toutes les fenêtres sont figées, prêt pour l'apprentissage. */
export interface TrainingRow extends MarkerSnapshot {
  horizons: Record<string, EventDeltas>;
  closedAt: string;
}

export interface PaperBet {
  id: string;
  placedAt: string;
  fixtureId: number;
  league: string;
  country: string;
  /** Cible apprise, ex: 'goals>=1', 'corners>=2', 'cards>=1'. */
  target: string;
  horizon: number;
  selection: string;
  modelProb: number;
  minuteAtPlacement: number;
  settled: boolean;
  won?: boolean;
  settledAt?: string;
}

/** Une règle apprise : un marqueur franchi -> un événement observé derrière. */
export interface MarkerRule {
  /** Ex: 'shots_on_target_total>=4'. */
  marker: string;
  threshold: number;
  /** Ex: 'goals>=1', 'corners>=2'. */
  target: string;
  horizon: number;
  samples: number;
  hitRate: number;
  baseline: number;
  lift: number;
}

/**
 * Ce que l'app a appris d'un marché à force de le voir gagner ou perdre :
 * l'écart entre la probabilité qu'elle annonçait et le taux de réussite
 * réellement constaté. Alimenté par les DEUX pipelines (les paris fictifs
 * fournissent l'essentiel du volume), appliqué aux DEUX.
 */
export interface MarketExpertise {
  market: TrackedMarket;
  samples: number;
  /** Probabilité moyenne annoncée sur ces échantillons. */
  meanPredicted: number;
  /** Taux de réussite réellement observé. */
  hitRate: number;
  /** hitRate / meanPredicted, borné : <1 = le modèle est trop optimiste sur ce marché. */
  calibrationFactor: number;
  /** Calibration fine : par côté du pari, fenêtre et tranche de probabilité. */
  cells?: CalibrationCell[];
  /** Score de Brier des probabilités annoncées (moyenne de (p - résultat)², plus bas = mieux). */
  brier?: number;
  /** 1 - brier / brier d'une prévision constante au taux observé : > 0 = les probabilités
   * annoncées départagent mieux les paris qu'un simple taux moyen ; ≤ 0 = elles n'apportent rien. */
  brierSkill?: number;
}

/** Une case de calibration : ce qui était annoncé vs ce qui s'est passé. */
export interface CalibrationCell {
  /** 'oui'|'non' (côté du pari) + '|' + '1h'|'ft' (fenêtre). */
  segment: string;
  lo: number;
  hi: number;
  samples: number;
  hits: number;
  meanPredicted: number;
  /** Dont paris réels (le reste : fictifs). */
  realSamples: number;
  /** true : meanPredicted est la moyenne des probabilités brutes (avant correction). */
  raw?: boolean;
}

export interface LearnedModel {
  updatedAt: string;
  totalRows: number;
  /** Taux de base par cible et horizon, ex: 'goals>=1@25' -> 0.42. */
  baselines: Record<string, number>;
  markerRules: MarkerRule[];
  paperBets: {
    total: number;
    settled: number;
    won: number;
    hitRate: number;
    /** Facteur de recalibrage : <1 si le modèle est trop optimiste. */
    calibrationFactor: number;
  };
  /** Ligues sur lesquelles l'utilisateur joue réellement (priorité d'apprentissage). */
  focusLeagues: string[];
  /** Expertise empirique par marché, mesurée sur les résultats réellement
   * constatés (PredictionOutcome) — consultée à CHAQUE prédiction. */
  marketExpertise?: MarketExpertise[];
  /** Fiabilité mesurée des marqueurs Omniroute par recoupement avec API-Football. */
  omnirouteTrust?: {
    samples: number;
    agreeRate: number;
    /** true = les lignes 'omniroute' entrent aussi dans les règles de calibrage. */
    trusted: boolean;
  };
}

/**
 * Un recoupement : le même match, au même instant, lu par API-Football (vérité
 * terrain) ET par Omniroute (scraping) — sert à mesurer si Omniroute peut être
 * promu de "couverture supplémentaire" à "source de calibrage à part entière".
 */
export interface CrossCheckSample {
  ts: string;
  fixtureId: number;
  market: 'corners' | 'cards';
  apiFootballValue: number;
  omnirouteValue: number;
  /** Écart jugé acceptable (voir MARKET_TOLERANCE dans liveMarkers.ts). */
  agree: boolean;
}

export function appendCrossCheckSamples(samples: CrossCheckSample[]): void {
  if (samples.length === 0) return;
  const file = fileIn(`crosscheck-${dayKey()}.jsonl`);
  const existing = readTextSafe(file) ?? '';
  const added = samples.map((s) => JSON.stringify(s)).join('\n');
  writeText(file, existing ? `${existing}\n${added}` : added);
}

/** Relit les recoupements des N derniers jours (corpus glissant). */
export function readCrossCheckSamples(days: number = 14): CrossCheckSample[] {
  const samples: CrossCheckSample[] = [];
  for (let i = 0; i < days; i++) {
    const date = new Date(Date.now() - i * 86_400_000);
    const content = readTextSafe(fileIn(`crosscheck-${dayKey(date)}.jsonl`));
    if (!content) continue;
    for (const line of content.split('\n')) {
      if (!line.trim()) continue;
      try {
        samples.push(JSON.parse(line));
      } catch {
        // ligne corrompue : ignorée sans casser la lecture
      }
    }
  }
  return samples;
}

function learningDirectory(): Directory {
  const dir = new Directory(Paths.document, 'app-adlane', LEARNING_DIR_NAME);
  dir.create({ intermediates: true, idempotent: true });
  return dir;
}

function fileIn(name: string): File {
  return new File(learningDirectory(), name);
}

function readTextSafe(file: File): string | null {
  try {
    if (!file.exists) return null;
    return file.textSync();
  } catch {
    return null;
  }
}

function writeText(file: File, content: string): void {
  if (!file.exists) file.create({ intermediates: true });
  file.write(content, { encoding: EncodingType.UTF8 });
}

function dayKey(date: Date = new Date()): string {
  return date.toISOString().split('T')[0];
}

// ==================== LIGNES D'ENTRAÎNEMENT ====================

export function appendTrainingRows(rows: TrainingRow[]): void {
  if (rows.length === 0) return;
  const file = fileIn(`markers-${dayKey()}.jsonl`);
  const existing = readTextSafe(file) ?? '';
  const added = rows.map((r) => JSON.stringify(r)).join('\n');
  writeText(file, existing ? `${existing}\n${added}` : added);
}

/** Relit les lignes des N derniers jours (corpus glissant). */
export function readTrainingRows(days: number = 14): TrainingRow[] {
  const rows: TrainingRow[] = [];
  for (let i = 0; i < days; i++) {
    const date = new Date(Date.now() - i * 86_400_000);
    const content = readTextSafe(fileIn(`markers-${dayKey(date)}.jsonl`));
    if (!content) continue;
    for (const line of content.split('\n')) {
      if (!line.trim()) continue;
      try {
        rows.push(JSON.parse(line));
      } catch {
        // ligne corrompue (écriture interrompue) : on l'ignore sans casser la lecture
      }
    }
  }
  return rows;
}

// ==================== RÉSULTATS DE PRÉDICTIONS (expertise empirique) ====================

/**
 * Une prédiction confrontée à la réalité : ce que le modèle annonçait, ce qui
 * s'est réellement passé. Écrit au règlement de chaque match (dailyReview.ts),
 * relu par autoLearn pour mesurer marché par marché l'écart entre annonce et
 * réalité — c'est cette mesure qui corrige ensuite les prédictions suivantes.
 */
export interface PredictionOutcome {
  ts: string;
  fixtureId: number;
  league: string;
  market: TrackedMarket;
  selection: string;
  predictedProb: number;
  /** Probabilité du modèle avant correction apprise : base de l'apprentissage de la correction. */
  rawProb?: number;
  won: boolean;
  kind: 'minute20' | 'minute60' | 'halftime';
  minute: number;
  /** false = pari fictif de la boucle d'apprentissage. */
  real: boolean;
}

export function appendPredictionOutcomes(outcomes: PredictionOutcome[]): void {
  if (outcomes.length === 0) return;
  const file = fileIn(`outcomes-${dayKey()}.jsonl`);
  const existing = readTextSafe(file) ?? '';
  // Ne réécrit pas ce qui est déjà enregistré (le bilan repasse plusieurs fois par jour sur les mêmes paris).
  const known = new Set(readPredictionOutcomes(2).map((o) => `${outcomeKey(o)}|${o.won}`));
  const fresh = outcomes.filter((o) => {
    const key = `${outcomeKey(o)}|${o.won}`;
    if (known.has(key)) return false;
    known.add(key);
    return true;
  });
  if (fresh.length === 0) return;
  const added = fresh.map((o) => JSON.stringify(o)).join('\n');
  writeText(file, existing ? `${existing}\n${added}` : added);
}

/** Corpus glissant des résultats mesurés (les deux pipelines confondus). */
const outcomeKey = (o: PredictionOutcome) => `${o.fixtureId}|${o.market}|${o.selection}|${o.kind}|${o.real ? 1 : 0}`;

/** Résultats d'un jour, décodés une fois puis gardés en mémoire tant que le fichier du jour ne change pas. */
const outcomeDayCache = new Map<string, { stamp: string; data: PredictionOutcome[] }>();
function readOutcomeDay(day: string): PredictionOutcome[] {
  const file = fileIn(`outcomes-${day}.jsonl`);
  const stamp = fileStamp(file);
  if (!stamp) return [];
  const hit = outcomeDayCache.get(day);
  if (hit && hit.stamp === stamp) return hit.data;
  const content = readTextSafe(file);
  const data: PredictionOutcome[] = [];
  for (const line of (content ?? '').split('\n')) {
    if (!line.trim()) continue;
    try {
      data.push(JSON.parse(line));
    } catch {
      // ligne corrompue : ignorée sans casser la lecture
    }
  }
  outcomeDayCache.set(day, { stamp, data });
  return data;
}

export function readPredictionOutcomes(days: number = 30): PredictionOutcome[] {
  const outcomes: PredictionOutcome[] = [];
  // Un même pari (match, marché, sélection, checkpoint) n'est compté qu'une fois, même si le bilan l'a enregistré à plusieurs passages.
  const seen = new Map<string, number>();
  // Du plus ancien au plus récent : une correction écrite plus tard l'emporte toujours.
  for (let i = days - 1; i >= 0; i--) {
    const date = new Date(Date.now() - i * 86_400_000);
    for (const o of readOutcomeDay(dayKey(date))) {
      const key = outcomeKey(o);
      // Une correction (même pari, verdict rectifié) remplace l'ancienne valeur.
      const at = seen.get(key);
      if (at != null) {
        outcomes[at] = o;
        continue;
      }
      seen.set(key, outcomes.length);
      outcomes.push(o);
    }
  }
  return outcomes;
}

// ==================== INSTANTANÉS EN ATTENTE ====================

export function readPendingSnapshots(): PendingObservation[] {
  const content = readTextSafe(fileIn('pending.json'));
  if (!content) return [];
  try {
    return JSON.parse(content);
  } catch {
    return [];
  }
}

export function writePendingSnapshots(snapshots: PendingObservation[]): void {
  writeText(fileIn('pending.json'), JSON.stringify(snapshots));
}

// ==================== PARIS PAPIER (boucle silencieuse) ====================

export function readPaperBets(): PaperBet[] {
  const content = readTextSafe(fileIn('paper-bets.json'));
  if (!content) return [];
  try {
    return JSON.parse(content);
  } catch {
    return [];
  }
}

// ==================== COMPTEURS CUMULÉS ====================
// Les fichiers sont des fenêtres glissantes (1000 paris du modèle, 2000 paris fictifs, 48 h) : leur
// taille plafonne. Les compteurs affichés, eux, cumulent tout ce qui a été placé / réglé / gagné.

interface CumulativeCounter { total: number; settled: number; won: number; fixtures: number[] }
type Counters = { paper: CumulativeCounter; fictional: CumulativeCounter };
const COUNTER_FIXTURES_MAX = 50_000;

function readCounters(): Partial<Counters> {
  const content = readTextSafe(fileIn('counters.json'));
  if (!content) return {};
  try { return JSON.parse(content); } catch { return {}; }
}

/** Met à jour un compteur cumulé d'après le changement entre l'ancien et le nouveau contenu du fichier. */
function bumpCounter(
  key: keyof Counters,
  previous: Array<{ id: string; fixtureId: number; settled: boolean; won: boolean }>,
  next: Array<{ id: string; fixtureId: number; settled: boolean; won: boolean }>
): void {
  try {
    const counters = readCounters();
    let c = counters[key];
    if (!c) {
      // Première fois : on part de ce que le fichier contient déjà.
      c = { total: previous.length, settled: previous.filter((x) => x.settled).length, won: previous.filter((x) => x.settled && x.won).length, fixtures: Array.from(new Set(previous.map((x) => x.fixtureId))) };
    }
    const before = new Map(previous.map((x) => [x.id, x]));
    const fixtures = new Set(c.fixtures);
    for (const item of next) {
      const old = before.get(item.id);
      if (!old) c.total += 1;
      if (item.settled && !old?.settled) {
        c.settled += 1;
        if (item.won) c.won += 1;
      }
      fixtures.add(item.fixtureId);
    }
    c.fixtures = Array.from(fixtures).slice(-COUNTER_FIXTURES_MAX);
    counters[key] = c;
    writeText(fileIn('counters.json'), JSON.stringify(counters));
  } catch {
    // compteur informatif : jamais bloquant
  }
}

/** Totaux cumulés (au-delà de la fenêtre glissante des fichiers) ; null si pas encore suivis. */
export function readCumulativeCounts(key: 'paper' | 'fictional'): { total: number; settled: number; won: number; matches: number } | null {
  const c = readCounters()[key];
  return c ? { total: c.total, settled: c.settled, won: c.won, matches: c.fixtures.length } : null;
}

export function writePaperBets(bets: PaperBet[]): void {
  bumpCounter('paper', readPaperBets().map((b) => ({ id: b.id, fixtureId: b.fixtureId, settled: b.settled, won: !!b.won })), bets.map((b) => ({ id: b.id, fixtureId: b.fixtureId, settled: b.settled, won: !!b.won })));
  // Aucun plafond : tout l'historique est conservé (demande explicite).
  writeText(fileIn('paper-bets.json'), JSON.stringify(bets));
}

// ==================== NOTES D'ENRICHISSEMENT (matchs suivis) ====================

/** Contexte récolté par Gemini/Google et/ou Omniroute sur un match suivi. */
export interface FocusNote {
  fixtureId: number;
  league: string;
  homeTeam: string;
  awayTeam: string;
  collectedAt: string;
  googleContext?: string;
  googleSources?: Array<{ title: string; url: string }>;
  omnirouteContext?: string;
  omnirouteAgent?: string;
}

export function readFocusNotes(): FocusNote[] {
  const content = readTextSafe(fileIn('focus-notes.json'));
  if (!content) return [];
  try {
    return JSON.parse(content);
  } catch {
    return [];
  }
}

export function writeFocusNotes(notes: FocusNote[]): void {
  // On ne garde qu'une fenêtre glissante : ces notes périment vite.
  const cutoff = Date.now() - 12 * 3_600_000;
  const fresh = notes.filter((n) => new Date(n.collectedAt).getTime() > cutoff);
  writeText(fileIn('focus-notes.json'), JSON.stringify(fresh.slice(-100)));
}

// ==================== PROPOSITIONS EN COURS DE MATCH ====================

/** Combo proposé en direct (20e minute, ou mi-temps). */
/**
 * Une jambe porte toujours sa PROPRE identité de match : un pari simple n'a
 * qu'une jambe (1 match), un combo en a plusieurs, chacune sur un match
 * DIFFÉRENT du même créneau horaire (jamais plusieurs marchés du même match
 * combinés ensemble — voir inPlayCombos.ts).
 */
export interface InPlayProposalLeg {
  /** Marché suivi auquel cette jambe est rattachée (voir TRACKED_MARKETS). */
  market: TrackedMarket;
  selection: string;
  prob: number;
  /** Probabilité du modèle avant correction apprise (absente des propositions d'avant le 02/11). */
  rawProb?: number;
  evidence: string;
  /** Rempli au bilan de minuit : la jambe est-elle passée ? */
  /** Annulé : toujours sans verdict 48 h après le pari (stat introuvable). Exclu des courbes et de la calibration. */
  voided?: boolean;
  settled?: boolean;
  won?: boolean;
  fixtureId: number;
  league: string;
  homeTeam: string;
  awayTeam: string;
  scoreLabel: string;
  /** Valeur projetée vs réelle (marchés de comptage) — voir deltaLearning.ts. */
  projection?: LegProjection;
  /** Prix Polymarket du même pari au moment de la proposition (lecture seule, sert à comparer : jamais utilisé dans le calcul). */
  poly?: { p: number; volume: number };
  /** Cote estimée sous le plancher : à poser seulement quand la cote du bookmaker atteint ce minimum. */
  waitForOdds?: { min: number; estimated: number };
  /** Cote estimée au moment de la proposition (celle qui a servi au filtre du plancher) : affichée telle quelle. */
  estOdds?: number;
  /** Dernière cote bookmaker saisie à la main pour ce pari. */
  bookOdds?: number;
}

/** Cote retenue pour un pari : bookmaker saisie, sinon estimée à la création (bet365 si lue), sinon cote juste 1/proba. */
export function legOdds(leg: { bookOdds?: number; estOdds?: number; prob: number }): number {
  return leg.bookOdds ?? leg.estOdds ?? (leg.prob > 0 ? 1 / leg.prob : 0);
}

/** Seuls les paris à cote ≥ 1,40 (jouables) comptent dans les courbes. */
export const CURVE_MIN_ODDS = 1.4;

/** Mémorise la cote bookmaker saisie pour un pari à une jambe. */
export function setLegBookOdds(proposalId: string, odds: number): void {
  const all = readInPlayProposals();
  const p = all.find((x) => x.id === proposalId);
  if (!p || p.legs.length !== 1) return;
  p.legs[0].bookOdds = odds;
  writeInPlayProposals(all);
}

export interface InPlayProposal {
  id: string;
  /** 'halftime' conservé pour la compatibilité des enregistrements existants (moniteur retiré). */
  kind: 'minute20' | 'minute60' | 'halftime';
  createdAt: string;
  minute: number;
  /** Fenêtre couverte, en clair ("20e → 45e", "2ème mi-temps + fin de match"). */
  window: string;
  legs: InPlayProposalLeg[];
  combinedProb: number;
  /** true une fois la journée close et les jambes réglées. */
  reviewed?: boolean;
  /**
   * true (ou absent, pour les enregistrements créés avant ce champ) = pari
   * réel sur l'un des 5 grands championnats, construit avec toutes les
   * ressources disponibles (cotes, APIs payantes). false = pari FICTIF, sur
   * n'importe quel match européen suivi, construit uniquement avec des
   * ressources libres de droit — sert seulement à nourrir la boucle
   * d'auto-apprentissage, jamais notifié ni affiché comme un vrai pari.
   */
  real?: boolean;
  /** Stratégie "SI… ALORS" qui a déclenché ce pari (voir strategies.ts). */
  strategy?: string;
}

/** Réussite des paris de comptage selon que la tendance des deux équipes (fichiers de stats) a servi ou non au calcul. */
export interface TrendReportRow {
  label: string;
  real: boolean;
  withTrend: { n: number; won: number; predicted: number };
  withoutTrend: { n: number; won: number; predicted: number };
}

export function getTrendReport(): TrendReportRow[] {
  const acc = (real: boolean) => {
    const w = { n: 0, won: 0, predicted: 0 };
    const o = { n: 0, won: 0, predicted: 0 };
    for (const p of readInPlayProposals()) {
      if ((p.real !== false) !== real) continue;
      for (const l of p.legs) {
        if (!l.settled || l.voided || !l.projection || legOdds(l) < CURVE_MIN_ODDS) continue; // marchés de comptage seulement
        const t = l.evidence.includes('Tendance des deux équipes') ? w : o;
        t.n++;
        t.predicted += l.prob;
        if (l.won) t.won++;
      }
    }
    return { withTrend: w, withoutTrend: o };
  };
  return [{ label: 'Pipe réel', real: true, ...acc(true) }, { label: 'Fictif', real: false, ...acc(false) }];
}

/** Paris de l'app qui avaient un prix Polymarket : qui avait raison, l'app ou le marché ? (lecture seule, aucun effet sur les paris). */
export function getPolyReport(): { n: number; won: number; brierApp: number; brierPoly: number; tiers: { label: string; n: number; poly: number; hit: number }[] } {
  const rows: { app: number; poly: number; vol: number; y: number }[] = [];
  for (const p of readInPlayProposals()) {
    for (const l of p.legs) {
      if (l.settled && !l.voided && l.poly) rows.push({ app: l.prob, poly: l.poly.p, vol: l.poly.volume, y: l.won ? 1 : 0 });
    }
  }
  const n = rows.length;
  const avg = (f: (r: (typeof rows)[number]) => number, g = rows) => (g.length ? g.reduce((a, r) => a + f(r), 0) / g.length : 0);
  const tiers = [[0, 20_000, 'moins de 20 k$'], [20_000, 100_000, '20 à 100 k$'], [100_000, Infinity, 'plus de 100 k$']].map(([lo, hi, label]) => {
    const g = rows.filter((r) => r.vol >= (lo as number) && r.vol < (hi as number));
    return { label: label as string, n: g.length, poly: avg((r) => r.poly, g), hit: avg((r) => r.y, g) };
  });
  return { n, won: rows.filter((r) => r.y).length, brierApp: avg((r) => (r.app - r.y) ** 2), brierPoly: avg((r) => (r.poly - r.y) ** 2), tiers };
}

// ==================== COURBE D'ÉVOLUTION PAR MARCHÉ ====================

/** Un point de courbe : une journée, un marché. */
export interface MarketDayPoint {
  date: string;
  market: TrackedMarket;
  predictions: number;
  correct: number;
  hitRate: number;
  /** Probabilité moyenne annoncée ce jour-là (pour juger la calibration). */
  meanPredicted: number;
}

export function readMarketSeries(): MarketDayPoint[] {
  const content = readTextSafe(fileIn('market-series.json'));
  if (!content) return [];
  try {
    return JSON.parse(content);
  } catch {
    return [];
  }
}

export function writeMarketSeries(points: MarketDayPoint[]): void {
  writeText(fileIn('market-series.json'), JSON.stringify(points));
}

// Séries SÉPARÉES réel/fictif — uniquement pour l'affichage comparatif
// (EvolutionScreen) : measurer "à l'œil" l'évolution de la boucle
// d'auto-apprentissage face au pipeline réel. N'alimente jamais autoLearn ni
// applyMarketExpertise, qui continuent de consulter market-series.json
// (réel + fictif combinés, par conception, pour plus d'échantillon — voir
// dailyDigest.ts). Deux fichiers séparés plutôt qu'un champ `real` sur
// MarketDayPoint : ça aurait changé la forme lue par le code de calibrage
// existant pour un besoin qui ne concerne que l'écran.

export function readMarketSeriesReal(): MarketDayPoint[] {
  const content = readTextSafe(fileIn('market-series-real.json'));
  if (!content) return [];
  try {
    return JSON.parse(content);
  } catch {
    return [];
  }
}

export function writeMarketSeriesReal(points: MarketDayPoint[]): void {
  writeText(fileIn('market-series-real.json'), JSON.stringify(points));
}

export function readMarketSeriesFictional(): MarketDayPoint[] {
  const content = readTextSafe(fileIn('market-series-fictional.json'));
  if (!content) return [];
  try {
    return JSON.parse(content);
  } catch {
    return [];
  }
}

export function writeMarketSeriesFictional(points: MarketDayPoint[]): void {
  writeText(fileIn('market-series-fictional.json'), JSON.stringify(points));
}

// ==================== TAUX D'ERREUR GLOBAL, PAR JOUR ====================
//
// Un instantané quotidien du taux de réussite CUMULÉ des paris papier
// (model.paperBets.hitRate), pris à chaque consolidation (fin de chaque tour
// de fond — fiable, contrairement au bilan de minuit qui dépend du
// règlement des scores finaux via Omniroute, plus fragile). Sert UNIQUEMENT
// à répondre à "quel est le taux d'erreur actuel, et son évolution depuis
// hier" sans attendre que les courbes par marché (MarketDayPoint) aient un
// cycle de règlement réussi — une question plus simple, sur des données déjà
// disponibles et déjà fiables.

export interface DailyAccuracySnapshot {
  date: string;
  hitRate: number;
  total: number;
  won: number;
}

export function readAccuracySnapshots(): DailyAccuracySnapshot[] {
  const content = readTextSafe(fileIn('accuracy-snapshots.json'));
  if (!content) return [];
  try {
    return JSON.parse(content);
  } catch {
    return [];
  }
}

/** Remplace l'instantané du jour s'il existe déjà (idempotent sur plusieurs
 * tours du même jour). Tout l'historique est gardé, depuis la création de l'app. */
export function recordAccuracySnapshot(snapshot: DailyAccuracySnapshot): void {
  const existing = readAccuracySnapshots();
  const withoutToday = existing.filter((s) => s.date !== snapshot.date);
  const updated = [...withoutToday, snapshot].sort((a, b) => a.date.localeCompare(b.date));
  writeText(fileIn('accuracy-snapshots.json'), JSON.stringify(updated));
}

// Fichier des propositions : plus de 10 Mo. Le relire et le décoder à chaque appel (une vingtaine d'endroits) bloquait
// l'interface plusieurs secondes. Gardé décodé en mémoire tant que le fichier n'a pas changé (taille + date de
// modification, lues sans ouvrir le fichier) : un écran qui s'ouvre ne le décode plus qu'une fois.
let proposalsCache: { stamp: string; data: InPlayProposal[]; flat: FlatFictional[] } | null = null;
type FlatFictional = { id: string; fixtureId: number; settled: boolean; won: boolean };
// Valeurs comptées (compteurs cumulés), figées au moment de la lecture : les appelants modifient parfois les objets lus
// avant de les réécrire, la comparaison « avant / après » doit porter sur l'état réellement enregistré.
const flatFictional = (list: InPlayProposal[]): FlatFictional[] =>
  list.filter((p) => p.real === false).map((p) => ({ id: p.id, fixtureId: p.legs[0]?.fixtureId ?? 0, settled: !!p.legs[0]?.settled, won: !!p.legs[0]?.won }));
function fileStamp(file: File): string | null {
  try {
    if (!file.exists) return null;
    return `${file.size}|${file.modificationTime ?? ''}`;
  } catch {
    return null;
  }
}

export function readInPlayProposals(): InPlayProposal[] {
  const file = fileIn('inplay-proposals.json');
  const stamp = fileStamp(file);
  if (!stamp) return [];
  if (proposalsCache && proposalsCache.stamp === stamp) return proposalsCache.data;
  const content = readTextSafe(file);
  if (!content) return [];
  try {
    const data: InPlayProposal[] = JSON.parse(content);
    proposalsCache = { stamp, data, flat: flatFictional(data) };
    return data;
  } catch {
    return [];
  }
}

export function writeInPlayProposals(proposals: InPlayProposal[]): void {
  // Aucun plafond ni purge (demande explicite : tout l'historique reste visible, même à 23 000 paris).
  // Seule économie : au-delà de 48 h, le texte d'argumentation est allégé ;
  // le pari, sa probabilité, son règlement et sa projection restent entiers.
  const cutoff = Date.now() - 48 * 3_600_000;
  const compact = (p: InPlayProposal): InPlayProposal =>
    new Date(p.createdAt).getTime() > cutoff
      ? p
      : { ...p, legs: p.legs.map((l) => ({ ...l, evidence: l.evidence ? l.evidence.slice(0, 120) : l.evidence })) };
  readInPlayProposals(); // garantit l'instantané de l'état enregistré
  bumpCounter('fictional', proposalsCache?.flat ?? [], flatFictional(proposals));
  const file = fileIn('inplay-proposals.json');
  const compacted = proposals.map(compact);
  writeText(file, JSON.stringify(compacted));
  const stamp = fileStamp(file);
  proposalsCache = stamp ? { stamp, data: compacted, flat: flatFictional(compacted) } : null;
}

// ==================== MODÈLE APPRIS + DIGEST AGENTS ====================

export function readLearnedModel(): LearnedModel | null {
  const content = readTextSafe(fileIn('model.json'));
  if (!content) return null;
  try {
    return JSON.parse(content);
  } catch {
    return null;
  }
}

export function writeLearnedModel(model: LearnedModel): void {
  writeText(fileIn('model.json'), JSON.stringify(model, null, 2));
}

export function writeAgentDigest(markdown: string): void {
  writeText(fileIn('agent-digest.md'), markdown);
}

export function readAgentDigest(): string | null {
  return readTextSafe(fileIn('agent-digest.md'));
}

/** Chemin du dossier, pour la synchronisation GitHub et le débogage. */
/** Tous les fichiers d'apprentissage (nom + texte) — pour la sauvegarde complète vers GitHub. */
export function readAllLearningFiles(): Array<{ name: string; text: string }> {
  const out: Array<{ name: string; text: string }> = [];
  try {
    for (const entry of learningDirectory().list()) {
      if (!(entry instanceof File)) continue;
      const text = readTextSafe(entry);
      if (text && text.length > 2) out.push({ name: entry.name, text });
    }
  } catch {
    // dossier illisible : rien à sauvegarder
  }
  return out;
}

export function learningDirectoryUri(): string {
  return learningDirectory().uri;
}

// ==================== ANALYSES SCOUTING IA (bilan vs réalité) ====================

export interface ScoutingRecordLeg {
  market: string;
  selection: string;
  estimated_prob: number;
}

/** Une analyse Scouting IA (Gemini/pool gratuit/Omniroute), en attente de confrontation au résultat réel. */
export interface ScoutingRecord {
  id: string; // même id que ScheduledMatchDetail ("m-<id football-data.org>")
  homeTeam: string;
  awayTeam: string;
  league: string;
  /** Code football-data.org (ex: "PL"), pour retrouver les stats corners/cartons dans Football-Data.co.uk. */
  leagueId: string;
  kickoff_utc: string;
  analyzedAt: string;
  engine: string;
  legs: ScoutingRecordLeg[];
  reviewed: boolean;
  outcome?: {
    goalsHome: number;
    goalsAway: number;
    htHome: number;
    htAway: number;
    /** Uniquement les jambes qu'un score final permet de trancher avec confiance (voir scoutingReview.ts). */
    settledLegs: Array<ScoutingRecordLeg & { correct: boolean }>;
  };
}

export function readScoutingRecords(): ScoutingRecord[] {
  const content = readTextSafe(fileIn('scouting-records.json'));
  if (!content) return [];
  try {
    return JSON.parse(content);
  } catch {
    return [];
  }
}

export function writeScoutingRecords(records: ScoutingRecord[]): void {
  // Corpus glissant : 60 jours suffisent largement pour juger la fiabilité récente.
  const cutoff = Date.now() - 60 * 24 * 3_600_000;
  const fresh = records.filter((r) => new Date(r.analyzedAt).getTime() > cutoff);
  writeText(fileIn('scouting-records.json'), JSON.stringify(fresh));
}

/** Remplace un fichier d'apprentissage par la version du serveur PC (relecture des résultats sur le téléphone). */
export function replaceLearningFile(name: string, text: string): void {
  writeText(fileIn(name), text);
}
