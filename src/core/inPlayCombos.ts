// Scan en direct — le match est SUIVI, pas photographié : la surveillance
// commence au coup d'envoi et se poursuit jusqu'au point de décision, de sorte
// que le pronostic s'appuie sur l'évolution réelle de la rencontre.
//
//   - Du coup d'envoi à la 20e minute : relevés réguliers (score, tirs cadrés,
//     corners, cartons). À la 20e, pronostics sur le but en 1ère MT, les
//     corners et cartons de la période (projetés au RYTHME constaté entre les
//     relevés, pas à la moyenne depuis le coup d'envoi), plus BTTS et total du
//     match entier.
//   - De la mi-temps à la 60e minute : la surveillance reprend, puis
//     pronostics sur le reste du match (résultat, BTTS, total buts).
//   - En fin de match : chaque jambe est confrontée au score réel et le
//     résultat repart dans la boucle d'apprentissage (voir dailyReview.ts).
//
// DEUX pipelines séparés, sur le même principe mais des ressources et une
// présentation différentes (demande explicite) :
//
//   A) Paris RÉELS — les 5 grands championnats seulement, ceux sur lesquels
//      de l'argent réel est misé. Utilise TOUTES les ressources disponibles
//      (cotes de marché, Football-Data.co.uk, mémoire d'auto-apprentissage,
//      contexte déjà collecté). Présentation calquée sur l'ancien Planning
//      du Jour : par CRÉNEAU HORAIRE (pas par match isolé) — un créneau de
//      moins de 3 matchs propose un pari SIMPLE par match (sa meilleure
//      jambe) ; un créneau de 3 matchs ou plus propose des COMBOS de 3
//      jambes (une par match DIFFÉRENT du créneau, jamais plusieurs marchés
//      du même match combinés ensemble), jusqu'à 2 combos par créneau et par
//      checkpoint. Seules ces propositions sont notifiées et affichées dans
//      "Combos en direct du jour".
//   B) Paris FICTIFS — tout l'univers de matchs suivi (matchUniverse, ~28
//      pays), UNIQUEMENT avec des ressources GRATUITES (aucune cote, aucune
//      API payante) : Football-Data.co.uk pour les buts attendus ET les
//      corners/cartons quand le championnat y est couvert (cinq grands
//      championnats aujourd'hui), et Omniroute en repli pour les buts
//      attendus partout ailleurs (auto-hébergé, sans quota — élargit la
//      couverture gratuitement plutôt que de laisser tout le reste de
//      l'univers sans aucune estimation). AUCUN combo : une batterie de
//      paris SIMPLES indépendants, un par marché qualifié (le maximum
//      possible), pour comparer estimation vs réalité marché par marché et
//      affûter le modèle utilisé ensuite sur les vrais matchs. Jamais
//      notifié, jamais affiché comme un vrai pari. Retraite aussi les
//      matchs déjà couverts par le pipeline réel (dédoublonnage indépendant).
//
// Dans les deux cas, les probabilités sont TOUJOURS calculées
// statistiquement (poisson.ts), jamais devinées par une IA — seule l'ENTRÉE
// du modèle (les buts attendus avant-match) peut venir d'Omniroute quand
// aucun historique gratuit n'existe pour ce championnat ; le calcul de
// probabilité lui-même reste toujours le même Poisson recalibré en direct.
// Pour le pipeline réel, Omniroute enrichit en plus le raisonnement de
// chaque jambe avec le contexte disponible — il ne touche jamais aux
// chiffres.

import { getDailyPlan, todayLocalDateString } from './scheduler';
import { buildScheduledMatches, ScheduledMatch } from './dailyWorkflow';
import { ScheduledMatchDetail } from '../types/database';
import { LiveFixture, LiveFixtureDetail, fetchOmnirouteMatchStatus, isSyntheticFixtureId, syntheticFixtureId } from './halftimeMonitor';
import { getHistoricalPriors } from './footballDataCoUk';
import { noteSituation, situationFeatures } from './situation';
import { MatchTrend, TREND_WEIGHT, TrendKey, blendExpectedGoals, getMatchTrend, trendVerdict } from './teamStats';
import {
  FictionalMatch,
  MatchSample,
  ensureFictionalDailyProgram,
  readStoredFictionalProgram,
  readCheckedCheckpoints,
  readMatchTimelines,
  writeCheckedCheckpoints,
  writeMatchTimelines,
} from './fictionalProgram';
import {
  estimateRemainingMatchMarket,
  estimateRemainingFirstHalfMarket,
  remainingFirstHalfEventFraction,
  remainingMatchEventFraction,
  poissonOverProb,
  pickHighestConfidentOverLine,
  SecondHalfMarket,
  LiveMatchStats,
} from './poisson';
import { applyMarketExpertise, getAgentLearningDigest, scoreAllTargets } from './autoLearn';
import { getFocusNoteByTeams, renderFocusNote, loadOmnirouteConfig } from './focusEnrichment';
import { askOmnirouteLight, askOmnirouteUsable } from './omniroute';
import { fetchMarkers } from './liveMarkers';
import { API_FOOTBALL_RESERVE, spendDirectBudget } from './requestBudget';
import { getAPIConfig, incrementRequestCount } from '../api/multiAPIManager';
import {
  InPlayProposal,
  InPlayProposalLeg,
  PendingObservation,
  TrackedMarket,
  readInPlayProposals,
  readLearnedModel,
  readPendingSnapshots,
  writeInPlayProposals,
} from './learnStore';
import { sendLocalNotification } from './notifications';
import { normalizeTeamName, namesLikelyMatch } from './teamNameMatch';
import { recordShadowVerdict, samplesFor, weightedCoachAdjust } from './coaches/coachDesk';
import { runCoachAnalysis, analysisKey, getAnalysis } from './coaches/coachAnalysis';
import { OmnirouteConfig } from '../types';
import { mapWithConcurrency } from './concurrency';
import { RefereeInfo, hubDateKey, hubKnowsMatch, hubLiveStatus, hubReferee, hubStats } from '../api/footballDataAPIs/liveDataHub';
import { playerShotLegs } from './playerShots';
import { appendLiveStatsSample, buildLiveSample, hasLiveStats, noteLiveStatsScan } from './liveStatsStore';
import { getOpeningProbabilities } from '../api/footballDataAPIs/refOdds';
import { digestFinishedMatches } from './matchDigest';
import { AdvancedPoint, advancedOf, patternAdjust } from './patternEngine';
import { ComboLeg, bestValidatedRecipe, pickCombos } from './comboTrainer';
import { fetchRepoJson } from './gitAutoSync';
import { getLineupCheck, runLineupChecks } from './lineupCheck';
import { hubHeatmap, hubPlayerShots } from '../api/footballDataAPIs/liveDataHub';
import { saveLivePlayers } from './liveStatsStore';
import { canonicalTeam } from './teamRegistry';
import { StrategyContext, evaluateStrategies, oddsFromExpectedGoals } from './strategies';
import { SofaPeriodStats } from '../api/footballDataAPIs/sofaScore';
import { DeltaUnit, LegProjection, PLAUSIBLE_MAX, describeCorrection, ensureDeltaSamplesLoaded, flushShadowProjections, getDeltaCorrection, projectFullMatchCount, recordShadowProjection, factorForRemaining, situationMultiplier } from './deltaLearning';
import { getRefOdds, legLineOffered, refOddsForLeg } from '../api/footballDataAPIs/refOdds';
import { polyForLeg, refreshPolymarket } from './polymarket';
import { backupTotalGoalsOdds } from '../api/footballDataAPIs/backupOdds';
import { ensureRefCorrections, recordRefComparison } from './oddsLoop';
import { toX1Odds, CountInfo, MIN_ESTIMATED_ODDS, OddsContext, ensureOddsLoaded, estimateLegOdds, featuresOf, parseLine, setOddsWatch } from './oddsLearning';
import { ensureLineLimitsLoaded, ensureMarketOffLoaded, isMarketOff, lineAvailability } from './lineLimits';
import { RemovalReason, addRemoved, ensureRemovedLoaded, isLegRemoved, legShapeKey, removedOddsFactor } from './removedBets';
import { atLeastProb, pickHighestOverLine, pickLowestUnderLine } from './countModel';
import AsyncStorage from './kvStore';
import { matchesForDate, isWithinBreakWindow } from './internationalBreak';
import { INTERNATIONAL_BREAK_CALENDAR } from '../data/internationalBreakCalendar';
import { sendInternationalBreakCalendarNow } from './internationalBreakNotify';
import { fetchSportmonksInPlayMatches, SportmonksInPlayMatch } from '../api/footballDataAPIs/sportmonks';
import {
  getInPlayMatches as fetchSofaScoreInPlayMatches,
  SofaScoreInPlayMatch,
  fetchSofaEvent,
  fetchSofaStats,
  getSofaEventId,
} from '../api/footballDataAPIs/sofaScore';

// Fenêtres larges : la tâche de fond n'est réveillée par Android qu'environ
// toutes les 30-40 min ; avec 6 minutes de fenêtre, la plupart des matchs
// passaient le checkpoint sans jamais être vus (aucune prédiction à la 60e).
// Les jambes se projettent depuis la minute réelle, quelle qu'elle soit.
const CHECKPOINT20_MIN_MINUTE = 15;
const CHECKPOINT20_MAX_MINUTE = 35;
const CHECKPOINT60_MIN_MINUTE = 55;
const CHECKPOINT60_MAX_MINUTE = 70;
/** Matchs rejoués au plus par tour (rattrapage depuis la collecte du serveur PC). */
const MAX_REPLAYS_PER_TICK = 80;

/** Matchs fictifs vérifiés par tour : le statut vient d'abord des sources
 * live gratuites (rapides, en cache), les fournisseurs IA seulement en repli. */
const MAX_FICTIONAL_CHECKS_PER_TICK = 60;
/** Vérifications fictives en vol simultanément pendant un tour : assez pour
 * accélérer nettement le bouton play (25 candidats à concurrence 6 ~ 4-5x plus
 * vite qu'en séquentiel), assez peu pour ne pas saturer le serveur Omniroute
 * auto-hébergé. */
const FICTIONAL_CHECK_CONCURRENCY = 6;
/** En dessous, le rythme observé (corners/cartons par minute) porte trop peu
 * d'information pour extrapoler quoi que ce soit. */
const MIN_MINUTES_FOR_PACE_PROJECTION = 15;
/** Délai minimum entre deux relevés d'un même match pendant la surveillance :
 * la boucle de premier plan repasse toutes les 3 minutes, inutile de
 * réinterroger un agent aussi souvent pour le même match. */
const MIN_MINUTES_BETWEEN_SAMPLES = 6;
/** Statuts considérés comme match terminé (API-Football) — utilisés pour
 * savoir quand arrêter la surveillance de fin de match ET, côté bilan de
 * minuit (dailyReview.ts), pour extraire un score final directement du
 * relevé déjà enregistré ici, sans la moindre recherche Omniroute. */
const FINISHED_STATUSES = new Set(['FT', 'AET', 'PEN', 'AWD', 'WO']);
/** Borne (minutes écoulées depuis le coup d'envoi) jusqu'à laquelle on
 * continue de surveiller un match APRÈS ses deux checkpoints, dans le seul
 * but d'y capter un relevé "terminé" : couvre la mi-temps, les arrêts de jeu
 * et une éventuelle prolongation. Sans cette troisième fenêtre, le suivi
 * s'arrêtait net à 92 min écoulées (voir inSecondWatch) — bien avant la fin
 * de la plupart des matchs — et le bilan de minuit n'avait alors plus AUCUN
 * moyen fiable de régler un pari fictif (fixtureId synthétique, jamais connu
 * d'API-Football ; le repli par recherche Omniroute est lui peu fiable sur
 * des divisions obscures/jeunes). */
const FINISH_WATCH_MAX_MINUTE = 160;
/** Pipe fictif sur les vrais matchs en direct (B0) : fenêtres plus larges que
 * les checkpoints réels — la tâche de fond ne passe qu'environ toutes les
 * 30-40 min, une fenêtre de 6 min serait presque toujours manquée. Les jambes
 * se projettent depuis la minute réelle, quelle qu'elle soit. */
const LIVE_FICTIONAL_20_MIN = 15;
const LIVE_FICTIONAL_20_MAX = 30;
const LIVE_FICTIONAL_60_MIN = 55;
const LIVE_FICTIONAL_60_MAX = 70;
/** Matchs traités par tour (une estimation IA de buts attendus chacun). */
const LIVE_FICTIONAL_MAX_PER_TICK = 80;
/** Buts attendus moyens d'un match de football (domicile/extérieur), utilisés
 * seulement si l'IA ne fournit aucune estimation : la projection repose alors
 * sur le score et la minute réels, sans a priori propre aux équipes. */
const NEUTRAL_EXPECTED_GOALS = { home: 1.45, away: 1.15 };
/** Durée minimale entre deux relevés pour qu'un rythme en soit déduit : sur
 * trois minutes, un corner de plus ou de moins fausse tout. */
const MIN_MINUTES_FOR_RATE = 8;

/** Probabilité minimale pour qu'une jambe soit retenue (solo, combo, ou pari fictif). */
const MIN_LEG_PROB = 0.55;
/** Au-delà, la cote est trop faible pour valoir le pari (≈ 1,18 et moins) :
 * jamais proposé, quel que soit le marché. */
const MAX_LEG_PROB = 0.85;
/** "Plus de X" : il faut encore au moins 2 événements pour gagner. Une ligne
 * à 1 événement près (1 corner compté → plus de 1.5, 2 buts → plus de 2.5)
 * se paie toujours à une cote très faible. */
const MIN_EVENTS_STILL_NEEDED = 2;
/** Plafond plus strict pour les paris réels (argent en jeu). */
const REAL_MAX_LEG_PROB = 0.75;

/** Jambe digne d'être proposée : assez probable, mais pas déjà quasi acquise. */
function worthProposing(leg: CandidateLeg): boolean {
  return leg.prob >= MIN_LEG_PROB && leg.prob <= MAX_LEG_PROB;
}
/** Seuil interne utilisé pour choisir la ligne over/under la plus haute encore fiable (corners/cartons). */
const LINE_PICK_THRESHOLD = 0.55;
/** Jambes qualifiées gardées par match (les plus sûres, une par marché) :
 * paris simples ou variantes de marché des combinés. */
const REAL_LEGS_PER_MATCH = 3;

/** Situation du match (momentum, favori, état, rouges, occasions) et pipeline concerné. */
interface Situation {
  features: number[] | null;
  /** Pipe réel : les poids de situation ne comptent qu'une fois validés sur des matchs de test. */
  real: boolean;
  /** Arbitre du match : multiplicateurs (lissés) des cartons et des fautes attendus. */
  referee?: RefereeEffect | null;
}

interface RefereeEffect {
  cards: number;
  fouls: number;
  /** Cartons jaunes par match de l'arbitre / moyenne de sa compétition (brut), pour les motifs. */
  ratio: number | null;
  note: string;
}

/**
 * ARBITRE : ses cartons jaunes et fautes sifflées par match comparés à la moyenne de sa compétition (FotMob, sinon le fichier
 * des arbitres compilé chaque nuit). Ce n'est qu'un CORRECTIF du rythme attendu (stats live + tendance des équipes) : son écart
 * est lissé par son nombre de matchs (poids n / (n + 20)), plafonné à ±20 %, et s'efface au fil du match.
 */
async function refereeEffect(homeTeam: string, awayTeam: string): Promise<RefereeEffect | null> {
  // Borné à 8 s : l'arbitre n'est qu'un correctif, jamais une raison de faire attendre le scan.
  const r = await Promise.race([
    hubReferee(homeTeam, awayTeam, hubDateKey()).catch(() => null),
    new Promise<null>((resolve) => setTimeout(() => resolve(null), 8_000)),
  ]);
  if (!r) return null;
  const file = await refereeFileEntry(r).catch(() => null);
  const n = r.matches ?? file?.matches ?? 0;
  const yellow = r.yellowPerMatch ?? file?.yellowPerMatch ?? null;
  const yellowAvg = r.leagueYellowAvg ?? file?.leagueYellowAvg ?? null;
  const fouls = r.foulsPerMatch ?? file?.foulsPerMatch ?? null;
  const foulsAvg = r.leagueFoulsAvg ?? file?.leagueFoulsAvg ?? null;
  // Lissage par le nombre de matchs (8 matchs → 29 % de son écart, 60 → 75 %), effet plafonné à ±20 %.
  const w = n / (n + 20);
  const clamp = (x: number) => Math.max(0.8, Math.min(1.2, x));
  const ratio = yellow != null && yellowAvg ? yellow / yellowAvg : null;
  const foulRatio = fouls != null && foulsAvg ? fouls / foulsAvg : null;
  const cards = ratio != null ? clamp(1 + w * (ratio - 1)) : 1;
  const foulsMult = foulRatio != null ? clamp(1 + w * (foulRatio - 1)) : 1;
  const note = ` Arbitre ${r.name}${n ? ` (${n} matchs)` : ''}${yellow != null ? ` : ${yellow.toFixed(1)} jaunes/match${yellowAvg ? ` (moyenne ${yellowAvg.toFixed(1)})` : ''}` : ''}${fouls != null ? `, ${fouls.toFixed(1)} fautes/match${foulsAvg ? ` (moyenne ${foulsAvg.toFixed(1)})` : ''}` : ''}.`;
  return { cards, fouls: foulsMult, ratio: ratio != null ? 1 + w * (ratio - 1) : null, note };
}

/** Fichier des arbitres (compilé chaque nuit sur GitHub) : relu au plus toutes les 6 h. */
let refereeFile: { at: number; byId: Record<string, any>; byName: Record<string, any> } | null = null;
async function refereeFileEntry(r: RefereeInfo): Promise<any | null> {
  if (!refereeFile || Date.now() - refereeFile.at > 6 * 3_600_000) {
    const f = await fetchRepoJson<{ referees?: any[] }>('data/referees/referees.json').catch(() => null);
    const list = f?.referees ?? [];
    refereeFile = {
      at: Date.now(),
      byId: Object.fromEntries(list.filter((x) => x.id != null).map((x) => [String(x.id), x])),
      byName: Object.fromEntries(list.map((x) => [String(x.name).toLowerCase(), x])),
    };
  }
  return (r.id != null ? refereeFile.byId[String(r.id)] : null) ?? refereeFile.byName[r.name.toLowerCase()] ?? null;
}

/** Buts attendus multipliés par l'effet de situation appris pour ce compteur. */
function scaleXg(xg: { home: number; away: number }, unit: DeltaUnit, situation?: Situation): { xg: { home: number; away: number }; mult: number } {
  const mult = situationMultiplier(unit, situation?.features, situation?.real ?? false);
  return { xg: { home: xg.home * mult, away: xg.away * mult }, mult };
}

/** Identité minimale d'un match, commune aux deux pipelines. */
interface MatchRef {
  homeTeam: string;
  awayTeam: string;
  league: string;
  leagueId: string;
}

interface CandidateLeg {
  market: TrackedMarket;
  selection: string;
  prob: number;
  /** Probabilité du modèle AVANT la correction apprise : c'est sur elle que la correction s'apprend. */
  rawProb?: number;
  evidence: string;
  /** Valeur projetée de la fenêtre, comparée au réel au règlement. */
  projection?: LegProjection;
  /** Chance (0-1) que le bookmaker propose cette ligne dans cette situation (indice appris, jamais bloquant). */
  availability?: number;
  /** Cote estimée sous le plancher : proposé quand même, à poser seulement si la cote atteint le minimum. */
  waitForOdds?: { min: number; estimated: number };
  /** Cote estimée retenue pour le filtre du plancher. */
  estOdds?: number;
}

/** Buts attendus corrigés par l'écart mesuré sur les matchs réglés. */
function correctedGoals(xg: { home: number; away: number }, unit: DeltaUnit): { home: number; away: number } {
  const { factor } = getDeltaCorrection(unit);
  return { home: xg.home * factor, away: xg.away * factor };
}

/**
 * Choisit le bon côté (Oui/Non, Over/Under) d'un marché binaire déjà projeté
 * par poisson.ts : le côté favorisé si sa proba dépasse 50%, sinon son
 * inverse — jamais les deux à la fois (redondant).
 */
function pickBinarySide(market: TrackedMarket, projected: SecondHalfMarket, invertedSelection: string): CandidateLeg {
  if (projected.estimated_prob >= 0.5) {
    return { market, selection: projected.selection, prob: projected.estimated_prob, evidence: projected.reasoning };
  }
  return {
    market,
    selection: invertedSelection,
    prob: 1 - projected.estimated_prob,
    evidence: `Probabilité inverse (${(projected.estimated_prob * 100).toFixed(0)}% pour "${projected.selection}") : ${projected.reasoning}`
  };
}

/**
 * Total de buts du match à LIGNE DYNAMIQUE : la ligne suit ce qui est déjà
 * marqué. Avec 2 buts à la 15e, « Plus de 2.5 » ne vaut rien (1 but suffit,
 * cote ≈ 1,01) : la ligne proposée est la plus haute encore probable (3.5,
 * 4.5…), et il faut toujours au moins 2 buts de plus pour gagner. Probabilité
 * en binomiale négative (dispersion mesurée : un match à 6 buts pour 2,5
 * attendus rend les « Moins de » moins sûrs que Poisson).
 */
function goalsTotalLegs(currentScore: { home: number; away: number }, remaining: { home: number; away: number }, features?: number[] | null, situationUsed = 1): CandidateLeg[] {
  const observed = currentScore.home + currentScore.away;
  const correction = getDeltaCorrection('goals_ft');
  const lambda = remaining.home + remaining.away;
  const fano = correction.dispersion;
  const projection: LegProjection = { unit: 'goals_ft', observed, expected: observed + lambda, factorUsed: correction.factor, features: features ?? undefined, situationUsed };
  const evidence =
    `${observed} but${observed > 1 ? 's' : ''} déjà marqué${observed > 1 ? 's' : ''} + ${lambda.toFixed(1)} attendu(s) d'ici la fin (${(observed + lambda).toFixed(1)} au total).` +
    describeCorrection(correction, 'buts') +
    (fano > 1.1 ? ` Dispersion des buts mesurée ×${fano.toFixed(2)} : lignes élargies.` : '');
  const legs: CandidateLeg[] = [];
  const over = pickHighestOverLine(lambda, fano, LINE_PICK_THRESHOLD, observed);
  if (over && over.line - observed >= MIN_EVENTS_STILL_NEEDED - 0.5) {
    legs.push({ market: 'total_buts', selection: `Plus de ${over.line} buts (total match)`, prob: over.prob, evidence, projection });
  }
  const under = pickLowestUnderLine(lambda, fano, LINE_PICK_THRESHOLD, observed);
  if (under) legs.push({ market: 'total_buts', selection: `Moins de ${under.line} buts (total match)`, prob: under.prob, evidence, projection });
  return legs;
}

/** Instantané liveMarkers le plus récent pour ce match, si un existe (best-effort, jamais bloquant). */
function mostRecentSnapshot(fixtureId: number): PendingObservation | undefined {
  return readPendingSnapshots()
    .filter((o) => o.fixtureId === fixtureId)
    .sort((a, b) => b.ts.localeCompare(a.ts))[0];
}

/** Corners/cartons déjà comptés en 1ère mi-temps, d'après ce même instantané. */
function observedFirstHalfCounts(snapshot: PendingObservation | undefined): { corners?: number; cards?: number } {
  if (!snapshot) return {};

  const corners = snapshot.markers.cornersHome != null || snapshot.markers.cornersAway != null
    ? (snapshot.markers.cornersHome ?? 0) + (snapshot.markers.cornersAway ?? 0)
    : undefined;
  const cards = snapshot.markers.cardsHome != null || snapshot.markers.cardsAway != null
    ? (snapshot.markers.cardsHome ?? 0) + (snapshot.markers.cardsAway ?? 0)
    : undefined;

  return { corners, cards };
}

/**
 * Fenêtre d'apprentissage la plus proche de "20e minute → pause" dans
 * autoLearn.ts (LEARNING_HORIZONS = [10, 25]) : 25 minutes couvre bien le
 * même intervalle.
 */
const MARKER_RULE_HORIZON = 25;

/**
 * Recoupe l'estimation Poisson d'un but avant la pause avec les marqueurs
 * empiriquement validés par la boucle d'auto-apprentissage (autoLearn.ts —
 * "quand X marqueurs sont réunis, un but survient dans Y% des cas, sur un
 * échantillon assez grand pour être significatif"), si une règle s'applique
 * à CET instantané précis. Simple moyenne des deux estimations quand une
 * règle se déclenche — les deux sont des probabilités réelles (jamais
 * inventées), aucune raison de préférer l'une à l'autre sans plus
 * d'information. Renvoie l'estimation Poisson seule si aucune règle ne
 * s'applique (corpus trop jeune, ou aucun marqueur atteint le seuil).
 */
function blendWithLearnedMarkers(
  poissonProb: number,
  poissonEvidence: string,
  snapshot: PendingObservation | undefined
): { prob: number; evidence: string } {
  if (!snapshot) return { prob: poissonProb, evidence: poissonEvidence };

  const model = readLearnedModel();
  const scored = scoreAllTargets(snapshot, model, MARKER_RULE_HORIZON).find((s) => s.target === 'goals>=1');
  if (!scored) return { prob: poissonProb, evidence: poissonEvidence };

  const blended = (poissonProb + scored.prob) / 2;
  return {
    prob: blended,
    evidence: `${poissonEvidence} Recoupé avec un marqueur observé en direct : \`${scored.rule.marker}\` → ` +
      `${(scored.rule.hitRate * 100).toFixed(0)}% de but(s) sur les ${MARKER_RULE_HORIZON} min suivantes ` +
      `(×${scored.rule.lift.toFixed(2)} vs base, n=${scored.rule.samples}).`
  };
}

/** Bornes de sécurité pour un but attendu renvoyé par Omniroute — une jambe
 * l'utilise ensuite directement comme entrée du modèle de Poisson, contrairement
 * aux marqueurs corners/cartons de liveMarkers.ts qui sont recoupés contre la
 * vérité terrain avant d'être promus fiables ; ici on se contente d'écarter
 * une réponse absurde plutôt que de la faire confirmer par recoupement. */
const OMNIROUTE_EXPECTED_GOALS_MIN = 0.2;
const OMNIROUTE_EXPECTED_GOALS_MAX = 4.0;

/**
 * Estimation des buts attendus (avant-match) via Omniroute, quand
 * Football-Data.co.uk n'a pas d'historique pour ce championnat (couverture
 * actuelle limitée aux cinq grands championnats) — Omniroute étant
 * auto-hébergé et sans quota, il permet d'élargir gratuitement la couverture
 * du pipeline fictif à tout l'univers suivi (~28 pays) sans consommer la
 * moindre requête payante. N'invente rien : si l'agent ne trouve pas de
 * forme/effectif fiable pour ces deux équipes, il renvoie null.
 */
// Buts attendus estimés par les IA : une estimation par match et par jour,
// réutilisée par les scans 20e et 60e et par tous les tours suivants. Sans ce
// cache, chaque tour redemandait l'estimation des ~80 matchs fictifs en direct
// (recherche web + jusqu'à 4 essais chacun) : le tour complet dépassait
// 12 minutes et ne se terminait plus.
const XG_CACHE_KEY = '@xg_estimates_cache';
const XG_NULL_RETRY_MS = 2 * 3_600_000;
/** Estimations IA nouvelles autorisées par tour ; au-delà, le match attend le tour suivant. */
const XG_NEW_ESTIMATES_PER_TICK = 12;
let xgCache: Record<string, { at: number; xg: { home: number; away: number } | null }> | null = null;
let xgNewThisTick = 0;

async function loadXgCache(): Promise<Record<string, { at: number; xg: { home: number; away: number } | null }>> {
  if (xgCache) return xgCache;
  try {
    const raw = await AsyncStorage.getItem(XG_CACHE_KEY);
    xgCache = raw ? JSON.parse(raw) : {};
  } catch {
    xgCache = {};
  }
  const cutoff = Date.now() - 36 * 3_600_000;
  for (const [k, v] of Object.entries(xgCache!)) if (v.at < cutoff) delete xgCache![k];
  return xgCache!;
}

async function saveXgCache(): Promise<void> {
  try {
    await AsyncStorage.setItem(XG_CACHE_KEY, JSON.stringify(xgCache ?? {}));
  } catch {
    // best-effort
  }
}

/**
 * xG du cache, sinon estimation IA si le budget du tour le permet.
 * undefined = pas encore estimé et budget épuisé (réessayé au tour suivant) ;
 * null = estimation impossible (les IA n'ont rien trouvé).
 */
async function cachedExpectedGoals(
  config: OmnirouteConfig,
  homeTeam: string,
  awayTeam: string,
  league: string
): Promise<{ home: number; away: number } | null | undefined> {
  const cache = await loadXgCache();
  const key = `${new Date().toISOString().slice(0, 10)}|${normalizeTeamName(homeTeam)}|${normalizeTeamName(awayTeam)}`;
  const hit = cache[key];
  if (hit && (hit.xg || Date.now() - hit.at < XG_NULL_RETRY_MS)) return hit.xg;
  if (xgNewThisTick >= XG_NEW_ESTIMATES_PER_TICK) return undefined;
  xgNewThisTick++;
  const xg = await estimateExpectedGoalsViaOmniroute(config, homeTeam, awayTeam, league).catch(() => null);
  cache[key] = { at: Date.now(), xg };
  await saveXgCache();
  return xg;
}

async function estimateExpectedGoalsViaOmniroute(
  config: OmnirouteConfig,
  homeTeam: string,
  awayTeam: string,
  league: string
): Promise<{ home: number; away: number } | null> {
  const result = await askOmnirouteUsable<{ home: number; away: number }>(
    "Tu es un outil de PRONOSTIC STATISTIQUE avant-match. Réponds UNIQUEMENT par un JSON strict, " +
      "sans texte autour. Base-toi sur la forme récente (5-10 derniers matchs), les buts marqués/encaissés " +
      "et l'effectif connu de chaque équipe. N'INVENTE RIEN : si tu ne trouves pas d'information fiable sur " +
      "ces deux équipes, réponds avec null pour les deux valeurs plutôt qu'une estimation approximative.",
    `Match à venir ou en cours : ${homeTeam} (domicile) vs ${awayTeam} (extérieur), ${league}.\n` +
      'Estime le nombre de buts attendus (expected goals) pour CE match précis, à partir de la forme ' +
      "récente et de l'effectif de chaque équipe.\n" +
      'Réponds avec ce JSON exact, sans rien autour :\n' +
      '{"expected_goals_home": number|null, "expected_goals_away": number|null}',
    config,
    (text) => {
      let parsed: any;
      try {
        const jsonMatch = text.match(/\{[\s\S]*\}/);
        parsed = JSON.parse(jsonMatch ? jsonMatch[0] : text);
      } catch {
        return null;
      }

      const home = parsed?.expected_goals_home;
      const away = parsed?.expected_goals_away;
      if (typeof home !== 'number' || typeof away !== 'number' || !Number.isFinite(home) || !Number.isFinite(away)) {
        return null; // agent sans information utilisable : au suivant
      }

      return {
        home: Math.min(OMNIROUTE_EXPECTED_GOALS_MAX, Math.max(OMNIROUTE_EXPECTED_GOALS_MIN, home)),
        away: Math.min(OMNIROUTE_EXPECTED_GOALS_MAX, Math.max(OMNIROUTE_EXPECTED_GOALS_MIN, away)),
      };
    }
  ).catch((error: any) => {
    console.warn('[Scan en direct] Estimation Omniroute des buts attendus échouée:', error?.message);
    return null;
  });

  return result?.value ?? null;
}

/**
 * Tirs cadrés en direct pour ce match, via API-Football (statistiques
 * détaillées) — permet à poisson.ts/recalibrateGoalsForWindow de suivre
 * l'ÉVOLUTION réelle du match (qui domine, qui se procure les occasions),
 * pas seulement la moyenne pré-match étalée sur le temps écoulé. Réservé au
 * pipeline réel (5 grands championnats, peu de matchs simultanés) : coûte
 * une requête budgétée par match et par checkpoint, acceptable vu le faible
 * volume et le fait que toutes les ressources sont permises pour l'argent
 * réel.
 */
async function fetchRealLiveStats(live: LiveFixture): Promise<LiveMatchStats | undefined> {
  const apiConfig = await getAPIConfig();
  if (
    apiConfig.apiFootball &&
    !isSyntheticFixtureId(live.fixtureId) &&
    (await spendDirectBudget('apiFootball', API_FOOTBALL_RESERVE.settlement))
  ) {
    try {
      const markers = await fetchMarkers(apiConfig.apiFootball, live.fixtureId);
      if (markers.shotsOnTargetHome != null || markers.shotsOnTargetAway != null) return markers;
    } catch {
      // secours ci-dessous
    }
  }
  // Secours : sources live gratuites (plus de requêtes API-Football, ou
  // statistique absente de sa réponse).
  return (await fetchFreeLiveStats(live))?.stats;
}

/** Statistiques en direct depuis les sources gratuites (LiveScore d'abord,
 * puis FotMob, 365Scores, ESPN, AllSportsApi pour ce qui manque). */
async function fetchFreeLiveStats(
  live: LiveFixture
): Promise<{ stats: LiveMatchStats; observed: ObservedLiveCounts; all: SofaPeriodStats; features: number[] | null } | undefined> {
  const primary = live.sofaEventId ? await fetchSofaStats(live.sofaEventId).catch(() => null) : null;
  const merged = await hubStats(live.homeTeam, live.awayTeam, hubDateKey(), primary, { needFirstHalf: false }).catch(() => primary);
  const all = merged?.all;
  if (!all) return undefined;
  // Relevé de la situation (momentum) puis vecteur de situation du moment.
  await noteSituation(live, all);
  const features = await situationFeatures(live, all).catch(() => null);
  return {
    features,
    stats: {
      shotsOnTargetHome: all.shotsOnTargetHome,
      shotsOnTargetAway: all.shotsOnTargetAway,
      cornersHome: all.cornersHome,
      cornersAway: all.cornersAway,
      possessionHome: all.possessionHome,
      possessionAway: all.possessionHome != null ? 100 - all.possessionHome : undefined,
    },
    observed: { corners: all.corners, cards: all.cards, fouls: all.fouls || undefined },
    all,
  };
}

/** Compte observé en direct d'événements cumulés depuis le coup d'envoi, et
 * rythme mesuré sur la fenêtre de surveillance quand plusieurs relevés ont été
 * pris (voir observedFromTimeline). */
interface ObservedLiveCounts {
  corners?: number;
  cards?: number;
  fouls?: number;
  /** Événements par minute, mesurés entre le premier et le dernier relevé. */
  cornersPerMinute?: number;
  cardsPerMinute?: number;
}

/**
 * Condense la surveillance d'un match en compteurs exploitables : les totaux
 * du dernier relevé, et surtout le RYTHME réellement constaté entre le premier
 * et le dernier relevé de la fenêtre.
 *
 * Pourquoi le rythme plutôt que la simple moyenne depuis le coup d'envoi : un
 * match à 4 corners dont 3 dans les cinq dernières minutes ne se projette pas
 * comme un match à 4 corners étalés sur vingt minutes. Avec un seul relevé, les
 * deux sont indiscernables — d'où la surveillance continue.
 */
function observedFromTimeline(timeline: MatchSample[]): ObservedLiveCounts {
  const last = timeline[timeline.length - 1];
  if (!last) return {};

  const counts: ObservedLiveCounts = { corners: last.cornersTotal, cards: last.cardsTotal };

  // Premier relevé de la même période de jeu que le dernier : un total de
  // corners ne se compare qu'à l'intérieur d'une même mi-temps continue.
  const first = timeline.find((s) => s.statusShort === last.statusShort);
  if (!first || first === last) return counts;

  const minutes = last.minute - first.minute;
  if (minutes < MIN_MINUTES_FOR_RATE) return counts;

  if (last.cornersTotal != null && first.cornersTotal != null) {
    counts.cornersPerMinute = Math.max(0, (last.cornersTotal - first.cornersTotal) / minutes);
  }
  if (last.cardsTotal != null && first.cardsTotal != null) {
    counts.cardsPerMinute = Math.max(0, (last.cardsTotal - first.cardsTotal) / minutes);
  }

  return counts;
}

/**
 * Jambes candidates du checkpoint 20e minute : but 1ère MT, corners/cartons
 * 1ère MT, BTTS et total du match. Les jambes buts/BTTS/total ne sont tentées
 * que si preMatchExpectedGoals est disponible ; les jambes corners/cartons
 * sont indépendantes.
 *
 * `currentStats` (tirs cadrés en direct) fait suivre la projection des buts
 * l'ÉVOLUTION réelle du match plutôt qu'une simple moyenne pré-match étalée
 * dans le temps (cf. poisson.ts/recalibrateGoalsForWindow) — omis, la
 * projection reste sur la moyenne pré-match telle quelle.
 *
 * `observedLive` (corners/cartons cumulés relevés à l'instant) permet au
 * pipeline fictif, qui n'a AUCUNE moyenne de saison (100 % Omniroute), de
 * projeter quand même ces deux marchés : au rythme constaté depuis le coup
 * d'envoi, extrapolé jusqu'à la pause. Le pipeline réel garde la priorité aux
 * moyennes de saison Football-Data.co.uk quand elles existent, plus solides
 * qu'un rythme mesuré sur 20 minutes.
 */
/** Rythmes moyens d'un match (environ 10 corners et 4 cartons sur 90 min). */
const TYPICAL_CORNERS_PER_MINUTE = 10 / 90;
const TYPICAL_CARDS_PER_MINUTE = 4 / 90;
/** Poids, en minutes de jeu, du rythme moyen face au rythme observé. */
const PACE_PRIOR_MINUTES = 20;

/**
 * Rythme projeté : rythme observé mêlé au rythme moyen d'un match. Seul, le
 * rythme observé sur 20 minutes est très bruité (1 corner à la 20e donnait
 * 0,05/min et une projection de 1,3 corner d'ici la pause, pour 6-7 réels) ;
 * le poids du rythme moyen s'efface à mesure que le match avance.
 */
function blendPace(observedPerMinute: number, elapsedMinutes: number, typicalPerMinute: number): number {
  const observedEvents = observedPerMinute * elapsedMinutes;
  return (observedEvents + typicalPerMinute * PACE_PRIOR_MINUTES) / (elapsedMinutes + PACE_PRIOR_MINUTES);
}

const TYPICAL_FOULS_PER_MINUTE = 24 / 90;

interface CountObserved {
  corners?: number;
  cards?: number;
  fouls?: number;
  cornersPerMinute?: number;
  cardsPerMinute?: number;
}

interface CountPriors {
  corners: number;
  cards: number;
  fouls: number;
}

/** Ligne "Moins de X.5" la plus BASSE encore sûre (au moins `threshold`). */
function pickLowestConfidentUnderLine(lambda: number, threshold: number, alreadyObserved: number): { line: number; prob: number } | null {
  for (let i = 0; i < 20; i++) {
    const line = alreadyObserved + 0.5 + i;
    const prob = 1 - poissonOverProb(lambda, line - alreadyObserved);
    if (prob >= threshold) return { line, prob };
  }
  return null;
}

/**
 * Corners, cartons et fautes — 1ère mi-temps ou match entier, au-dessus ET
 * en dessous d'une ligne. Projection : ce qui est déjà compté + le reste,
 * estimé par les moyennes de saison quand elles existent (pipe réel), sinon
 * au rythme observé mêlé au rythme moyen, corrigé de l'écart appris.
 */
function countMarketLegs(
  window: '1h' | 'ft',
  elapsedMinutes: number,
  observed: CountObserved,
  priors: CountPriors | null,
  trend?: MatchTrend | null,
  situation?: Situation
): CandidateLeg[] {
  const legs: CandidateLeg[] = [];
  const end = window === '1h' ? 45 : 94; // temps additionnel moyen compris
  if (elapsedMinutes >= end) return legs;
  const remainingMinutes = end - elapsedMinutes;
  const fraction = window === '1h' ? remainingFirstHalfEventFraction(elapsedMinutes) : remainingMatchEventFraction(elapsedMinutes);
  const where = window === '1h' ? 'en 1ère mi-temps' : 'sur le match';
  const horizon = window === '1h' ? "d'ici la pause" : "d'ici la fin du match";

  const specs = [
    { key: 'corners' as const, market: 'corners' as const, noun: 'corners', typical: TYPICAL_CORNERS_PER_MINUTE, count: observed.corners, pace: observed.cornersPerMinute },
    { key: 'cards' as const, market: 'cartons' as const, noun: 'cartons jaunes', typical: TYPICAL_CARDS_PER_MINUTE, count: observed.cards, pace: observed.cardsPerMinute },
    // Fautes : une source qui ne les publie pas renvoie 0 — inexploitable.
    { key: 'fouls' as const, market: 'fautes' as const, noun: 'fautes', typical: TYPICAL_FOULS_PER_MINUTE, count: observed.fouls ? observed.fouls : undefined, pace: undefined },
  ];
  for (const spec of specs) {
    // Jamais de pari sur un compteur inconnu (3 corners à la 25e ≠ 0).
    if (spec.count == null) continue;
    const unit = `${spec.key}_${window}` as DeltaUnit;
    const fix = getDeltaCorrection(unit);
    let rawLambda: number;
    let basis: string;
    if (priors) {
      rawLambda = priors[spec.key] * fraction;
      basis = 'moyennes de saison Football-Data.co.uk';
    } else if (spec.count != null && elapsedMinutes >= MIN_MINUTES_FOR_PACE_PROJECTION) {
      const perMinute = blendPace(spec.pace ?? spec.count / elapsedMinutes, elapsedMinutes, spec.typical);
      rawLambda = perMinute * remainingMinutes;
      basis = `rythme ${perMinute.toFixed(2)}/min ${spec.pace != null ? 'suivi en direct' : "depuis le coup d'envoi"}, mêlé au rythme moyen`;
    } else {
      continue;
    }
    const done = spec.count ?? 0;
    // Compteur aberrant : jamais de pari dessus.
    if (done > PLAUSIBLE_MAX[unit]) continue;
    // Tendance des deux équipes (fichier de stats match par match) : ce qu'elles
    // produisent et concèdent récemment corrige le rythme attendu du reste.
    const trendTotal = trend?.expected[`${spec.key}_${window}` as TrendKey];
    const trendLambda = trendTotal != null ? trendTotal * fraction : undefined;
    let trendNote = '';
    if (trendLambda != null) {
      rawLambda = rawLambda * (1 - TREND_WEIGHT) + trendLambda * TREND_WEIGHT;
      trendNote = ` Tendance des deux équipes : ${trendTotal!.toFixed(1)} ${spec.noun} par match ${window === '1h' ? 'en 1ère mi-temps' : 'en tout'} (${trend!.samples.home}/${trend!.samples.away} derniers matchs).`;
    }
    // Facteur de la tranche (match ouvert ≠ match fermé) et dispersion mesurée.
    const factor = factorForRemaining(fix, rawLambda);
    // Situation du match (momentum, favori, état, rouges, occasions) : effet appris, plafonné.
    const sitMult = situationMultiplier(unit, situation?.features, situation?.real ?? false);
    const ref = situation?.referee;
    // L'arbitre est un indice d'AVANT-MATCH, au même titre que la tendance des équipes : son poids fond à mesure que le
    // match avance, car le rythme réel des cartons / fautes (qui reflète déjà sa façon d'arbitrer) prend le relais.
    const refRaw = ref ? (spec.key === 'cards' ? ref.cards : spec.key === 'fouls' ? ref.fouls : 1) : 1;
    const refMult = 1 + (refRaw - 1) * (1 - Math.min(0.7, elapsedMinutes / 90));
    rawLambda *= refMult;
    // Projection plafonnée au maximum réaliste de la fenêtre (done + reste ne dépasse jamais le record plausible).
    const lambda = Math.min(rawLambda * factor * sitMult, Math.max(0, PLAUSIBLE_MAX[unit] - done));
    const fano = fix.dispersion;
    const projection: LegProjection = { unit, observed: done, expected: done + lambda, factorUsed: factor, features: situation?.features ?? undefined, situationUsed: sitMult };
    const evidence =
      `${done} ${spec.noun} à la ${elapsedMinutes}e minute + ${lambda.toFixed(1)} attendu(s) ${horizon} ` +
      `(${(done + lambda).toFixed(1)} au total ; ${basis}).` + describeCorrection(fix, spec.noun) + (Math.abs(sitMult - 1) >= 0.03 ? ` Situation du match (momentum, favori, état) : ×${sitMult.toFixed(2)}.` : '') + (fano > 1.1 ? ` Dispersion mesurée ×${fano.toFixed(2)} : lignes élargies.` : '') + trendNote +
      (ref && spec.key !== 'corners' ? `${ref.note}${Math.abs(refMult - 1) >= 0.02 ? ` Attendu ×${refMult.toFixed(2)}.` : ''}` : '');

    // La tendance seule contredit nettement la ligne (< 30 % pour le reste du match) : pas de pari.
    const contradicted = (side: 'over' | 'under', line: number): boolean =>
      trendLambda != null && trendVerdict(side, line, done, trendLambda).blocked;
    // Chance que le bookmaker propose cette ligne dans cette situation (indice contextuel appris de
    // ses menus, jamais une interdiction) : elle pèse seulement dans le classement des paris.
    const total = done + lambda;
    const over = pickHighestOverLine(lambda, fano, LINE_PICK_THRESHOLD, done);
    if (over && over.line - done >= MIN_EVENTS_STILL_NEEDED - 0.5 && !contradicted('over', over.line)) {
      const av = lineAvailability(unit, over.line, total);
      if (av.p >= 0.15) legs.push({ market: spec.market, selection: `Plus de ${over.line} ${spec.noun} ${where}`, prob: over.prob, evidence, projection, availability: av.p });
    }
    const under = pickLowestUnderLine(lambda, fano, LINE_PICK_THRESHOLD, done);
    if (under && !contradicted('under', under.line)) {
      const av = lineAvailability(unit, under.line, total);
      if (av.p >= 0.15) legs.push({ market: spec.market, selection: `Moins de ${under.line} ${spec.noun} ${where}`, prob: under.prob, evidence, projection, availability: av.p });
    }
  }
  return legs;
}

async function buildLegs20(
  match: MatchRef,
  fixtureId: number,
  live: LiveFixture,
  preMatchExpectedGoals: { home: number; away: number } | null,
  currentStats?: LiveMatchStats,
  observedLive?: ObservedLiveCounts,
  situation?: Situation
): Promise<CandidateLeg[]> {
  const legs: CandidateLeg[] = [];
  const currentScore = { home: live.homeGoals, away: live.awayGoals };
  const elapsedMinutes = live.minute;
  const snapshot = mostRecentSnapshot(fixtureId);
  await ensureLineLimitsLoaded();
  const trend = await getMatchTrend(match.homeTeam, match.awayTeam);
  if (preMatchExpectedGoals) preMatchExpectedGoals = blendExpectedGoals(preMatchExpectedGoals, trend);

  // 1) But 1ère mi-temps ou pas — rien à prédire si déjà marqué (certain).
  if (preMatchExpectedGoals && currentScore.home + currentScore.away === 0) {
    const correction = getDeltaCorrection('goals_1h');
    const sit1h = scaleXg(preMatchExpectedGoals, 'goals_1h', situation);
    const est = estimateRemainingFirstHalfMarket({ preMatchExpectedGoals: correctedGoals(sit1h.xg, 'goals_1h'), elapsedMinutes, currentScore, currentStats });
    const m = est.markets[0];
    const blended = blendWithLearnedMarkers(m.estimated_prob, m.reasoning + describeCorrection(correction, 'buts'), snapshot);
    const goalProjection: LegProjection = { unit: 'goals_1h', observed: 0, expected: est.secondHalfExpectedGoals.home + est.secondHalfExpectedGoals.away, factorUsed: correction.factor, features: situation?.features ?? undefined, situationUsed: sit1h.mult };
    legs.push(
      blended.prob >= 0.5
        ? { market: 'buts_1ere_mt', selection: 'Oui, un but avant la pause', prob: blended.prob, evidence: blended.evidence, projection: goalProjection }
        : { market: 'buts_1ere_mt', selection: '0-0 à la pause (pas de but avant la pause)', prob: 1 - blended.prob, evidence: `Probabilité inverse : ${blended.evidence}`, projection: goalProjection }
    );
  }

  // 2) Corners / cartons / fautes — 1ère mi-temps et match entier, plus ET
  // moins : tous les marchés concourent, les plus sûrs passent devant.
  const priors = match.leagueId
    ? await getHistoricalPriors(match.leagueId, match.homeTeam, match.awayTeam).catch(() => null)
    : null;
  const snapshotCounts = observedFirstHalfCounts(snapshot);
  const observed: CountObserved = {
    corners: observedLive?.corners ?? snapshotCounts.corners ?? undefined,
    cards: observedLive?.cards ?? snapshotCounts.cards ?? undefined,
    fouls: observedLive?.fouls,
    cornersPerMinute: observedLive?.cornersPerMinute,
    cardsPerMinute: observedLive?.cardsPerMinute,
  };
  const seasonTotals: CountPriors | null = priors
    ? {
        corners: priors.home.cornersFor + priors.away.cornersFor,
        cards: priors.home.cardsFor + priors.away.cardsFor,
        fouls: priors.home.foulsFor + priors.away.foulsFor,
      }
    : null;
  legs.push(...countMarketLegs('1h', elapsedMinutes, observed, seasonTotals, trend, situation));
  legs.push(...countMarketLegs('ft', elapsedMinutes, observed, seasonTotals, trend, situation));

  // 4) BTTS / 5) Total du match — projection sur le match ENTIER, pas
  // seulement la 1ère MT (déjà acquis si les deux ont déjà marqué / si le
  // total dépasse déjà la ligne : rien à prédire, on ne propose pas).
  if (preMatchExpectedGoals) {
    const sitFt = scaleXg(preMatchExpectedGoals, 'goals_ft', situation);
    const fullEst = estimateRemainingMatchMarket({ preMatchExpectedGoals: correctedGoals(sitFt.xg, 'goals_ft'), elapsedMinutes, currentScore, currentStats });
    const resultMarket = fullEst.markets.find((m) => m.market === 'FT_1X2_reprojete');
    // Résultat déjà quasi joué (2 buts d'écart ou plus) : cote ridicule, jamais proposé.
    if (resultMarket && Math.abs(currentScore.home - currentScore.away) < 2) {
      legs.push({ market: '1X2', selection: resultMarket.selection, prob: resultMarket.estimated_prob, evidence: resultMarket.reasoning });
    }
    const bttsMarket = fullEst.markets.find((m) => m.market === 'FT_btts_reprojete');
    if (bttsMarket && !(currentScore.home > 0 && currentScore.away > 0)) {
      legs.push(pickBinarySide('btts', bttsMarket, 'BTTS Non — au moins une des deux équipes ne marque pas (Non)'));
    }
    legs.push(...goalsTotalLegs(currentScore, fullEst.secondHalfExpectedGoals, situation?.features, sitFt.mult));
    legs.push(...teamLegs(live, correctedGoals(sitFt.xg, 'goals_ft'), currentStats, trend));
  }

  return withLearnedExpertise(legs, live.minute);
}

/**
 * Dernier passage obligatoire de toute jambe, quel que soit le pipeline : la
 * probabilité calculée est confrontée à ce que l'app a réellement mesuré sur
 * ce marché (autoLearn/applyMarketExpertise, nourri par les résultats de
 * chaque match terminé). C'est le point où l'expérience accumulée revient
 * corriger la prédiction suivante.
 */
function withLearnedExpertise(legs: CandidateLeg[], minute?: number): CandidateLeg[] {
  return legs.map((leg) => {
    const raw = leg.rawProb ?? leg.prob;
    const { prob, evidence } = applyMarketExpertise(leg.market, raw, leg.evidence, leg.selection, minute);
    return { ...leg, rawProb: raw, prob, evidence };
  });
}

/**
 * Jambes candidates du checkpoint 60e minute : reste du match uniquement —
 * toutes basées sur les buts, donc rien à construire si preMatchExpectedGoals
 * est indisponible. `currentStats` : voir buildLegs20.
 */
function buildLegs60(
  live: LiveFixture,
  preMatchExpectedGoals: { home: number; away: number } | null,
  currentStats?: LiveMatchStats,
  observedLive?: ObservedLiveCounts,
  trend?: MatchTrend | null,
  situation?: Situation
): CandidateLeg[] {
  if (preMatchExpectedGoals) preMatchExpectedGoals = blendExpectedGoals(preMatchExpectedGoals, trend);
  // Corners / cartons / fautes du match entier : indépendants des buts attendus.
  const countLegs = countMarketLegs('ft', live.minute, observedLive ?? {}, null, trend, situation);
  if (!preMatchExpectedGoals) return withLearnedExpertise(countLegs, live.minute);

  const legs: CandidateLeg[] = [...countLegs];
  const currentScore = { home: live.homeGoals, away: live.awayGoals };
  const elapsedMinutes = live.minute;

  const sitFt = scaleXg(preMatchExpectedGoals, 'goals_ft', situation);
  const est = estimateRemainingMatchMarket({ preMatchExpectedGoals: correctedGoals(sitFt.xg, 'goals_ft'), elapsedMinutes, currentScore, currentStats });

  const resultMarket = est.markets.find((m) => m.market === 'FT_1X2_reprojete');
  if (resultMarket && Math.abs(currentScore.home - currentScore.away) < 2) {
    legs.push({ market: '1X2', selection: resultMarket.selection, prob: resultMarket.estimated_prob, evidence: resultMarket.reasoning });
  }

  const bttsMarket = est.markets.find((m) => m.market === 'FT_btts_reprojete');
  if (bttsMarket && !(currentScore.home > 0 && currentScore.away > 0)) {
    legs.push(pickBinarySide('btts', bttsMarket, 'BTTS Non — au moins une des deux équipes ne marque pas (Non)'));
  }
  legs.push(...goalsTotalLegs(currentScore, est.secondHalfExpectedGoals, situation?.features, sitFt.mult));
  legs.push(...teamLegs(live, correctedGoals(sitFt.xg, 'goals_ft'), currentStats, trend));

  return withLearnedExpertise(legs, live.minute);
}

/**
 * MARCHÉS PAR ÉQUIPE (proposés par les bookmakers sur chaque match) : buts d'une équipe et corners d'une équipe.
 * Buts : xG d'avant-match de l'équipe (corrigé par la situation) sur les minutes restantes, loi de Poisson.
 * Corners : rythme de l'équipe dans CE match mêlé à son rythme habituel (fichier des équipes : corners obtenus par elle,
 * concédés par l'adversaire), sur les minutes restantes. Un côté n'est gardé que s'il est assez probable (55-85 %).
 */
function teamLegs(
  live: LiveFixture,
  teamXg: { home: number; away: number } | null,
  stats: LiveMatchStats | undefined,
  trend: MatchTrend | null | undefined
): CandidateLeg[] {
  const out: CandidateLeg[] = [];
  const minute = Math.min(90, Math.max(1, live.minute));
  const remFrac = Math.max(0, 90 - minute) / 90;
  if (remFrac <= 0.05) return out;
  const sides: Array<['home' | 'away', string]> = [['home', live.homeTeam], ['away', live.awayTeam]];
  const pick = (market: 'buts_equipe' | 'corners_equipe', team: string, label: 'domicile' | 'extérieur', done: number, lambda: number, unit: string, evidence: string) => {
    const over = poissonOverProb(lambda, 0.5); // au moins un de plus
    const atMostOne = 1 - poissonOverProb(lambda, 1.5); // au plus un de plus
    const noun = market === 'buts_equipe' ? 'but' : 'corners';
    if (over >= 0.55 && over <= 0.85) out.push({ market, selection: `Plus de ${done + 0.5} ${noun} — ${team} (${label})`, prob: over, evidence });
    else if (atMostOne >= 0.55 && atMostOne <= 0.85) out.push({ market, selection: `Moins de ${done + 1.5} ${noun} — ${team} (${label})`, prob: atMostOne, evidence });
    void unit;
  };
  for (const [side, team] of sides) {
    const label = side === 'home' ? 'domicile' : 'extérieur';
    if (teamXg) {
      const done = side === 'home' ? live.homeGoals : live.awayGoals;
      const lambda = (side === 'home' ? teamXg.home : teamXg.away) * remFrac;
      pick('buts_equipe', team, label, done, lambda, 'goals_team', `${team} : ${done} but(s) à la ${minute}e, ${lambda.toFixed(2)} but(s) attendu(s) d'ici la fin (xG d'avant-match sur les ${Math.round(90 - minute)} min restantes).`);
    }
    const doneC = side === 'home' ? stats?.cornersHome : stats?.cornersAway;
    if (doneC != null) {
      const own = side === 'home' ? trend?.rates.home.corners_ft : trend?.rates.away.corners_ft;
      const opp = side === 'home' ? trend?.rates.away.corners_ft : trend?.rates.home.corners_ft;
      const habitual = own && opp ? (own[0] + opp[1]) / 2 : side === 'home' ? 5.2 : 4.3;
      const livePace = (doneC / minute) * 90;
      // Rythme du match pondéré par le temps déjà joué (plus le match avance, plus il compte).
      const w = Math.min(0.7, minute / 90);
      const per90 = livePace * w + habitual * (1 - w);
      const lambda = per90 * remFrac;
      pick('corners_equipe', team, label, doneC, lambda, 'corners_team', `${team} : ${doneC} corner(s) à la ${minute}e, rythme ${livePace.toFixed(1)}/90 dans ce match, ${habitual.toFixed(1)}/90 d'habitude → ${lambda.toFixed(1)} attendu(s) d'ici la fin.`);
    }
    // Tirs cadrés de l'équipe : rythme dans CE match mêlé au rythme attendu d'après ses buts attendus d'avant-match
    // (environ 3 tirs cadrés par but attendu). Une source qui ne publie pas les tirs cadrés donne 0-0 : pas de pari dans ce cas.
    const sotH = stats?.shotsOnTargetHome;
    const sotA = stats?.shotsOnTargetAway;
    const doneS = side === 'home' ? sotH : sotA;
    const sotKnown = sotH != null && sotA != null && (sotH + sotA > 0 || minute < 20);
    if (doneS != null && sotKnown) {
      const xgSide = teamXg ? (side === 'home' ? teamXg.home : teamXg.away) : null;
      const habitual = xgSide != null ? Math.max(1.5, xgSide * SOT_PER_XG) : side === 'home' ? 4.4 : 3.7;
      const livePace = (doneS / minute) * 90;
      const w = Math.min(0.7, minute / 90);
      const lambda = (livePace * w + habitual * (1 - w)) * remFrac;
      const leg = teamCountLine('tirs_equipe', team, label, doneS, lambda, 'tir(s) cadré(s)',
        `${team} : ${doneS} tir(s) cadré(s) à la ${minute}e, rythme ${livePace.toFixed(1)}/90 dans ce match, ${habitual.toFixed(1)}/90 attendu d'après ses buts attendus → ${lambda.toFixed(1)} attendu(s) d'ici la fin.`);
      if (leg) out.push(leg);
    }
  }
  return out;
}

/** Environ 3 tirs cadrés par but attendu (ordre de grandeur des grands championnats). */
const SOT_PER_XG = 3;

/**
 * Ligne d'un compteur par équipe : parmi « Plus de X.5 » et « Moins de X.5 » (X = déjà fait + 0 à 4), garde celle dont la
 * probabilité (loi de Poisson sur le reste du match) est la plus proche de 70 %, entre 55 et 85 %.
 */
function teamCountLine(market: 'tirs_equipe', team: string, label: 'domicile' | 'extérieur', done: number, lambda: number, noun: string, evidence: string): CandidateLeg | null {
  let best: CandidateLeg | null = null;
  for (let k = 0; k <= 4; k++) {
    const line = done + k + 0.5;
    const over = poissonOverProb(lambda, k + 0.5);
    for (const [side, prob] of [['Plus', over], ['Moins', 1 - over]] as const) {
      if (prob < 0.55 || prob > 0.85) continue;
      if (!best || Math.abs(prob - 0.7) < Math.abs(best.prob - 0.7)) {
        best = { market, selection: `${side} de ${line} ${noun} — ${team} (${label})`, prob, evidence };
      }
    }
  }
  return best;
}

/** Jambes « tirs cadrés joueur » (ESPN gratuit), passées par la même calibration que les autres marchés. */
async function playerShotCandidates(live: LiveFixture): Promise<CandidateLeg[]> {
  const found = await playerShotLegs(live.homeTeam, live.awayTeam, hubDateKey(), live.minute).catch(() => []);
  return withLearnedExpertise(found.map((l) => ({ market: 'tirs_cadres' as const, selection: l.selection, prob: l.prob, evidence: l.evidence })), live.minute);
}

/**
 * Motifs appris (patternEngine) : chaque jambe dont la situation actuelle correspond à un motif validé voit sa probabilité
 * corrigée — dès 100 matchs mesurés, sur les deux pipes.
 */
/**
 * Pipe FICTIF : un pari corners / cartons / fautes n'est proposé que si cette stat est réellement relevée pour ce match
 * (sinon il ne pourra jamais être réglé et fausserait courbes et calibration). Les tirs cadrés joueur viennent déjà des
 * stats ESPN du match ; les marchés de score se règlent toujours.
 */
function fictionalSettleable(leg: CandidateLeg, observed: ObservedLiveCounts | undefined): boolean {
  if (leg.market === 'corners') return observed?.corners != null;
  if (leg.market === 'cartons') return observed?.cards != null;
  if (leg.market === 'fautes') return !!observed?.fouls;
  if (leg.market === 'corners_equipe') return observed?.corners != null;
  return true;
}

/**
 * Marchés SUSPENDUS au réel, d'après les résultats mesurés (16/10, 10 000 paris) : tirs cadrés joueur (33 % réussis pour
 * 68 % annoncés), but avant la pause « oui » (39 % pour 59 %), corners « moins de » sur le match (46 % pour 59 %).
 * Le fictif continue de les proposer et de les mesurer ; dès que, sur ses 150 derniers paris réglés de ce marché (au moins
 * 100), le taux réel est à moins de 5 points de la probabilité annoncée, le marché revient automatiquement au réel.
 */
const WEAK_SEGMENTS = ['tirs_cadres', 'tirs_equipe', 'htgoal_yes', 'corners_under_ft'];
function weakSegmentOf(l: { market: string; selection: string }): string | null {
  if (l.market === 'tirs_cadres') return 'tirs_cadres';
  // Nouveau marché (02/11) : fictif seulement tant qu'il n'a pas prouvé sa justesse.
  if (l.market === 'tirs_equipe') return 'tirs_equipe';
  if (l.market === 'buts_1ere_mt' && !/0-0|pas de but/i.test(l.selection)) return 'htgoal_yes';
  if (l.market === 'corners' && /^moins/i.test(l.selection) && /sur le match/i.test(l.selection)) return 'corners_under_ft';
  return null;
}
let suspendedMemo: { at: number; set: Set<string> } | null = null;
async function suspendedRealSegments(): Promise<Set<string>> {
  if (suspendedMemo && Date.now() - suspendedMemo.at < 30 * 60_000) return suspendedMemo.set;
  const recent = new Map<string, Array<{ won: boolean; prob: number }>>();
  for (const p of readInPlayProposals().filter((x) => x.real === false).sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1))) {
    for (const l of p.legs) {
      const seg = weakSegmentOf(l);
      if (!seg || !l.settled) continue;
      const list = recent.get(seg) ?? [];
      if (list.length < 150) list.push({ won: !!l.won, prob: l.prob });
      recent.set(seg, list);
    }
  }
  const set = new Set<string>();
  for (const seg of WEAK_SEGMENTS) {
    const list = recent.get(seg) ?? [];
    const rate = list.length ? list.filter((x) => x.won).length / list.length : 0;
    const announced = list.length ? list.reduce((s, x) => s + x.prob, 0) / list.length : 1;
    if (!(list.length >= 100 && Math.abs(rate - announced) <= 0.05)) set.add(seg);
  }
  suspendedMemo = { at: Date.now(), set };
  return set;
}

async function applyPatterns(
  legs: CandidateLeg[],
  live: LiveFixture,
  observed: ObservedLiveCounts | undefined,
  stats: LiveMatchStats | undefined,
  real: boolean,
  all?: SofaPeriodStats | null,
  referee?: RefereeEffect | null,
  adv?: AdvancedPoint
): Promise<void> {
  const point = {
    minute: live.minute,
    h: live.homeGoals,
    a: live.awayGoals,
    sot: stats?.shotsOnTargetHome != null ? stats.shotsOnTargetHome + (stats.shotsOnTargetAway ?? 0) : undefined,
    corners: observed?.corners,
    cards: observed?.cards,
    ...(adv ?? advancedOf(all) ?? {}),
  };
  const extra = { refereeCardRatio: referee?.ratio ?? null };
  for (const leg of legs) {
    const done = leg.market === 'total_buts' ? point.h + point.a : leg.market === 'corners' ? point.corners ?? 0 : leg.market === 'cartons' ? point.cards ?? 0 : 0;
    const adj = await patternAdjust(leg.market, leg.selection, leg.prob, point, real, done, extra).catch(() => null);
    if (!adj) continue;
    leg.prob = adj.prob;
    leg.evidence += adj.note;
  }
}

interface LegWithContext {
  leg: CandidateLeg;
  fixtureId: number;
  match: MatchRef;
  live: LiveFixture;
}

function toProposalLeg(item: LegWithContext): InPlayProposalLeg {
  return {
    market: item.leg.market,
    selection: item.leg.selection,
    prob: item.leg.prob,
    rawProb: item.leg.rawProb,
    evidence: item.leg.evidence,
    fixtureId: item.fixtureId,
    league: item.match.league,
    homeTeam: item.match.homeTeam,
    awayTeam: item.match.awayTeam,
    scoreLabel: `${item.live.homeGoals}-${item.live.awayGoals}`,
    projection: item.leg.projection,
    poly: polyForLeg(item.match.homeTeam, item.match.awayTeam, item.leg.market, item.leg.selection),
    waitForOdds: item.leg.waitForOdds,
    estOdds: item.leg.estOdds,
  };
}

/**
 * Enrichit le raisonnement de chaque jambe via Omniroute, à partir du
 * contexte déjà disponible (mémoire d'auto-apprentissage, forme des
 * équipes) — ne modifie JAMAIS les probabilités calculées. Fonctionne aussi
 * bien pour un pari simple (1 jambe) qu'un combo multi-matchs (plusieurs).
 * Best-effort : toute panne (config absente, réseau, JSON invalide) renvoie
 * les jambes telles quelles, jamais bloquant.
 */
async function formulateWithOmniroute(items: LegWithContext[], checkpointLabel: string): Promise<LegWithContext[]> {
  if (items.length === 0) return items;

  const omnirouteConfig = await loadOmnirouteConfig();
  if (!omnirouteConfig) return items;

  let digest: string | null = null;
  try { digest = getAgentLearningDigest(); } catch { /* pas encore de règle apprise : silencieux */ }

  const focusContexts = items
    .map((item) => {
      try {
        const note = renderFocusNote(getFocusNoteByTeams(item.match.homeTeam, item.match.awayTeam));
        return note ? `${item.match.homeTeam} vs ${item.match.awayTeam} : ${note}` : null;
      } catch {
        return null;
      }
    })
    .filter((n): n is string => Boolean(n));

  const legsText = items
    .map((item, i) =>
      `${i + 1}. ${item.match.homeTeam} vs ${item.match.awayTeam} (${item.match.league}, minute ${item.live.minute}, score ${item.live.homeGoals}-${item.live.awayGoals}) — ` +
      `[${item.leg.market}] ${item.leg.selection} — probabilité calculée : ${(item.leg.prob * 100).toFixed(0)}% (${item.leg.evidence})`
    )
    .join('\n');

  const systemPrompt =
    "Tu formules des pronostics de football EN COURS DE MATCH à partir de probabilités DÉJÀ CALCULÉES statistiquement (modèle de Poisson recalibré en direct). " +
    "RÈGLE ABSOLUE : ne recalcule jamais ces probabilités, ne les remets jamais en question, ne les modifie jamais — reprends-les EXACTEMENT telles quelles. " +
    "Ton seul rôle : enrichir le raisonnement de chaque jambe avec le contexte fourni (mémoire d'auto-apprentissage, forme des équipes), en français, factuel, sans invention. " +
    'Réponds en JSON strict, rien autour : {"legs": [{"market": "string", "reasoning": "string"}]} — un objet par jambe, EXACTEMENT dans le même ordre, le même nombre, et le même identifiant de marché.';

  const userPrompt =
    `Checkpoint : ${checkpointLabel}${items.length > 1 ? ` — combo de ${items.length} matchs du même créneau` : ' — pari simple'}\n\n` +
    `Jambes calculées (NE PAS changer les probabilités) :\n${legsText}\n` +
    (digest ? `\n${digest}\n` : '') +
    (focusContexts.length > 0 ? `\nContexte déjà collecté sur ces matchs :\n${focusContexts.join('\n')}\n` : '');

  try {
    const result = await askOmnirouteLight(systemPrompt, userPrompt, omnirouteConfig);
    if (!result) return items;

    const jsonMatch = result.text.match(/\{[\s\S]*\}/);
    const parsed = JSON.parse(jsonMatch ? jsonMatch[0] : result.text);
    const enrichedLegs: Array<{ market: string; reasoning: string }> = parsed.legs || [];

    return items.map((item, i) => {
      const enriched = enrichedLegs[i];
      // Garde-fou : si l'ordre/le marché renvoyé ne correspond pas exactement,
      // on garde le raisonnement d'origine plutôt que de risquer un mélange.
      if (!enriched?.reasoning || enriched.market !== item.leg.market) return item;
      return { ...item, leg: { ...item.leg, evidence: enriched.reasoning } };
    });
  } catch (error: any) {
    console.warn('[Scan en direct] Enrichissement Omniroute échoué (chiffres calculés conservés):', error.message);
    return items;
  }
}

/** Identifiant court et stable d'une sélection (deux lignes d'un même marché ≠). */
function selectionSlug(selection: string): string {
  return selection.normalize('NFD').replace(/[^a-z0-9]+/gi, '').toLowerCase().slice(0, 24);
}

function buildProposalFromItems(
  kind: 'minute20' | 'minute60' | 'halftime',
  items: LegWithContext[],
  window: string,
  real: boolean
): InPlayProposal | null {
  if (items.length === 0) return null;

  const combinedProb = items.reduce((product, item) => product * item.leg.prob, 1);

  return {
    // Inclut le marché (pas seulement le fixtureId) : le pipeline fictif crée
    // plusieurs propositions indépendantes pour le MÊME match+checkpoint (une
    // par marché qualifié) — sans ça, leurs ids entreraient en collision.
    id: `inplay-${kind}-${items.map((i) => `${i.fixtureId}-${i.leg.market}-${selectionSlug(i.leg.selection)}`).join('-')}`,
    kind,
    createdAt: new Date().toISOString(),
    minute: items[0].live.minute,
    window,
    legs: items.map(toProposalLeg),
    combinedProb,
    real,
  };
}

/**
 * Le pari (ou combiné) en clair d'abord, jamais noyé dans le jargon interne
 * (fenêtre de checkpoint, libellés techniques) — demande explicite : on doit
 * pouvoir lire le message et savoir IMMÉDIATEMENT quoi jouer, sans avoir à
 * déchiffrer la structure du message.
 */
/**
 * Réservation d'un pari avant son envoi : même match + mêmes sélections + même moment (20e, 60e, mi-temps) = une seule fois,
 * gardée 24 h et persistée (survit aux redémarrages et aux deux tâches qui tournent en parallèle).
 */
const CLAIMED_KEY = '@claimed_picks';
let claimed: Map<string, number> | null = null;
let claimedLoading: Promise<void> | null = null;

async function ensureClaimedLoaded(): Promise<void> {
  if (claimed) return;
  claimedLoading ??= (async () => {
    try {
      claimed = new Map(Object.entries(JSON.parse((await AsyncStorage.getItem(CLAIMED_KEY)) ?? '{}')));
    } catch {
      claimed = new Map();
    }
  })();
  await claimedLoading;
}

async function claimPick(p: InPlayProposal): Promise<boolean> {
  await ensureClaimedLoaded();
  const key = p.legs.map((l) => `${normalizeTeamName(l.homeTeam)}|${normalizeTeamName(l.awayTeam)}|${l.selection}`).sort().join('+') + `|${p.kind}`;
  const now = Date.now();
  for (const [k, at] of claimed!) if (now - at > 24 * 3_600_000) claimed!.delete(k);
  if (claimed!.has(key)) return false;
  claimed!.set(key, now);
  AsyncStorage.setItem(CLAIMED_KEY, JSON.stringify(Object.fromEntries(claimed!))).catch(() => {});
  return true;
}

async function notifyProposal(proposal: InPlayProposal): Promise<void> {
  const emoji = proposal.kind === 'minute20' ? '⚡' : '⏱️';

  if (proposal.legs.length === 1) {
    const leg = proposal.legs[0];
    const title = `${emoji} ${proposal.minute}e — ${leg.homeTeam} ${leg.scoreLabel} ${leg.awayTeam}`;
    const body = `🎯 Pari : ${leg.selection}\nConfiance : ${(leg.prob * 100).toFixed(0)}%`;
    await sendLocalNotification(title, body, { kind: proposal.kind });
    return;
  }

  const title = `${emoji} ${proposal.minute}e — Combiné ${proposal.legs.length} matchs (${(proposal.combinedProb * 100).toFixed(0)}% combiné)`;
  const body = proposal.legs
    .map((l, i) => `${i + 1}) ${l.homeTeam} ${l.scoreLabel} ${l.awayTeam}\n   🎯 ${l.selection} (${(l.prob * 100).toFixed(0)}%)`)
    .join('\n');
  await sendLocalNotification(title, body, { kind: proposal.kind });
}

function findLiveFixture(scheduled: { homeTeam: string; awayTeam: string }, liveFixtures: LiveFixture[]): LiveFixture | undefined {
  const sHome = normalizeTeamName(scheduled.homeTeam);
  const sAway = normalizeTeamName(scheduled.awayTeam);
  return liveFixtures.find((f) => {
    const fHome = normalizeTeamName(f.homeTeam);
    const fAway = normalizeTeamName(f.awayTeam);
    return (fHome === sHome || namesLikelyMatch(fHome, sHome)) && (fAway === sAway || namesLikelyMatch(fAway, sAway));
  });
}

function matchRefOfScheduled(m: ScheduledMatch): MatchRef {
  return { homeTeam: m.homeTeam, awayTeam: m.awayTeam, league: m.leagueName, leagueId: m.leagueId };
}

const INTL_BREAK_XG_CACHE_KEY = '@intl_break_xg_cache';
const INTL_BREAK_ANNOUNCED_KEY = '@intl_break_announced_window';

export interface InternationalBreakTickDiagnostics {
  withinWindow: boolean;
  /** Matchs prévus aujourd'hui d'après le calendrier, avant tout filtre. */
  matchesScheduledToday: number;
  /** Combien ont une estimation Omniroute de buts attendus exploitable ce tour
   * (les autres sont retentés au tour suivant, voir la boucle plus bas). */
  matchesWithExpectedGoals: number;
  /** Combien ont été retrouvés "en direct" ce tour (API-Football ou repli
   * Omniroute ciblé) parmi ceux qui avaient une estimation. */
  matchesLiveFound: number;
  /** Combien étaient dans une fenêtre de checkpoint (20e ou 60e minute) PILE
   * à ce tour précis — un compteur à 0 ici est normal la plupart du temps
   * (les fenêtres ne durent que quelques minutes sur un match de 90+). */
  matchesInCheckpointWindow: number;
}

/**
 * Matchs de la trêve internationale (Ligue des Nations, qualifs CAN) prévus
 * AUJOURD'HUI, prêts pour le même traitement que les 5 grands championnats
 * (voir processRealSlot plus bas) — vide en dehors de la fenêtre du
 * calendrier (voir internationalBreak.ts), donc aucun effet le reste de
 * l'année. Contrairement aux 5 grands championnats, aucune cote de marché
 * n'existe pour ces matchs : les buts attendus viennent d'Omniroute (comme le
 * programme fictif), calculés UNE FOIS par match puis mis en cache — sans ce
 * cache, chaque tour (toutes les ~3-15 min) redemanderait la même estimation.
 */
async function getTodaysInternationalBreakMatches(
  omnirouteConfig: OmnirouteConfig | null
): Promise<{ matches: ScheduledMatch[]; diagnostics: Pick<InternationalBreakTickDiagnostics, 'withinWindow' | 'matchesScheduledToday' | 'matchesWithExpectedGoals'> }> {
  // Date LOCALE (comme le reste de l'app, cf. scheduler.ts/todayLocalDateString) :
  // une date UTC ferait basculer un match tôt/tard du mauvais côté de minuit
  // pour un fuseau non-UTC.
  const today = todayLocalDateString();
  const withinWindow = isWithinBreakWindow(INTERNATIONAL_BREAK_CALENDAR, today);
  const todaysMatches = matchesForDate(INTERNATIONAL_BREAK_CALENDAR, today).filter((m) => m.kickoff_utc);
  const diagBase = { withinWindow, matchesScheduledToday: todaysMatches.length };

  if (!omnirouteConfig || todaysMatches.length === 0) {
    return { matches: [], diagnostics: { ...diagBase, matchesWithExpectedGoals: 0 } };
  }

  const cacheRaw = await AsyncStorage.getItem(INTL_BREAK_XG_CACHE_KEY);
  const cache: Record<string, { home: number; away: number }> = cacheRaw ? JSON.parse(cacheRaw) : {};
  let cacheTouched = false;

  const scheduled: ScheduledMatch[] = [];
  for (const m of todaysMatches) {
    const key = `${m.homeTeam}-${m.awayTeam}-${m.date}`;
    let xg = cache[key];
    if (!xg) {
      const estimated = await estimateExpectedGoalsViaOmniroute(
        omnirouteConfig, m.homeTeam, m.awayTeam, m.competition
      ).catch(() => null);
      if (!estimated) continue; // pas d'estimation fiable ce tour : retenté au suivant
      xg = estimated;
      cache[key] = xg;
      cacheTouched = true;
    }

    scheduled.push({
      id: `intl-${key}`,
      leagueId: m.group,
      leagueName: m.competition,
      flag: '🌍',
      homeTeam: m.homeTeam,
      awayTeam: m.awayTeam,
      kickoff_utc: m.kickoff_utc!,
      creneau_display: new Date(m.kickoff_utc!).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
      expectedHomeGoals: xg.home,
      expectedAwayGoals: xg.away,
      odds: { home: 0, draw: 0, away: 0, btts_yes: 0, btts_no: 0, over_2_5: 0, under_2_5: 0 },
      context: `${m.competition} — ${m.group}`,
    });
  }

  if (cacheTouched) await AsyncStorage.setItem(INTL_BREAK_XG_CACHE_KEY, JSON.stringify(cache));
  return { matches: scheduled, diagnostics: { ...diagBase, matchesWithExpectedGoals: scheduled.length } };
}

/**
 * Envoie le calendrier complet de la trêve sur Telegram, UNE SEULE FOIS par
 * fenêtre (marqueur AsyncStorage identifiant la fenêtre elle-même : changer
 * le calendrier pour une nouvelle fenêtre — ex. les journées 3-4 de la CAN en
 * novembre — redéclenche naturellement un envoi, sans code supplémentaire).
 *
 * Le marqueur n'est posé QUE si l'envoi a vraiment réussi (sendTelegramMessage
 * renvoie maintenant un booléen) : sans cette vérification, un échec réseau
 * ponctuel au premier tour marquait quand même "déjà envoyé", et plus aucun
 * tour suivant ne retentait — c'est exactement ce qui s'est produit la
 * première fois (calendrier jamais reçu, marqueur posé quand même).
 */
async function announceInternationalBreakCalendarIfDue(): Promise<void> {
  if (INTERNATIONAL_BREAK_CALENDAR.matches.length === 0) return;

  const windowKey = `${INTERNATIONAL_BREAK_CALENDAR.windowStart}_${INTERNATIONAL_BREAK_CALENDAR.windowEnd}`;
  const alreadyAnnounced = await AsyncStorage.getItem(INTL_BREAK_ANNOUNCED_KEY);
  if (alreadyAnnounced === windowKey) return;

  const sent = await sendInternationalBreakCalendarNow();
  if (sent) await AsyncStorage.setItem(INTL_BREAK_ANNOUNCED_KEY, windowKey);
}

/**
 * Meilleure jambe (la plus probable, seuil MIN_LEG_PROB) d'un match candidat
 * à un checkpoint donné, ou null si aucune ne qualifie.
 */
async function bestLegFor(
  kind: 'minute20' | 'minute60',
  scheduled: ScheduledMatch,
  live: LiveFixture
): Promise<LegWithContext[]> {
  const match = matchRefOfScheduled(scheduled);
  // Compo officielle (vérifiée ~15 min avant) : joueurs clés absents → buts attendus de l'équipe réduits (plafonné).
  const lineup = await getLineupCheck(scheduled.homeTeam, scheduled.awayTeam).catch(() => null);
  const preMatchExpectedGoals = {
    home: scheduled.expectedHomeGoals * (lineup?.home.goalFactor ?? 1),
    away: scheduled.expectedAwayGoals * (lineup?.away.goalFactor ?? 1),
  };
  await ensureOddsLoaded();
  await ensureLineLimitsLoaded();
  await ensureMarketOffLoaded();
  await ensureRemovedLoaded();
  const currentStats = await fetchRealLiveStats(live);
  // Corners et cartons déjà comptés (sources live gratuites) : sans eux, le
  // pipe réel ne pouvait proposer que des marchés de buts.
  const freeStats = await fetchFreeLiveStats(live).catch(() => undefined);
  const observedLive = freeStats?.observed;
  const situation: Situation = { features: freeStats?.features ?? null, real: true, referee: await refereeEffect(live.homeTeam, live.awayTeam) };

  const rawLegs = kind === 'minute20'
    ? await buildLegs20(match, live.fixtureId, live, preMatchExpectedGoals, currentStats, observedLive, situation)
    : buildLegs60(live, preMatchExpectedGoals, currentStats, observedLive, await getMatchTrend(match.homeTeam, match.awayTeam), situation);
  rawLegs.push(...(await playerShotCandidates(live)));
  await applyPatterns(rawLegs, live, observedLive, currentStats, true, freeStats?.all, situation.referee);
  // Marchés où le modèle se trompe trop (mesuré) : retirés du pipe RÉEL tant que le fictif ne les a pas rendus fiables.
  const suspended = await suspendedRealSegments();
  for (let i = rawLegs.length - 1; i >= 0; i--) if (suspended.has(weakSegmentOf(rawLegs[i]) ?? '')) rawLegs.splice(i, 1);

  // Tous les marchés concourent ; les plus sûrs passent devant, un seul par
  // marché (et par fenêtre 1ère MT / match).
  // Paris réels : au plus 75 % (cote juste ≥ 1,33) — au-delà, la cote proposée
  // par les bookmakers est trop faible pour valoir la mise.
  // + cote estimée du bookmaker sous le plancher (apprise des cotes saisies) : écarté.
  // Tableau bet365 réel (MoviOdds, sans clé) + 365Scores : cotes et lignes réellement proposées sur CE match.
  if (lineup) for (const l of rawLegs) l.evidence += lineup.note;
  const ref = rawLegs.length > 0 ? await getRefOdds(match.homeTeam, match.awayTeam) : null;
  // Un pari déjà proposé sur ce match (même marché, fenêtre et côté) n'est jamais reproposé à un autre checkpoint.
  const takenShapes = existingRealShapes(live.homeTeam, live.awayTeam);
  const playable = rawLegs.filter(
    (l) =>
      worthProposing(l) &&
      !takenShapes.has(legShapeKey(l.market, l.selection)) &&
      // Ligne inexistante ou marché non proposé, signalés par l'utilisateur : retiré, pas reproposé.
      !isLegRemoved(live.homeTeam, live.awayTeam, l.market, l.selection) &&
      // Marché que le bookmaker ne propose pas pour l'instant sur ce match (signalé par l'utilisateur).
      !isMarketOff(live.fixtureId, l.projection?.unit ?? l.market) &&
      // Ligne absente du tableau bet365 en ce moment : ce pari n'existe pas chez lui.
      legLineOffered(ref, l.market, l.selection) !== false &&
      l.prob <= REAL_MAX_LEG_PROB
  );
  await ensureRefCorrections().catch(() => {});
  const modelOdds = (l: CandidateLeg, noRefCorrection = false) =>
    estimateLegOdds(
      l,
      l.projection ? getDeltaCorrection(l.projection.unit).dispersion : 1,
      live.minute,
      l.projection
        ? featuresOf(l.projection.unit, live.minute, l.projection.observed, {
            goals: live.homeGoals + live.awayGoals,
            sot: (currentStats?.shotsOnTargetHome ?? 0) + (currentStats?.shotsOnTargetAway ?? 0),
            reds: 0,
          })
        : undefined,
      { noRefCorrection }
    ).odds;
  const oddsOf = (l: CandidateLeg): number => {
    const model = modelOdds(l);
    const bet365 = refOddsForLeg(ref, l.market, l.selection);
    if (bet365 == null) return model;
    // Vraie cote disponible : elle remplace l'estimation, et l'écart du modèle est mesuré.
    l.evidence += ` Cote bet365 lue : ${bet365.toFixed(2)} (estimation du modèle : ${model.toFixed(2)}).`;
    void recordRefComparison({ key: `${live.fixtureId}|${l.selection}`, market: l.market, selection: l.selection, minute: live.minute, modelProb: l.prob, estModel: modelOdds(l, true), ref: bet365 });
    // Bookmaker de l'utilisateur = 1xBet : la cote bet365 est ramenée à son équivalent 1xBet quand l'écart est mesuré.
    const x1 = toX1Odds(l.market, l.selection, bet365);
    if (x1 !== bet365) l.evidence += ` Cote ajustée à ton bookmaker : ${x1.toFixed(2)}.`;
    return x1;
  };
  // Secours : ni bet365 (MoviOdds, 365Scores) ne propose ce pari — cote juste Bet Better (sans marge, réduite de 7 %) pour un total de buts.
  const backup = new Map<CandidateLeg, number>();
  for (const l of playable) {
    if (l.market !== 'total_buts' || refOddsForLeg(ref, l.market, l.selection) != null) continue;
    const b = await backupTotalGoalsOdds(match.homeTeam, match.awayTeam, l.selection).catch(() => null);
    if (b) backup.set(l, Math.round(b.fairOdds * 0.93 * 100) / 100);
  }
  // Cote saisie sous le plancher : l'estimation est ramenée à l'écart mesuré avec la cote réelle, le pari revient quand elle remonte.
  const withOdds = playable.map((l) => ({ leg: l, odds: (backup.get(l) ?? oddsOf(l)) * removedOddsFactor(live.homeTeam, live.awayTeam, l.market, l.selection) }));
  // Plancher de cote : sous 1,40 estimé, le pari n'est PAS proposé. Il est gardé en attente (affiché dans le
  // créneau) et réévalué à chaque passage : s'il atteint 1,40 avec l'évolution du match, il est proposé.
  const waiting = withOdds.filter((x) => x.odds < MIN_ESTIMATED_ODDS).sort((a, b) => b.leg.prob - a.leg.prob).slice(0, 4);
  await setOddsWatch(
    live.fixtureId,
    waiting.map((x) => ({
      homeTeam: match.homeTeam,
      awayTeam: match.awayTeam,
      selection: x.leg.selection,
      prob: x.leg.prob,
      estimatedOdds: x.odds,
      minute: live.minute,
    }))
  );
  // Le marché le plus OPTIMAL d'abord : probabilité × cote estimée × chance que le bookmaker le propose
  // (à probabilité égale, la meilleure cote ; une ligne probablement absente passe derrière).
  const eligible = withOdds
    .filter((x) => x.odds >= MIN_ESTIMATED_ODDS)
    .map((x) => ({ ...x, leg: { ...x.leg, estOdds: x.odds } }))
    .sort((a, b) => b.leg.prob * b.odds * (b.leg.availability ?? 1) - a.leg.prob * a.odds * (a.leg.availability ?? 1))
    .map((x) => x.leg);
  const seen = new Set<string>();
  const best: LegWithContext[] = [];
  for (const leg of eligible) {
    const key = legMarketWindow(leg);
    if (seen.has(key)) continue;
    seen.add(key);
    best.push({ leg, fixtureId: live.fixtureId, match, live });
    if (best.length >= REAL_LEGS_PER_MATCH) break;
  }
  return best;
}

/** Marché + fenêtre d'une jambe (corners 1ère MT ≠ corners du match). */
function legMarketWindow(leg: CandidateLeg): string {
  return `${leg.market}${/sur le match/i.test(leg.selection) ? '-ft' : ''}`;
}

/** Marché + fenêtre + côté : le fictif apprend les deux côtés d'un marché. */
function legDedupSuffix(leg: CandidateLeg): string {
  return `${legMarketWindow(leg)}${/^moins de|^0-0|ne marquent pas|\(non\)/i.test(leg.selection) ? '-under' : ''}`;
}

/**
 * Paris RÉELS d'un créneau, pour un checkpoint donné : paris simples ; des combinés seulement avec une recette validée
 * par l'entraînement du fictif (comboTrainer.ts), voir le détail dans le corps de la fonction.
 */
/** Déclenche l'analyse IA du coach (20e ou 60e) sur le téléphone : une seule fois par match et par moment, sans rien bloquer. */
async function requestCoachAnalysis(kind: 'minute20' | 'minute60', scheduled: ScheduledMatch, live: LiveFixture): Promise<void> {
  try {
    const checkpoint = kind === 'minute20' ? '20' : '60';
    const day = new Date().toISOString().slice(0, 10);
    if (await getAnalysis(analysisKey(scheduled.homeTeam, scheduled.awayTeam, day, checkpoint))) return;
    const samples = await samplesFor(scheduled.homeTeam, scheduled.awayTeam);
    if (samples.length === 0) return;
    await runCoachAnalysis({ homeTeam: scheduled.homeTeam, awayTeam: scheduled.awayTeam, league: scheduled.leagueName, day, checkpoint, minute: live.minute, samples });
  } catch (error: any) {
    console.warn('[Entraîneurs] Analyse IA non lancée:', error?.message);
  }
}

async function processRealSlotCheckpoint(
  kind: 'minute20' | 'minute60',
  slotMatchCount: number,
  candidates: Array<{ scheduled: ScheduledMatch; live: LiveFixture }>,
  window: string,
  checkpointLabel: string,
  alreadyProposed: Set<string>,
  fresh: InPlayProposal[]
): Promise<void> {
  if (candidates.length === 0) return;

  // Analyse IA de l'entraîneur de la ligue pour chaque match réel du créneau (mode ombre : sans attendre, sans rien bloquer).
  for (const { scheduled, live } of candidates) void requestCoachAnalysis(kind, scheduled, live);

  // Chaque match du créneau est indépendant des autres — vérifiés en
  // parallèle (petit créneau réel, 5 grands championnats, jamais plus d'une
  // poignée de matchs simultanés : pas besoin de borner la concurrence ici).
  const perMatchResults = await mapWithConcurrency(candidates, candidates.length, async ({ scheduled, live }) => {
    try {
      return await bestLegFor(kind, scheduled, live);
    } catch (error: any) {
      console.warn(`[Scan en direct] Vérification réelle de ${scheduled.homeTeam} vs ${scheduled.awayTeam} échouée:`, error?.message);
      return [] as LegWithContext[];
    }
  });
  // Règle BLOCK_1X2_SOUS_50 (validator.ts) : jamais de 1X2 sous 50 %.
  const perMatchLegs = perMatchResults
    .map((legs) => legs.filter((l) => !(l.leg.market === '1X2' && l.leg.prob < 0.5)))
    .filter((r) => r.length > 0);
  // Avis de l'entraîneur de la ligue : son poids est nul tant que sa preuve n'est pas faite, puis croît avec l'écart mesuré (coachDesk.ts).
  for (const items of perMatchLegs) {
    const adj = await weightedCoachAdjust(items.map((x) => ({ market: x.leg.market, selection: x.leg.selection, prob: x.leg.prob, league: x.match.league, homeTeam: x.match.homeTeam, awayTeam: x.match.awayTeam })));
    if (!adj) continue;
    items.forEach((x, i) => {
      const a = adj[i];
      if (!a || a.adjust === 0) return;
      x.leg.prob = Math.max(0.01, Math.min(0.99, x.leg.prob + a.adjust));
      x.leg.evidence += ` Avis de l'entraîneur (poids ${a.weight.toFixed(2)}) : ${a.stance}, ${a.adjust > 0 ? '+' : ''}${(a.adjust * 100).toFixed(1)} pt.`;
    });
    // Un avis contraire peut faire passer un pari sous le seuil : il n'est alors pas proposé.
    for (let i = items.length - 1; i >= 0; i--) if (items[i].leg.prob < MIN_LEG_PROB) items.splice(i, 1);
  }
  const withLegs = perMatchLegs.filter((r) => r.length > 0);
  if (withLegs.length === 0) return;
  perMatchLegs.length = 0;
  perMatchLegs.push(...withLegs);

  const emit = async (items: LegWithContext[], label: string) => {
    // Dernier contrôle avant d'envoyer : le score des sources live gratuites doit être celui sur lequel le pari a été calculé
    // (un but tombé entre-temps change tout). Sources muettes : on n'envoie pas non plus un pari sur un score invérifiable.
    for (const item of items) {
      const hub = await hubLiveStatus(item.match.homeTeam, item.match.awayTeam).catch(() => null);
      if (!hub || hub.homeGoals !== item.live.homeGoals || hub.awayGoals !== item.live.awayGoals) return;
    }
    const enriched = await formulateWithOmniroute(items, checkpointLabel);
    const proposal = buildProposalFromItems(kind, enriched, label ? `${window} · ${label}` : window, true);
    if (!proposal) return;
    // Un même pari n'est JAMAIS envoyé deux fois (deux passages simultanés, relances à chaque minute) : réservation avant l'envoi,
    // et enregistrement immédiat (un passage coupé en route ne le fait pas renvoyer).
    if (!(await claimPick(proposal))) return;
    // Doublon d'un pari déjà enregistré (même match, marché, fenêtre, côté) : ni affiché, donc ni notifié sur Telegram.
    const saved = appendInPlayProposals([proposal]).length > 0;
    for (const item of items) alreadyProposed.add(`${item.fixtureId}-${kind}`);
    if (!saved) return;
    fresh.push(proposal);
    void recordShadowVerdict({ id: proposal.id, legs: proposal.legs, kind: proposal.kind });
    await notifyProposal(proposal);
  };

  const liveMatches = perMatchLegs.length;
  // Créneau d'un seul match en direct : paris simples.
  if (slotMatchCount < 2 || liveMatches === 1) {
    for (const items of perMatchLegs) for (const item of items) await emit([item], '');
    return;
  }

  // Plusieurs matchs en direct : des combinés SEULEMENT si une recette validée par le fictif existe (plus de 65 % sur 500
  // combinés ou plus (de 2 ou de 3), voir comboTrainer.ts) ; la même fonction de choix sert à l'entraînement et ici. Sinon, paris simples.
  // (Les combinés réels n'avaient réussi que 20 fois sur 67 avant ce changement, contre 61 % pour les paris simples.)
  const validated = await bestValidatedRecipe().catch(() => null);
  if (validated) {
    type Candidate = ComboLeg & { item: LegWithContext };
    const candidates: Candidate[] = perMatchLegs.flat().map((item) => ({ fixtureId: item.fixtureId, market: item.leg.market, selection: item.leg.selection, prob: item.leg.prob, item }));
    let sent = 0;
    for (const combo of pickCombos(validated.recipe, candidates, 2)) {
      const prob = combo.reduce((acc, c) => acc * c.prob, 1);
      const before = fresh.length;
      await emit(combo.map((c) => c.item), `Combiné (${(prob * 100).toFixed(1)}%)`);
      if (fresh.length > before) sent++;
    }
    if (sent > 0) return;
  }

  // Paris simples d'un créneau à plusieurs matchs : les 2 jambes les plus probables de chaque match, 6 au plus au total.
  const singles = perMatchLegs.flatMap((items) => [...items].sort((x, y) => y.leg.prob - x.leg.prob).slice(0, 2)).sort((x, y) => y.leg.prob - x.leg.prob).slice(0, 6);
  for (const item of singles) await emit([item], '');
}

/**
 * Traite un créneau de matchs RÉELS (5 grands championnats ou compétitions
 * internationales pendant la trêve, voir runInPlayComboTick) : cherche le
 * relevé live de chaque match (API-Football en priorité, repli Omniroute
 * ciblé si absent du relevé partagé), puis délègue à
 * processRealSlotCheckpoint pour les deux checkpoints.
 */
/** Une source de confirmation (Sportmonks, SofaScore) a-t-elle ce match dans
 * sa liste "en cours" ? Toujours par correspondance floue de noms d'équipes
 * (aucun identifiant commun entre ces sources et le planning). */
function matchConfirmedBy(
  matches: Array<{ homeTeam: string; awayTeam: string }>,
  scheduled: { homeTeam: string; awayTeam: string }
): boolean {
  return matches.some((m) =>
    namesLikelyMatch(normalizeTeamName(m.homeTeam), normalizeTeamName(scheduled.homeTeam)) &&
    namesLikelyMatch(normalizeTeamName(m.awayTeam), normalizeTeamName(scheduled.awayTeam))
  );
}

async function processRealSlot(
  slotMatches: ScheduledMatch[],
  liveFixtures: LiveFixture[],
  omnirouteConfig: OmnirouteConfig | null,
  alreadyProposed: Set<string>,
  fresh: InPlayProposal[],
  sportmonksInPlay: SportmonksInPlayMatch[] | null,
  sofaScoreInPlay: SofaScoreInPlayMatch[] | null
): Promise<{ liveFound: number; inCheckpointWindow: number }> {
  if (slotMatches.length === 0) return { liveFound: 0, inCheckpointWindow: 0 };

  const candidates20: Array<{ scheduled: ScheduledMatch; live: LiveFixture }> = [];
  const candidates60: Array<{ scheduled: ScheduledMatch; live: LiveFixture }> = [];
  let liveFound = 0;

  for (const scheduled of slotMatches) {
    let live = findLiveFixture(scheduled, liveFixtures);
    // Repli Omniroute CIBLÉ sur ce match précis (pas la découverte large du
    // pipeline fictif) : un match d'argent réel absent du relevé live
    // partagé — API-Football en panne, ou simplement pas mentionné par la
    // découverte Omniroute générale — ne doit jamais rester sans
    // vérification, sous peine de rater une notification de pari réel.
    // Bornage au coup d'envoi théorique (± 130 min) pour ne pas interroger
    // Omniroute sur des matchs qui n'ont clairement pas encore commencé ou
    // sont clairement terminés.
    //
    // Confirmation Sportmonks/SofaScore AVANT d'appeler Omniroute (quand
    // disponibles) : ces deux sources disent si ce match est VRAIMENT en
    // cours en ce moment, sans consommer le moindre agent Omniroute pour les
    // matchs qui ne le sont pas — ça évite de solliciter des agents déjà
    // sous pression (circuit breaker) pour rien. Ni l'une ni l'autre ne
    // fournit la minute exacte ici (voir sportmonks.ts/sofaScore.ts) : seul
    // Omniroute la donne, ce filtre décide juste si ça vaut le coup de la
    // lui demander. On ne saute l'appel que si TOUTES les sources
    // effectivement disponibles ce tour s'accordent à dire "non" — une
    // seule source manquante ou en désaccord suffit à laisser passer.
    // Sources live gratuites avant les fournisseurs IA.
    if (!live) {
      const hub = await hubLiveStatus(scheduled.homeTeam, scheduled.awayTeam).catch(() => null);
      if (hub) {
        live = {
          statusShort: hub.statusShort,
          homeTeam: scheduled.homeTeam,
          awayTeam: scheduled.awayTeam,
          homeGoals: hub.homeGoals,
          awayGoals: hub.awayGoals,
          fixtureId: syntheticFixtureId(scheduled.homeTeam, scheduled.awayTeam, hubDateKey()),
          minute: hub.minute,
          league: scheduled.leagueName,
          sofaEventId: hub.provider === 'LiveScore' ? hub.eventId : undefined,
        };
      }
    }
    if (!live && omnirouteConfig) {
      const elapsedMs = Date.now() - Date.parse(scheduled.kickoff_utc);
      const withinKickoffWindow = Number.isFinite(elapsedMs) && elapsedMs >= 0 && elapsedMs <= 130 * 60 * 1000;

      const availableVerdicts = [
        sportmonksInPlay !== null ? matchConfirmedBy(sportmonksInPlay, scheduled) : null,
        sofaScoreInPlay !== null ? matchConfirmedBy(sofaScoreInPlay, scheduled) : null,
      ].filter((v): v is boolean => v !== null);
      const allAvailableSourcesSayNotLive = availableVerdicts.length > 0 && availableVerdicts.every((v) => !v);

      if (withinKickoffWindow && !allAvailableSourcesSayNotLive) {
        live = (await fetchOmnirouteMatchStatus(
          omnirouteConfig, scheduled.homeTeam, scheduled.awayTeam, scheduled.leagueName
        ).catch(() => null)) ?? undefined;
      }
    }
    if (!live) continue;
    liveFound++;

    if (
      live.statusShort === '1H' &&
      live.minute >= CHECKPOINT20_MIN_MINUTE && live.minute <= CHECKPOINT20_MAX_MINUTE &&
      !alreadyProposed.has(`${live.fixtureId}-minute20`)
    ) {
      candidates20.push({ scheduled, live });
    }

    if (
      live.statusShort === '2H' &&
      live.minute >= CHECKPOINT60_MIN_MINUTE && live.minute <= CHECKPOINT60_MAX_MINUTE &&
      !alreadyProposed.has(`${live.fixtureId}-minute60`)
    ) {
      candidates60.push({ scheduled, live });
    }
  }

  await processRealSlotCheckpoint(
    'minute20', slotMatches.length, candidates20,
    `20e → pause + match complet`, '20e minute — 1ère mi-temps + BTTS/total du match',
    alreadyProposed, fresh
  );
  await processRealSlotCheckpoint(
    'minute60', slotMatches.length, candidates60,
    `60e → fin de match`, '60e minute — reste du match',
    alreadyProposed, fresh
  );

  return { liveFound, inCheckpointWindow: candidates20.length + candidates60.length };
}

/**
 * Un tour de scan. Appelé par la tâche de fond (toutes les ~15 min) et par
 * la boucle de premier plan (3 min). Ne notifie jamais deux fois le même
 * match pour le même checkpoint. `liveFixtures` est déjà récupéré par
 * backgroundTasks.ts (un seul relevé /fixtures?live=all par tour, partagé
 * avec liveMarkers.ts) — avant ce partage, chaque module refaisait sa propre
 * requête, doublant la consommation du quota API-Football à chaque tour.
 */
export interface InPlayComboTickResult {
  freshProposals: number;
  intlBreak: InternationalBreakTickDiagnostics;
  /** null = Sportmonks non configuré ou appel en échec ce tour (repli
   * Omniroute à l'aveugle, comportement d'avant) ; sinon, nombre de matchs
   * confirmés en 1ère/2e mi-temps ou à la pause dans le monde entier. */
  sportmonksConfirmedMatches: number | null;
  /** Même principe que sportmonksConfirmedMatches, côté SofaScore (aucune
   * clé requise, mais bloqué par leur protection anti-bot selon le réseau —
   * null recouvre les deux cas : injoignable ce tour). */
  sofaScoreConfirmedMatches: number | null;
  /** Raison précise du null ci-dessus : "clé absente" et "appel en échec"
   * s'affichaient jusqu'ici sous le même message générique, rendant
   * impossible de distinguer une clé manquante d'une clé invalide ou d'un
   * blocage réseau sans deviner. Absent quand sportmonksConfirmedMatches
   * n'est pas null (pas d'erreur à expliquer). */
  sportmonksError?: string;
}

/**
 * Statut en direct d'un match du programme via SofaScore : minute, score,
 * tirs cadrés, corners et cartons. null si le match n'y est pas connu, pas
 * encore commencé ou si SofaScore ne répond pas (l'appelant retombe sur les
 * fournisseurs IA). Un match terminé est renvoyé avec le statut 'FT' : c'est
 * ce relevé qui permet ensuite de le régler (voir dailyReview.ts).
 */
async function fetchSofaLiveDetail(scheduled: FictionalMatch): Promise<LiveFixtureDetail | null> {
  try {
    // Sources live gratuites d'abord (LiveScore, FotMob, 365Scores, ESPN…) :
    // les fournisseurs IA ne sont plus qu'un dernier recours pour le statut.
    const eventId = await getSofaEventId(scheduled.fixtureId);
    let event = eventId ? await fetchSofaEvent(eventId).catch(() => null) : null;
    if (!event || event.statusShort === 'NS' || event.statusShort === 'OTHER') {
      event = await hubLiveStatus(scheduled.homeTeam, scheduled.awayTeam).catch(() => null);
    }
    if (!event || event.statusShort === 'NS' || event.statusShort === 'OTHER') return null;
    const primary = eventId ? await fetchSofaStats(eventId).catch(() => null) : null;
    const stats = await hubStats(scheduled.homeTeam, scheduled.awayTeam, hubDateKey(), primary).catch(() => primary);
    return {
      statusShort: event.statusShort,
      homeTeam: scheduled.homeTeam,
      awayTeam: scheduled.awayTeam,
      homeGoals: event.homeGoals,
      awayGoals: event.awayGoals,
      fixtureId: scheduled.fixtureId,
      minute: event.minute,
      league: scheduled.league,
      sofaEventId: eventId ?? undefined,
      shotsOnTargetHome: stats?.all?.shotsOnTargetHome,
      shotsOnTargetAway: stats?.all?.shotsOnTargetAway,
      cornersTotal: stats?.all?.corners,
      cardsTotal: stats?.all?.cards,
      adv: advancedOf(stats?.all),
    };
  } catch {
    return null;
  }
}

const REAL_XG_FALLBACK_CACHE_KEY = '@real_xg_fallback_cache';

/**
 * Matchs du planning réel sans cotes exploitables : au lieu de les écarter
 * (un seul marché proposé sur toute la journée, rien à la 60e), buts
 * attendus estimés par l'IA (une fois par match et par jour, mis en cache),
 * à défaut moyenne neutre d'un match. La projection repose ensuite sur le
 * score, la minute et les tirs réels du match.
 */
async function withFallbackExpectedGoals(
  skipped: ScheduledMatchDetail[],
  omnirouteConfig: OmnirouteConfig | null
): Promise<ScheduledMatch[]> {
  if (skipped.length === 0) return [];
  const today = todayLocalDateString();
  const raw = await AsyncStorage.getItem(REAL_XG_FALLBACK_CACHE_KEY);
  const stored: { date: string; xg: Record<string, { home: number; away: number }> } = raw
    ? JSON.parse(raw)
    : { date: today, xg: {} };
  const cache = stored.date === today ? stored.xg : {};
  let touched = false;

  const result: ScheduledMatch[] = [];
  for (const m of skipped) {
    let xg = cache[m.id];
    if (!xg && omnirouteConfig) {
      const estimated = await estimateExpectedGoalsViaOmniroute(omnirouteConfig, m.homeTeam, m.awayTeam, m.leagueName).catch(() => null);
      if (estimated) {
        xg = estimated;
        cache[m.id] = estimated;
        touched = true;
      }
    }
    const goals = xg ?? NEUTRAL_EXPECTED_GOALS;
    result.push({ ...m, expectedHomeGoals: goals.home, expectedAwayGoals: goals.away });
  }

  if (touched) await AsyncStorage.setItem(REAL_XG_FALLBACK_CACHE_KEY, JSON.stringify({ date: today, xg: cache }));
  return result;
}

/** Paris des stratégies "SI… ALORS" déclenchées par ce match (une fois par stratégie). */
function strategyProposals(
  live: LiveFixture,
  match: MatchRef,
  all: SofaPeriodStats | undefined,
  xg: { home: number; away: number },
  marketOdds: { home: number; away: number } | null,
  real: boolean,
  alreadyProposed: Set<string>
): InPlayProposal[] {
  const odds = marketOdds && marketOdds.home > 1 && marketOdds.away > 1 ? marketOdds : oddsFromExpectedGoals(xg);
  const ctx: StrategyContext = {
    minute: live.minute,
    statusShort: live.statusShort,
    homeGoals: live.homeGoals,
    awayGoals: live.awayGoals,
    shotsHome: all?.shotsTotalHome,
    shotsAway: all?.shotsTotalAway,
    shotsOnTargetHome: all?.shotsOnTargetHome,
    shotsOnTargetAway: all?.shotsOnTargetAway,
    redCards: all?.redCards,
    corners: all?.corners,
    cards: all?.cards,
    fouls: all?.fouls || undefined,
    possessionHome: all?.possessionHome,
    oddsHome: odds.home,
    oddsAway: odds.away,
    oddsFromMarket: Boolean(marketOdds),
    xg,
  };
  // À la pause, un pari de stratégie est « Mi-temps », pas « 60e » : seuls les vrais scans de la 55e-70e minute portent ce nom.
  const kind: 'minute20' | 'minute60' | 'halftime' = live.statusShort === '1H' ? 'minute20' : live.statusShort === 'HT' ? 'halftime' : 'minute60';
  const out: InPlayProposal[] = [];
  for (const bet of evaluateStrategies(ctx, real)) {
    const key = `${live.fixtureId}-strat-${bet.strategyId}`;
    if (alreadyProposed.has(key)) continue;
    const leg: CandidateLeg = { market: bet.market, selection: bet.selection, prob: bet.prob, evidence: bet.evidence };
    // Pari réel : même plancher de cote que les autres paris (estimation sous 1.40 = pas proposé, réévalué au passage suivant).
    if (real) {
      if (isLegRemoved(live.homeTeam, live.awayTeam, leg.market, leg.selection)) continue;
      if (existingRealShapes(live.homeTeam, live.awayTeam).has(legShapeKey(leg.market, leg.selection))) continue;
      const est = estimateLegOdds(leg, 1, live.minute).odds * removedOddsFactor(live.homeTeam, live.awayTeam, leg.market, leg.selection);
      if (est < MIN_ESTIMATED_ODDS) continue;
      leg.estOdds = est;
    }
    const proposal = buildProposalFromItems(kind, [{ leg, fixtureId: live.fixtureId, match, live }], `Stratégie : ${bet.strategyName}`, real);
    if (!proposal) continue;
    proposal.id = `${proposal.id}-strat-${bet.strategyId}`;
    proposal.strategy = bet.strategyId;
    out.push(proposal);
    alreadyProposed.add(key);
  }
  return out;
}

/** Clés "déjà proposé" des stratégies, à partir des propositions existantes. */
function strategyKeys(proposals: InPlayProposal[]): string[] {
  return proposals.filter((p) => p.strategy).flatMap((p) => p.legs.map((l) => `${l.fixtureId}-strat-${p.strategy}`));
}

/** Ajoute des propositions en relisant le fichier juste avant d'écrire : le
 * scan réel rapide et le tour complet peuvent écrire à quelques secondes
 * d'intervalle, aucun ne doit effacer ce que l'autre vient d'ajouter. */
const dupIndex = new WeakMap<object, { ids: Set<string>; keys: Set<string> }>();

/** Renvoie les paris vraiment enregistrés (un doublon écarté ici n'est ni affiché ni notifié). */
function appendInPlayProposals(fresh: InPlayProposal[]): InPlayProposal[] {
  const current = readInPlayProposals();
  // Identifiants et clés de doublon des paris déjà enregistrés : calculés une fois par version du fichier (même tableau
  // tant qu'il n'a pas changé), plus à chaque passage sur les ~10 000 paris.
  let idx = dupIndex.get(current);
  if (!idx) {
    idx = { ids: new Set(current.map((p) => p.id)), keys: new Set(current.map(proposalDuplicateKey).filter((k): k is string => k != null)) };
    dupIndex.set(current, idx);
  }
  const ids = new Set(idx.ids);
  // Doublons : même match (noms normalisés, donc même si deux sources donnent deux
  // identifiants), même marché, même fenêtre, même côté, même checkpoint. Un pari de
  // stratégie qui reprend un pari déjà proposé n'est pas ajouté une seconde fois.
  const keys = new Set(idx.keys);
  const kept: InPlayProposal[] = [];
  for (const p of fresh) {
    if (ids.has(p.id)) continue;
    const key = proposalDuplicateKey(p);
    if (key) {
      if (keys.has(key)) continue;
      keys.add(key);
    }
    kept.push(p);
  }
  // Rien de nouveau : pas de réécriture du fichier (plus de 10 Mo, plusieurs secondes de blocage sur le téléphone).
  if (kept.length === 0) return kept;
  writeInPlayProposals([...current, ...kept]);
  return kept;
}

/** Mêmes équipes d'une source à l'autre (noms normalisés ou proches). */
function sameTeams(a: { homeTeam: string; awayTeam: string }, home: string, away: string): boolean {
  const ok = (x: string, y: string) => normalizeTeamName(x) === normalizeTeamName(y) || namesLikelyMatch(normalizeTeamName(x), normalizeTeamName(y));
  return ok(a.homeTeam, home) && ok(a.awayTeam, away);
}

/** Dates (UTC) d'hier, d'aujourd'hui et de demain : seuls les paris proches sont comparés (le fichier compte des milliers de paris). */
function nearDates(): Set<string> {
  return new Set([-1, 0, 1].map((d) => new Date(Date.now() + d * 86_400_000).toISOString().slice(0, 10)));
}

/** Identités (marché, fenêtre, côté) des paris RÉELS déjà enregistrés sur ce match, tous checkpoints confondus. */
function existingRealShapes(home: string, away: string): Set<string> {
  const near = nearDates();
  const out = new Set<string>();
  for (const p of readInPlayProposals()) {
    if (p.real === false || p.legs.length !== 1 || !near.has(p.createdAt.slice(0, 10))) continue;
    if (sameTeams(p.legs[0], home, away)) out.add(legShapeKey(p.legs[0].market, p.legs[0].selection));
  }
  return out;
}

/** Libère la réservation d'un pari (claimPick) : un pari retiré peut être proposé de nouveau. */
async function releaseClaim(p: InPlayProposal): Promise<void> {
  await ensureClaimedLoaded();
  const key = p.legs.map((l) => `${normalizeTeamName(l.homeTeam)}|${normalizeTeamName(l.awayTeam)}|${l.selection}`).sort().join('+') + `|${p.kind}`;
  if (claimed?.delete(key)) AsyncStorage.setItem(CLAIMED_KEY, JSON.stringify(Object.fromEntries(claimed))).catch(() => {});
}

/**
 * Retire un pari réel des propositions (donc des statistiques) sur demande de l'utilisateur :
 * - 'ligne' : la ligne n'existe pas chez son bookmaker (bornes réellement proposées en option) ;
 * - 'marche' : marché non proposé sur ce match ;
 * - 'cote' : cote saisie sous le plancher (1,40) — le pari revient dès que l'estimation de l'app, ramenée à l'écart mesuré
 *   avec cette cote réelle, repasse au-dessus du plancher.
 * Les paris à plusieurs jambes ne sont pas retirés ici (aucun combiné réel sans recette validée).
 */
export async function withdrawProposal(
  p: InPlayProposal,
  reason: RemovalReason,
  opts: { odds?: number; estimated?: number; lineMin?: number | null; lineMax?: number | null } = {}
): Promise<boolean> {
  if (p.legs.length !== 1 || p.real === false) return false;
  const l = p.legs[0];
  const ratio = reason === 'cote' && opts.odds && opts.estimated && opts.estimated > 0 ? Math.max(0.5, Math.min(1, opts.odds / opts.estimated)) : undefined;
  await addRemoved({ home: l.homeTeam, away: l.awayTeam, market: l.market, selection: l.selection, reason, ratio, lineMin: opts.lineMin, lineMax: opts.lineMax });
  const all = readInPlayProposals();
  // Fichier illisible (lecture vide) : on ne réécrit jamais, sous peine d'effacer tout l'historique.
  if (all.length === 0) return false;
  writeInPlayProposals(all.filter((x) => x.id !== p.id));
  await releaseClaim(p);
  return true;
}

/** Doublons déjà enregistrés (paris réels non réglés des deux derniers jours) : le plus ancien reste, les autres sont retirés. */
export function pruneDuplicateRealProposals(): number {
  const all = readInPlayProposals();
  const near = nearDates();
  const seen = new Set<string>();
  const drop = new Set<string>();
  const candidates = all.filter((p) => p.real !== false && p.legs.length === 1 && near.has(p.createdAt.slice(0, 10))).sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  for (const p of candidates) {
    const key = proposalDuplicateKey(p);
    if (!key) continue;
    if (!seen.has(key)) {
      seen.add(key);
      continue;
    }
    // Jamais un pari déjà réglé ni un pari dont l'utilisateur a saisi la cote : seulement les doublons encore ouverts.
    if (!p.legs[0].settled && p.legs[0].bookOdds == null) drop.add(p.id);
  }
  if (drop.size > 0) writeInPlayProposals(all.filter((p) => !drop.has(p.id)));
  return drop.size;
}

/**
 * Clé de doublon d'un pari simple : match + marché + fenêtre + côté + checkpoint.
 * null pour un combiné (plusieurs matchs, jamais comparé ici).
 */
export function proposalDuplicateKey(p: InPlayProposal): string | null {
  if (p.legs.length !== 1) return null;
  const l = p.legs[0];
  const names = `${normalizeTeamName(l.homeTeam)}|${normalizeTeamName(l.awayTeam)}`;
  const shape = legShapeKey(l.market, l.selection);
  // Pari RÉEL : un seul par match, marché, fenêtre et côté, quel que soit le checkpoint (le même pari reproposé à la 60e après la
  // 20e comptait deux fois dans les statistiques). Fictif : un par checkpoint (la calibration apprend chaque moment).
  if (p.real !== false) return `r|${p.createdAt.slice(0, 10)}|${names}|${shape}`;
  const kind = p.kind === 'halftime' || (p.kind === 'minute60' && p.minute != null && p.minute < 55) ? 'ht' : p.kind;
  return `f|${names}|${shape}|${kind}`;
}

/**
 * Scan RÉEL rapide (5 grands championnats) : uniquement les matchs du
 * planning, aux checkpoints 20e et 60e. Léger (quelques matchs), il tourne
 * toutes les 2 minutes indépendamment du tour complet.
 */
/**
 * Scan des statistiques de CHAQUE match réel en cours (appelé chaque minute) auprès des 6 sources gratuites :
 * un relevé par match, gardé minute par minute (score, tirs, corners, cartons, fautes, possession, xG, rouges).
 * Il alimente aussi le momentum et les variables de situation, indépendamment des checkpoints 20e / 60e.
 */
const playersAt = new Map<string, number>();
function playersDue(mk: string): boolean {
  const last = playersAt.get(mk) ?? 0;
  if (Date.now() - last < 5 * 60_000) return false;
  playersAt.set(mk, Date.now());
  return true;
}

/**
 * Nom unique d'un match pour ses relevés : celui du planning du jour quand le match y est, quel que soit le nom donné par la
 * source du moment (API-Football, FotMob…). Sans ça, un même match était relevé sous deux noms et compté deux fois.
 */
export function canonicalMatchKey(f: Pick<LiveFixture, 'homeTeam' | 'awayTeam'>, planned: Array<{ homeTeam: string; awayTeam: string }>): string {
  const h = normalizeTeamName(f.homeTeam);
  const a = normalizeTeamName(f.awayTeam);
  const m = planned.find((p) => namesLikelyMatch(h, normalizeTeamName(p.homeTeam)) && namesLikelyMatch(a, normalizeTeamName(p.awayTeam)));
  return m ? `${m.homeTeam} - ${m.awayTeam}` : `${canonicalTeam(f.homeTeam)} - ${canonicalTeam(f.awayTeam)}`;
}

/** Dernière carte de chaleur jointe à un relevé, par match. */
const lastHeatAt = new Map<string, number>();

export async function runLiveStatsScan(liveFixtures: LiveFixture[]): Promise<number> {
  const live = liveFixtures.filter((f) => ['1H', 'HT', '2H'].includes(f.statusShort));
  const plan = await getDailyPlan().catch(() => null);
  const planned = (plan?.slots ?? []).flatMap((s) => s.matches as Array<{ homeTeam: string; awayTeam: string }>);
  let recorded = 0;
  await mapWithConcurrency(live, 4, async (f) => {
    const free = await fetchFreeLiveStats(f).catch(() => undefined);
    const a = free?.all;
    if (!a) return;
    const mk = canonicalMatchKey(f, planned);
    // Premier relevé du match : favori (cotes d'ouverture bet365) et buts attendus d'après la tendance des équipes.
    let ctx: { fav?: 'h' | 'a' | null; trendGoals?: number | null; refRatio?: number | null } | undefined;
    if (!hasLiveStats(mk)) {
      const open = await getOpeningProbabilities(f.homeTeam, f.awayTeam).catch(() => null);
      const trend = await getMatchTrend(f.homeTeam, f.awayTeam).catch(() => null);
      const lu = await getLineupCheck(f.homeTeam, f.awayTeam).catch(() => null);
      ctx = {
        fav: open ? (open.home > open.away + 0.1 ? 'h' : open.away > open.home + 0.1 ? 'a' : null) : null,
        trendGoals: trend?.goals ? Math.round((trend.goals.home + trend.goals.away) * 10) / 10 : null,
        keyAbsent: lu ? lu.home.absentKey.length + lu.away.absentKey.length : null,
        formationChanged: lu ? lu.home.formationChanged || lu.away.formationChanged : null,
        refRatio: (await refereeEffect(f.homeTeam, f.awayTeam).catch(() => null))?.ratio ?? null,
      } as any;
    }
    // Stats des joueurs (ESPN) : un relevé toutes les 5 minutes, le dernier gardé (compilé avec l'équipe en fin de match).
    if (playersDue(mk)) {
      const players = await hubPlayerShots(f.homeTeam, f.awayTeam, hubDateKey()).catch(() => null);
      if (players) await saveLivePlayers(mk, players).catch(() => {});
    }
    // Cartes de chaleur en direct (FotMob) : une toutes les 2 minutes par match, jointes au relevé.
    let heat: Awaited<ReturnType<typeof hubHeatmap>> = null;
    if (Date.now() - (lastHeatAt.get(mk) ?? 0) >= 120_000) {
      heat = await hubHeatmap(f.homeTeam, f.awayTeam, hubDateKey()).catch(() => null);
      if (heat) lastHeatAt.set(mk, Date.now());
    }
    const ok = await appendLiveStatsSample(mk, { ctx, ...buildLiveSample(f, a), ...(heat ? { heat } : {}) });
    if (ok) recorded++;
  });
  noteLiveStatsScan(live.length, '6 sources gratuites');
  // Fin de scan d'un match : analyse des relevés, leçons vers la boucle d'apprentissage et le fichier des équipes, relevés bruts compactés.
  await digestFinishedMatches(new Set(live.flatMap((f) => [canonicalMatchKey(f, planned), `${f.homeTeam} - ${f.awayTeam}`]))).catch(() => 0);
  return recorded;
}

export async function runRealInPlayTick(liveFixtures: LiveFixture[]): Promise<number> {
  void refreshPolymarket(); // lecture seule, sans attendre : le cache sert aux propositions de ce tour ou du suivant
  await ensureDeltaSamplesLoaded();
  await runLiveStatsScan(liveFixtures).catch(() => 0);
  await ensureRemovedLoaded();
  const existingReal = readInPlayProposals().filter((p) => p.real !== false);
  const alreadyProposed = new Set([
    ...existingReal.filter((p) => !p.strategy).flatMap((p) => p.legs.map((l) => `${l.fixtureId}-${p.kind}`)),
    ...strategyKeys(existingReal),
  ]);
  const fresh: InPlayProposal[] = [];
  const omnirouteConfig = await loadOmnirouteConfig();
  const plan = await getDailyPlan();
  // Compos officielles des matchs réels qui commencent dans les 20 prochaines minutes.
  if (plan) await runLineupChecks(plan.slots.flatMap((sl) => sl.matches as Array<{ homeTeam: string; awayTeam: string; kickoff_utc: string }>)).catch(() => 0);
  if (plan) {
    for (const slot of plan.slots) {
      const { matches: withOdds, skipped } = buildScheduledMatches([slot]);
      const slotMatches = [...withOdds, ...(await withFallbackExpectedGoals(skipped, omnirouteConfig))];
      await processRealSlot(slotMatches, liveFixtures, omnirouteConfig, alreadyProposed, fresh, null, null);

      // Stratégies "SI… ALORS" sur chaque match réel en cours, à toute minute.
      for (const scheduled of slotMatches) {
        const live = findLiveFixture(scheduled, liveFixtures);
        if (!live || !['1H', 'HT', '2H'].includes(live.statusShort)) continue;
        const free = await fetchFreeLiveStats(live).catch(() => undefined);
        const xg = correctedGoals({ home: scheduled.expectedHomeGoals, away: scheduled.expectedAwayGoals }, 'goals_ft');
        const odds = scheduled.odds?.home > 1 && scheduled.odds?.away > 1 ? { home: scheduled.odds.home, away: scheduled.odds.away } : null;
        const suspended = await suspendedRealSegments();
        for (const proposal of strategyProposals(live, matchRefOfScheduled(scheduled), free?.all, xg, odds, true, alreadyProposed)) {
          // Marchés suspendus au réel : les stratégies y passaient à côté du filtre (but avant la pause « oui » le 18/10).
          if (proposal.legs.some((l) => suspended.has(weakSegmentOf(l) ?? ''))) continue;
          if (!(await claimPick(proposal))) continue;
          if (appendInPlayProposals([proposal]).length === 0) continue;
          fresh.push(proposal);
          await notifyProposal(proposal);
        }
      }
    }
  }
  if (fresh.length > 0) appendInPlayProposals(fresh);
  return fresh.length;
}

export async function runInPlayComboTick(
  liveFixtures: LiveFixture[],
  fictionalLiveFixtures: LiveFixture[] = [],
  /** false au tour rapide (réel) : programme fictif relu tel quel (jamais reconstruit) et vérifications bornées à 75 s. */
  withFictionalProgram = true
): Promise<InPlayComboTickResult> {
  void refreshPolymarket();
  xgNewThisTick = 0;
  // Budget du scan fictif : au-delà, plus aucun nouveau match n'est lancé
  // (les autres passent au tour suivant) — le tour doit aller jusqu'au bilan.
  const fictionalDeadline = Date.now() + (withFictionalProgram ? 3 * 60_000 : 75_000);
  await ensureDeltaSamplesLoaded();
  const existing = readInPlayProposals();
  // Réel : une jambe proposée bloque TOUT le match pour ce checkpoint (peu
  // importe le marché). Fictif : chaque marché est une jambe indépendante
  // (voir plus bas), donc seul CE marché précis est bloqué pour ce match.
  const alreadyProposed = new Set([
    ...strategyKeys(existing),
    ...existing.flatMap((p) =>
      p.real === false
        ? p.legs.map((l) => `${l.fixtureId}-${p.kind}-${l.market}`)
        : p.legs.map((l) => `${l.fixtureId}-${p.kind}`)
    ),
  ]);
  const fresh: InPlayProposal[] = [];
  const omnirouteConfig = await loadOmnirouteConfig();

  // Confirmations Sportmonks/SofaScore (voir processRealSlot) : un seul
  // appel de chaque par tour, partagés entre tous les créneaux réels et
  // internationaux — null si indisponible (pas de clé pour Sportmonks,
  // appel en échec pour l'un ou l'autre — SofaScore n'a pas besoin de clé
  // mais bloque certaines requêtes selon le réseau), auquel cas ce créneau
  // retombe sur le comportement d'avant (tenter Omniroute à l'aveugle).
  const apiConfig = await getAPIConfig();
  // Usage DIRECT (pipeline réel), pas l'auto-apprentissage : compté sur le
  // compteur global (incrementRequestCount) sans passer par spendBudget, qui
  // réserverait 70% du quota à l'auto-learning et grèverait à tort la part
  // laissée à cet usage direct.
  let sportmonksError: string | undefined = apiConfig.sportmonks
    ? undefined
    : 'clé absente (Gestion des API)';
  const sportmonksInPlay = apiConfig.sportmonks
    ? await fetchSportmonksInPlayMatches(apiConfig.sportmonks)
        .then((matches) => { void incrementRequestCount('sportmonks'); return matches; })
        .catch((error: any) => { sportmonksError = error?.message || 'erreur inconnue'; return null; })
    : null;
  const sofaScoreInPlay = await fetchSofaScoreInPlayMatches().catch(() => null);

  // A) Paris RÉELS (5 grands championnats) : traités par runRealInPlayTick,
  // un scan rapide à part lancé toutes les 2 minutes et en tête de chaque
  // tour — le tour complet (500 matchs fictifs) est trop long pour tenir la
  // fenêtre de la 20e minute (15e-35e) d'un match réel.

  // A2) Compétitions internationales pendant la trêve (Ligue des Nations,
  // qualifications CAN) — même traitement que A) ci-dessus (notifié, combos
  // par créneau, toutes les ressources), puisque c'est tout ce qui se joue
  // quand les 5 grands championnats sont en pause. Actif UNIQUEMENT dans la
  // fenêtre du calendrier fourni (voir internationalBreakCalendar.ts) : en
  // dehors, `getTodaysInternationalBreakMatches` renvoie toujours un tableau
  // vide, donc ce bloc n'a aucun effet le reste de l'année.
  await announceInternationalBreakCalendarIfDue();
  const { matches: breakMatches, diagnostics: breakDiagBase } = await getTodaysInternationalBreakMatches(omnirouteConfig);
  let intlLiveFound = 0;
  let intlInCheckpointWindow = 0;
  if (breakMatches.length > 0) {
    const bySlot = new Map<string, ScheduledMatch[]>();
    for (const m of breakMatches) {
      const arr = bySlot.get(m.creneau_display) ?? [];
      arr.push(m);
      bySlot.set(m.creneau_display, arr);
    }
    for (const slotMatches of bySlot.values()) {
      const result = await processRealSlot(slotMatches, liveFixtures, omnirouteConfig, alreadyProposed, fresh, sportmonksInPlay, sofaScoreInPlay);
      intlLiveFound += result.liveFound;
      intlInCheckpointWindow += result.inCheckpointWindow;
    }
  }
  const intlBreak: InternationalBreakTickDiagnostics = {
    ...breakDiagBase,
    matchesLiveFound: intlLiveFound,
    matchesInCheckpointWindow: intlInCheckpointWindow,
  };

  // B0) Paris FICTIFS sur les matchs en direct du reste du monde, relevés par
  // les fournisseurs IA (modèles avec accès internet vérifié) — jamais par
  // API-Football, réservé aux 5 grands championnats (demande explicite).
  // Statut, minute et score viennent de ce relevé ; le bilan règle ces paris
  // par les mêmes fournisseurs.
  const liveFictionalCandidates: Array<{ live: LiveFixture; kind: 'minute20' | 'minute60' }> = [];
  for (const live of fictionalLiveFixtures) {
    const kind: 'minute20' | 'minute60' | null =
      live.statusShort === '1H' && live.minute >= LIVE_FICTIONAL_20_MIN && live.minute <= LIVE_FICTIONAL_20_MAX
        ? 'minute20'
        : live.statusShort === '2H' && live.minute >= LIVE_FICTIONAL_60_MIN && live.minute <= LIVE_FICTIONAL_60_MAX
          ? 'minute60'
          : null;
    if (!kind) continue;
    if (alreadyProposed.has(`${live.fixtureId}-${kind}`)) continue; // déjà un pari réel sur ce match
    if ([...alreadyProposed].some((key) => key.startsWith(`${live.fixtureId}-${kind}-`))) continue;
    liveFictionalCandidates.push({ live, kind });
  }

  await mapWithConcurrency(
    liveFictionalCandidates.slice(0, LIVE_FICTIONAL_MAX_PER_TICK),
    FICTIONAL_CHECK_CONCURRENCY,
    async ({ live, kind }) => {
      if (Date.now() > fictionalDeadline) return;
      try {
        const match: MatchRef = {
          homeTeam: live.homeTeam,
          awayTeam: live.awayTeam,
          league: live.league ?? 'Compétition inconnue',
          leagueId: '',
        };
        const estimatedXg = omnirouteConfig
          ? await cachedExpectedGoals(omnirouteConfig, match.homeTeam, match.awayTeam, match.league)
          : null;
        if (estimatedXg === undefined) return; // budget IA du tour épuisé : ce match passe au tour suivant
        const expectedGoals = estimatedXg ?? NEUTRAL_EXPECTED_GOALS;

        // Statistiques réelles du match (tirs cadrés, corners, cartons déjà
        // comptés) : SofaScore les publie, les jambes se projettent donc sur
        // ce qui s'est vraiment passé et non sur la seule moyenne d'un match.
        let currentStats: LiveMatchStats | undefined;
        let observedLive: ObservedLiveCounts | undefined;
        const free = await fetchFreeLiveStats(live);
        if (free) {
          // Mêmes stats qu'au réel (corners par équipe compris : sans eux, aucun pari « corners d'une équipe » au fictif).
          currentStats = free.stats;
          observedLive = free.observed;
        }
        fresh.push(...strategyProposals(live, match, free?.all, correctedGoals(expectedGoals, 'goals_ft'), null, false, alreadyProposed));

        // Écart projeté/réel sur les buts, mesuré même sans pari (deltaLearning.ts).
        if (live.statusShort === '1H') {
          const score = { home: live.homeGoals, away: live.awayGoals };
          const goalsNow = score.home + score.away;
          const fix1h = getDeltaCorrection('goals_1h');
          const est1h = estimateRemainingFirstHalfMarket({ preMatchExpectedGoals: correctedGoals(expectedGoals, 'goals_1h'), elapsedMinutes: live.minute, currentScore: score, currentStats });
          await recordShadowProjection(live, {
            unit: 'goals_1h', observed: goalsNow, factorUsed: fix1h.factor, features: free?.features ?? undefined,
            expected: goalsNow + est1h.secondHalfExpectedGoals.home + est1h.secondHalfExpectedGoals.away,
          });
          const fixFt = getDeltaCorrection('goals_ft');
          const estFt = estimateRemainingMatchMarket({ preMatchExpectedGoals: correctedGoals(expectedGoals, 'goals_ft'), elapsedMinutes: live.minute, currentScore: score, currentStats });
          await recordShadowProjection(live, {
            unit: 'goals_ft', observed: goalsNow, factorUsed: fixFt.factor, features: free?.features ?? undefined,
            expected: goalsNow + estFt.secondHalfExpectedGoals.home + estFt.secondHalfExpectedGoals.away,
          });
        }

        if (live.statusShort === '2H' && observedLive) {
          if (observedLive.corners != null) await recordShadowProjection(live, projectFullMatchCount('corners_ft', observedLive.corners, live.minute, free?.features));
          if (observedLive.cards != null) await recordShadowProjection(live, projectFullMatchCount('cards_ft', observedLive.cards, live.minute, free?.features));
          if (observedLive.fouls) await recordShadowProjection(live, projectFullMatchCount('fouls_ft', observedLive.fouls, live.minute, free?.features));
        }

        const fictionalSituation: Situation = { features: free?.features ?? null, real: false, referee: await refereeEffect(live.homeTeam, live.awayTeam) };
        const rawLegs = kind === 'minute20'
          ? await buildLegs20(match, live.fixtureId, live, expectedGoals, currentStats, observedLive, fictionalSituation)
          : buildLegs60(live, expectedGoals, currentStats, observedLive, await getMatchTrend(match.homeTeam, match.awayTeam), fictionalSituation);
        rawLegs.push(...(await playerShotCandidates(live)));
        await applyPatterns(rawLegs, live, observedLive, currentStats, false, free?.all, fictionalSituation.referee);
        const window = kind === 'minute20' ? '20e → pause + match complet' : '60e → fin de match';

        for (const leg of rawLegs.filter(worthProposing).filter((l) => fictionalSettleable(l, observedLive))) {
          const dedupKey = `${live.fixtureId}-${kind}-${legDedupSuffix(leg)}`;
          if (alreadyProposed.has(dedupKey)) continue;
          const proposal = buildProposalFromItems(kind, [{ leg, fixtureId: live.fixtureId, match, live }], window, false);
          if (proposal) {
            fresh.push(proposal);
            alreadyProposed.add(dedupKey);
          }
        }
      } catch (error: any) {
        console.warn(`[Scan en direct] Pari fictif sur ${live.homeTeam} vs ${live.awayTeam} échoué:`, error?.message);
      }
    }
  );
  await flushShadowProjections();

  // B1) Stratégies de mi-temps (règles tirées des données) sur les matchs
  // fictifs à la pause : apprentissage de leur taux de réussite réel.
  const atHalfTime = fictionalLiveFixtures
    .filter((l) => l.statusShort === 'HT' && !alreadyProposed.has(`${l.fixtureId}-minute60`))
    .slice(0, 40);
  await mapWithConcurrency(atHalfTime, FICTIONAL_CHECK_CONCURRENCY, async (live) => {
    if (Date.now() > fictionalDeadline) return;
    try {
      const free = await fetchFreeLiveStats(live);
      if (!free) return;
      const match: MatchRef = { homeTeam: live.homeTeam, awayTeam: live.awayTeam, league: live.league ?? 'Compétition inconnue', leagueId: '' };
      fresh.push(...strategyProposals(live, match, free.all, NEUTRAL_EXPECTED_GOALS, null, false, alreadyProposed));
    } catch {
      // match suivant
    }
  });

  // B) Paris FICTIFS (boucle d'auto-apprentissage) — 100 % Omniroute, aucune
  // API, aucune cote, aucune donnée payante. AUCUN combo : une batterie de
  // paris SIMPLES indépendants, un par marché qualifié, pour comparer
  // estimation vs réalité marché par marché et affûter le modèle utilisé
  // ensuite sur les vrais matchs. Jamais notifié, jamais affiché comme un
  // vrai pari.
  //
  // Piloté par le PROGRAMME DU JOUR (fictionalProgram.ts) : Omniroute balaie
  // une fois par jour le calendrier de 20 pays européens, toutes divisions et
  // catégories jeunes comprises, et en retient 500 matchs avec leur heure de
  // coup d'envoi. Connaître le coup d'envoi suffit à savoir QUAND regarder
  // chaque match — d'où l'absence totale de relevé "tous les matchs en direct"
  // ici : on ne consulte que les matchs dont l'heure dit qu'ils approchent
  // d'un checkpoint, un par un, ce qui est bien plus fiable qu'une liste
  // globale susceptible d'en oublier.
  //
  // Un seul appel Omniroute par match et par checkpoint ramène tout ce qui est
  // nécessaire (statut, minute, score, tirs cadrés, corners, cartons) ; la
  // mémoire des checkpoints déjà consommés évite de réinterroger le même
  // match à chaque tour tant qu'il reste dans sa fenêtre.
  if (omnirouteConfig) {
    // Les fenêtres de la 20e / 60e ne durent que ~20 min : le fictif est vérifié à CHAQUE tour (rapide compris, sinon
    // la moitié des matchs passaient entre deux tours lents — 19/10). Seul le tour lent reconstruit le programme.
    const program = withFictionalProgram
      ? await ensureFictionalDailyProgram(omnirouteConfig).catch(() => [] as FictionalMatch[])
      : (await readStoredFictionalProgram().catch(() => null)) ?? [];
    const checked = await readCheckedCheckpoints();
    const timelines = await readMatchTimelines();
    let timelinesTouched = false;

    // Phase 1 — sélection des candidats à interroger ce tour, SANS aucun
    // appel réseau : juste de la lecture d'état déjà en mémoire (checkpoints
    // consommés, fenêtre de surveillance, cadence des relevés). Sépare le tri
    // (rapide) de la vérification (lente) pour pouvoir paralléliser cette
    // dernière à l'étape suivante.
    //
    // Priorité aux matchs CONFIRMÉS en direct par le relevé live déjà
    // partagé (API-Football en priorité, repli Omniroute sinon — voir
    // fetchSharedLiveFixtures) : un candidat confirmé a de bien meilleures
    // chances de donner un relevé exploitable qu'un candidat simplement
    // "dans la fenêtre horaire" (coup d'envoi retardé, report, erreur de
    // planning) — les appels Omniroute/FreeLLMAPI du tour, en nombre
    // plafonné, vont donc d'abord aux candidats les plus sûrs. Jamais un
    // filtre bloquant : un candidat non confirmé garde sa place si le
    // plafond du tour n'est pas atteint (le relevé live mondial ne couvre
    // pas forcément les divisions obscures/jeunes que balaie le pipe fictif).
    const eligible: Array<{ scheduled: FictionalMatch; confirmedLive: boolean }> = [];
    for (const scheduled of program) {
      const kickoff = Date.parse(scheduled.kickoff_utc);
      if (!Number.isFinite(kickoff)) continue;
      const elapsedMinutes = (Date.now() - kickoff) / 60_000;

      const checkpoint20Done = checked.has(`${scheduled.fixtureId}-minute20`);
      const checkpoint60Done = checked.has(`${scheduled.fixtureId}-minute60`);
      const timeline = timelines[scheduled.fixtureId] ?? [];
      const hasFinishedSample = timeline.some((s) => FINISHED_STATUSES.has(s.statusShort));
      if (checkpoint20Done && checkpoint60Done && hasFinishedSample) continue; // plus rien à en tirer

      // Trois fenêtres de SURVEILLANCE, en temps réel (pas en minutes de
      // jeu) : du coup d'envoi jusqu'à la 20e minute, puis de la mi-temps
      // jusqu'à la 60e — à chaque fois, le pronostic n'est émis qu'au
      // checkpoint, à partir de l'ÉVOLUTION observée depuis le début, pas
      // d'une photo isolée. Bornes larges à dessein (coup d'envoi retardé,
      // arrêts de jeu) : la minute de jeu exacte est ensuite confirmée par le
      // relevé lui-même.
      //
      // Troisième fenêtre, après les deux checkpoints : uniquement pour
      // capter un relevé "terminé" (score final), sans lequel le bilan de
      // minuit n'a aucun moyen fiable de régler ce pari (fixtureId
      // synthétique, jamais connu d'API-Football). Bornée à
      // FINISH_WATCH_MAX_MINUTE pour ne pas interroger indéfiniment un match
      // dont le suivi aurait décroché (report, erreur de planning).
      const inFirstWatch = !checkpoint20Done && elapsedMinutes >= 0 && elapsedMinutes <= 35;
      const inSecondWatch = !checkpoint60Done && elapsedMinutes >= 50 && elapsedMinutes <= 92;
      const inFinishWatch =
        !hasFinishedSample && elapsedMinutes >= 75 && elapsedMinutes <= FINISH_WATCH_MAX_MINUTE;
      if (!inFirstWatch && !inSecondWatch && !inFinishWatch) continue;

      // Cadence de surveillance : la boucle de premier plan repasse toutes les
      // 3 minutes, inutile de réinterroger le même match aussi souvent.
      const lastSample = timeline[timeline.length - 1];
      const minutesSinceLastSample = lastSample
        ? (Date.now() - Date.parse(lastSample.ts)) / 60_000
        : Infinity;
      if (minutesSinceLastSample < MIN_MINUTES_BETWEEN_SAMPLES) continue;

      eligible.push({ scheduled, confirmedLive: matchConfirmedBy(liveFixtures, scheduled) });
    }

    // RATTRAPAGE (collecte du serveur PC) : un match passé par la 20e ou la 60e entre deux réveils du téléphone est
    // rejoué tel qu'il était À CE MOMENT-LÀ — chronologie coupée au relevé du checkpoint, rien de ce qui a suivi n'est
    // utilisé. Pipe fictif seulement (un pari réel se prend en direct). Sans ça, l'app fermée ratait la plupart des
    // checkpoints (980 paris fictifs en 24 h contre ~6 500 app ouverte).
    let replayed = 0;
    for (const scheduled of program) {
      if (replayed >= MAX_REPLAYS_PER_TICK || Date.now() > fictionalDeadline) break;
      const tl = timelines[scheduled.fixtureId] ?? [];
      if (tl.length < 2) continue;
      for (const kind of ['minute20', 'minute60'] as const) {
        if (checked.has(`${scheduled.fixtureId}-${kind}`)) continue;
        const inWindow = (x: MatchSample) =>
          kind === 'minute20'
            ? x.statusShort === '1H' && x.minute >= CHECKPOINT20_MIN_MINUTE && x.minute <= CHECKPOINT20_MAX_MINUTE
            : x.statusShort === '2H' && x.minute >= CHECKPOINT60_MIN_MINUTE && x.minute <= CHECKPOINT60_MAX_MINUTE;
        // Relevé le plus proche du checkpoint (20e / 60e) dans la fenêtre ; rejoué seulement une fois le match passé au-delà
        // (sinon le scan en direct ci-dessous le prend normalement).
        const target = kind === 'minute20' ? 20 : 60;
        const inWin = tl.filter(inWindow);
        if (!inWin.length) continue;
        const at = inWin.reduce((b, x) => (Math.abs(x.minute - target) < Math.abs(b.minute - target) ? x : b));
        const last = tl[tl.length - 1];
        const passed = last !== at && (!inWindow(last) || Date.now() - Date.parse(last.ts) > 10 * 60_000);
        if (!passed) continue;
        try {
          const upTo = tl.slice(0, tl.indexOf(at) + 1);
          const live: LiveFixtureDetail = {
            fixtureId: scheduled.fixtureId,
            homeTeam: scheduled.homeTeam,
            awayTeam: scheduled.awayTeam,
            league: scheduled.league,
            statusShort: at.statusShort,
            minute: at.minute,
            homeGoals: at.homeGoals,
            awayGoals: at.awayGoals,
            shotsOnTargetHome: at.shotsOnTargetHome,
            shotsOnTargetAway: at.shotsOnTargetAway,
            cornersTotal: at.cornersTotal,
            cardsTotal: at.cardsTotal,
            ...(at.adv ? { adv: at.adv } : {}),
          };
          const match: MatchRef = { homeTeam: scheduled.homeTeam, awayTeam: scheduled.awayTeam, league: scheduled.league, leagueId: '' };
          const xg = await cachedExpectedGoals(omnirouteConfig, match.homeTeam, match.awayTeam, match.league);
          if (xg === undefined) break; // budget IA du tour épuisé : la suite au prochain réveil
          const stats: LiveMatchStats | undefined =
            at.shotsOnTargetHome != null || at.shotsOnTargetAway != null ? { shotsOnTargetHome: at.shotsOnTargetHome, shotsOnTargetAway: at.shotsOnTargetAway } : undefined;
          const observed = observedFromTimeline(upTo);
          const rawLegs = kind === 'minute20'
            ? await buildLegs20(match, scheduled.fixtureId, live, xg, stats, observed)
            : buildLegs60(live, xg, stats, observed, await getMatchTrend(match.homeTeam, match.awayTeam));
          // Pas de tirs cadrés joueur ici : la feuille de match ESPN donnerait les chiffres d'APRÈS le checkpoint.
          await applyPatterns(rawLegs, live, observed, stats, false, null, null, at.adv);
          const window = kind === 'minute20' ? '20e → pause + match complet' : '60e → fin de match';
          for (const leg of rawLegs.filter(worthProposing).filter((l) => fictionalSettleable(l, observed))) {
            const dedupKey = `${scheduled.fixtureId}-${kind}-${legDedupSuffix(leg)}`;
            if (alreadyProposed.has(dedupKey)) continue;
            const proposal = buildProposalFromItems(kind, [{ leg, fixtureId: scheduled.fixtureId, match, live }], window, false);
            if (proposal) {
              fresh.push(proposal);
              alreadyProposed.add(dedupKey);
            }
          }
          checked.add(`${scheduled.fixtureId}-${kind}`);
          replayed++;
        } catch (error: any) {
          console.warn(`[Rattrapage] ${scheduled.homeTeam} vs ${scheduled.awayTeam} échoué:`, error?.message);
        }
      }
    }

    // Tri stable : confirmés d'abord, à l'intérieur de chaque groupe l'ordre
    // de découverte (déjà équitable entre pays, voir selectBalanced) est
    // conservé.
    eligible.sort((a, b) => Number(b.confirmedLive) - Number(a.confirmedLive));
    const candidates = eligible
      .filter((e) => !(checked.has(`${e.scheduled.fixtureId}-minute20`) && checked.has(`${e.scheduled.fixtureId}-minute60`)))
      .slice(0, MAX_FICTIONAL_CHECKS_PER_TICK)
      .map((e) => e.scheduled);

    // Phase 2 — les vérifications sont INDÉPENDANTES les unes des autres :
    // interrogées en parallèle (bornées à FICTIONAL_CHECK_CONCURRENCY à la
    // fois) plutôt qu'une par une comme avant, qui pouvait faire durer un
    // tour manuel plusieurs minutes pour un simple bouton play. Chaque
    // vérification touche ses propres clés (son propre fixtureId) dans
    // `checked`/`timelines`/`alreadyProposed` : aucune ne peut écraser le
    // résultat d'une autre, la parallélisation ne change donc rien au fond,
    // seulement au temps d'attente.
    await mapWithConcurrency(candidates, FICTIONAL_CHECK_CONCURRENCY, async (scheduled) => {
      if (Date.now() > fictionalDeadline) return;
      try {
        // SofaScore d'abord (statut, minute, score et statistiques publiés
        // directement) ; les fournisseurs IA seulement si ce match n'y est pas
        // connu ou si SofaScore ne répond pas.
        // Fournisseurs IA seulement pour un match qu'AUCUNE source de données
        // ne connaît : un match connu mais pas commencé n'a rien à demander.
        const fromData = await fetchSofaLiveDetail(scheduled);
        const live =
          fromData ??
          ((await hubKnowsMatch(scheduled.homeTeam, scheduled.awayTeam, hubDateKey()).catch(() => false))
            ? null
            : await fetchOmnirouteMatchStatus(
                omnirouteConfig, scheduled.homeTeam, scheduled.awayTeam, scheduled.league
              ).catch(() => null));
        if (!live) return; // pas encore commencé, introuvable : on retentera

        const timeline = timelines[scheduled.fixtureId] ?? [];
        timeline.push({
          ts: new Date().toISOString(),
          minute: live.minute,
          statusShort: live.statusShort,
          homeGoals: live.homeGoals,
          awayGoals: live.awayGoals,
          shotsOnTargetHome: live.shotsOnTargetHome,
          shotsOnTargetAway: live.shotsOnTargetAway,
          cornersTotal: live.cornersTotal,
          cardsTotal: live.cardsTotal,
          ...(live.adv ? { adv: live.adv } : {}),
        });
        timelines[scheduled.fixtureId] = timeline;
        timelinesTouched = true;

        const checkpoint20Done = checked.has(`${scheduled.fixtureId}-minute20`);
        const checkpoint60Done = checked.has(`${scheduled.fixtureId}-minute60`);

        const kind: 'minute20' | 'minute60' | null =
          !checkpoint20Done && live.statusShort === '1H' &&
          live.minute >= CHECKPOINT20_MIN_MINUTE && live.minute <= CHECKPOINT20_MAX_MINUTE
            ? 'minute20'
            : !checkpoint60Done && live.statusShort === '2H' &&
              live.minute >= CHECKPOINT60_MIN_MINUTE && live.minute <= CHECKPOINT60_MAX_MINUTE
              ? 'minute60'
              : null;

        if (!kind) {
          // Pas encore au checkpoint : on continue simplement à surveiller.
          // Fenêtre dépassée en revanche : elle est perdue, inutile d'y revenir.
          if (!checkpoint20Done && (live.statusShort === '2H' || live.minute > CHECKPOINT20_MAX_MINUTE)) {
            checked.add(`${scheduled.fixtureId}-minute20`);
          }
          if (!checkpoint60Done && live.statusShort === '2H' && live.minute > CHECKPOINT60_MAX_MINUTE) {
            checked.add(`${scheduled.fixtureId}-minute60`);
          }
          return;
        }

        const match: MatchRef = {
          homeTeam: scheduled.homeTeam,
          awayTeam: scheduled.awayTeam,
          league: scheduled.league,
          leagueId: '', // aucun identifiant de championnat : tout vient d'Omniroute
        };
        const cachedXg = await cachedExpectedGoals(omnirouteConfig, match.homeTeam, match.awayTeam, match.league);
        if (cachedXg === undefined) return; // budget IA du tour épuisé : retenté au tour suivant
        const preMatchExpectedGoals = cachedXg;

        const currentStats: LiveMatchStats | undefined =
          live.shotsOnTargetHome != null || live.shotsOnTargetAway != null
            ? { shotsOnTargetHome: live.shotsOnTargetHome, shotsOnTargetAway: live.shotsOnTargetAway }
            : undefined;
        const observedLive = observedFromTimeline(timeline);

        const rawLegs = kind === 'minute20'
          ? await buildLegs20(match, live.fixtureId, live, preMatchExpectedGoals, currentStats, observedLive)
          : buildLegs60(live, preMatchExpectedGoals, currentStats, observedLive, await getMatchTrend(match.homeTeam, match.awayTeam));
        rawLegs.push(...(await playerShotCandidates(live)));
        await applyPatterns(rawLegs, live, observedLive, currentStats, false);

        const window = kind === 'minute20' ? '20e → pause + match complet' : '60e → fin de match';
        for (const leg of rawLegs.filter(worthProposing).filter((l) => fictionalSettleable(l, observedLive))) {
          const dedupKey = `${live.fixtureId}-${kind}-${legDedupSuffix(leg)}`;
          if (alreadyProposed.has(dedupKey)) continue;
          const proposal = buildProposalFromItems(kind, [{ leg, fixtureId: live.fixtureId, match, live }], window, false);
          if (proposal) {
            fresh.push(proposal);
            alreadyProposed.add(dedupKey);
          }
        }

        checked.add(`${scheduled.fixtureId}-${kind}`);
      } catch (error: any) {
        console.warn(`[Scan en direct] Vérification fictive de ${scheduled.homeTeam} vs ${scheduled.awayTeam} échouée:`, error?.message);
      }
    });

    await writeCheckedCheckpoints(checked);
    if (timelinesTouched) await writeMatchTimelines(timelines);
  }

  if (fresh.length > 0) appendInPlayProposals(fresh);
  return {
    freshProposals: fresh.length,
    intlBreak,
    sportmonksConfirmedMatches: sportmonksInPlay?.length ?? null,
    sofaScoreConfirmedMatches: sofaScoreInPlay?.length ?? null,
    sportmonksError,
  };
}


/**
 * Situation d'un pari au moment où l'utilisateur saisit la cote de son bookmaker :
 * minute, score, compteur déjà joué et rythme attendu RECALCULÉ à cet instant. La
 * cote saisie à la 30e et celle de la 67e sont ainsi reliées à leur contexte
 * (oddsLearning.ts). Null si le match n'est pas suivi en direct.
 */
export async function liveLegContext(leg: InPlayProposalLeg): Promise<OddsContext | null> {
  try {
    const live = await hubLiveStatus(leg.homeTeam, leg.awayTeam);
    if (!live) return null;
    const minute = live.minute;
    const goalsNow = live.homeGoals + live.awayGoals;
    // Situation complète du match (sources gratuites) : sert à expliquer les variations de cote.
    const statsAll = (await hubStats(leg.homeTeam, leg.awayTeam, hubDateKey(), null, { needFirstHalf: false }).catch(() => null))?.all ?? null;
    const base: OddsContext = {
      minute,
      goalsNow,
      stats: {
        goalsHome: live.homeGoals,
        goalsAway: live.awayGoals,
        sot: (statsAll?.shotsOnTargetHome ?? 0) + (statsAll?.shotsOnTargetAway ?? 0),
        shots: (statsAll?.shotsTotalHome ?? 0) + (statsAll?.shotsTotalAway ?? 0),
        corners: statsAll?.corners,
        cards: statsAll?.cards,
        fouls: statsAll?.fouls || undefined,
        reds: statsAll?.redCards ?? 0,
      },
    };
    const parsed = parseLine(leg.selection);
    const unit = leg.projection?.unit;
    if (!parsed || !unit) return base;

    const window: '1h' | 'ft' = unit.endsWith('_1h') ? '1h' : 'ft';
    const end = window === '1h' ? 45 : 94;
    if (minute >= end) return base;
    const remaining = end - minute;

    let done: number | undefined;
    let typical: number;
    if (unit.startsWith('goals')) {
      done = goalsNow;
      typical = 2.6 / 94;
    } else {
      // 1ère mi-temps déjà terminée : le compteur de la période n'est plus lisible ici.
      if (window === '1h' && minute > 45) return base;
      if (!statsAll) return base;
      if (unit.startsWith('corners')) {
        done = statsAll.corners;
        typical = TYPICAL_CORNERS_PER_MINUTE;
      } else if (unit.startsWith('cards')) {
        done = statsAll.cards;
        typical = TYPICAL_CARDS_PER_MINUTE;
      } else {
        done = statsAll.fouls || undefined;
        typical = TYPICAL_FOULS_PER_MINUTE;
      }
    }
    if (done == null) return base;
    const fix = getDeltaCorrection(unit as DeltaUnit);
    const perMinute = blendPace(done / Math.max(1, minute), Math.max(1, minute), typical);
    const lambda = perMinute * remaining * factorForRemaining(fix, perMinute * remaining);
    const count: CountInfo = { unit, side: parsed.side, line: parsed.line, done, lambda, fano: fix.dispersion };
    return { ...base, count };
  } catch {
    return null;
  }
}
