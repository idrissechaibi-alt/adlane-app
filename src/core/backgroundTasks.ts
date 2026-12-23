// Tâche native planifiée (WorkManager côté Android) : continue de tourner
// quand l'app est fermée.
//
// ⚠️ Plancher système : Android n'autorise pas mieux que ~15 minutes pour une
// tâche périodique, et décide lui-même du moment exact selon la batterie et le
// réseau. Le pas de 3 minutes demandé n'est possible que pendant que l'app est
// ouverte (boucle de premier plan dans App.tsx, qui appelle le même tick).

import { pullServerLiveFeed } from './serverFeed';
import { phoneDisplayOnly, pullPcPicks } from './pcPicks';
import { syncFullBackupToGitHub } from './gitAutoSync';
import { trainCombos } from './comboTrainer';
import { reconcileShadowVerdicts } from './coaches/coachDesk';
import { runCoachReviews } from './coaches/coachReview';
import { runPreMatchOpinions } from './coaches/coachPreMatch';
import { pullKnowledgeFeed } from './coaches/knowledgeFeed';
import * as BackgroundTask from 'expo-background-task';
import * as TaskManager from 'expo-task-manager';
import AsyncStorage from './kvStore';
import { getAPIConfig } from '../api/multiAPIManager';
import { API_FOOTBALL_RESERVE, spendDirectBudget } from './requestBudget';
import { ensureDailyUniverse } from './matchUniverse';
import { ensureFictionalDailyProgram, getFictionalProgramStatus } from './fictionalProgram';
import { runLiveMarkerTick } from './liveMarkers';
import { flushPendingBets } from '../database/storage';
import { fetchLiveFixtures, fetchOmnirouteAllLiveFixtures, LiveFixture } from './halftimeMonitor';
import { consolidateLearning } from './autoLearn';
import { OmnirouteAttempt } from './omniroute';
import { enrichFocusMatches, loadOmnirouteConfig } from './focusEnrichment';
import { runInPlayComboTick, runRealInPlayTick, InternationalBreakTickDiagnostics } from './inPlayCombos';
import { runNightlyReviewIfDue, sendEveningDigestIfDue } from './dailyReview';
import { autoProbeWebCapability } from './llmRouter';
import { getRecentSearchSource, probeAnySearch } from './webSearch';
import { hubLiveEvents, hubLiveStatus } from '../api/footballDataAPIs/liveDataHub';
import { syntheticFixtureId } from './halftimeMonitor';
import { registerSofaEvents } from '../api/footballDataAPIs/sofaScore';
import { isDesktop } from './serverMode';
import { pullPcPlan, pullPcScouting } from './pcScouting';
import { getDailyPlan, refreshPlanOddsIfDue, runMorningScanIfDue } from './scheduler';
import { reconcileScoutingAnalyses } from './scoutingReview';
import { runWatchdog } from './watchdog';
import { learnAlias, loadLearnedAliases } from './teamAliasStore';
import { canonicalizeFixtures, loadTeamRegistry, registerTeams, saveTeamRegistry } from './teamRegistry';
import { getTeamIndexNames } from './teamStats';

/** Registre des équipes prêt : noms du planning et du fichier des équipes enregistrés EN PREMIER (ce sont les noms de référence). */
async function prepareTeamRegistry(): Promise<void> {
  await loadTeamRegistry();
  const plan = await getDailyPlan().catch(() => null);
  registerTeams((plan?.slots ?? []).flatMap((s) => (s.matches as Array<{ homeTeam: string; awayTeam: string }>).flatMap((m) => [m.homeTeam, m.awayTeam])));
  registerTeams(await getTeamIndexNames().catch(() => []));
}
import { refreshDueLineups } from './lineupRefresh';
import { readLearnedModel } from './learnStore';
import { namesLikelyMatch, normalizeTeamName } from './teamNameMatch';

interface SharedLiveFixturesResult {
  /** Matchs en direct des 5 grands championnats et coupes (API-Football) :
   * pipeline RÉEL uniquement. */
  fixtures: LiveFixture[];
  /** Matchs en direct du reste du monde, relevés par les fournisseurs IA
   * (modèles avec accès internet) : pipe FICTIF uniquement. */
  fictionalFixtures: LiveFixture[];
  /** D'où viennent (ou pourquoi pas) les fixtures — sert au diagnostic du
   * bouton "forcer le scan" (EvolutionScreen) : sans ça, un relevé vide est
   * indiscernable d'un vrai calme (aucun match en ce moment) ou d'Omniroute
   * non configuré. */
  source: 'api_football' | 'sources_live_gratuites' | 'omniroute' | 'aucune_omniroute_non_configure' | 'aucune_echec_omniroute';
  /** Raison précise d'un repli sur Omniroute côté API-Football (message
   * d'erreur exact de data.errors, ou HTTP xxx) — sans ça, "source: omniroute"
   * ne dit pas si la clé est en cause, le quota, ou (fréquent chez
   * API-Football) un endpoint restreint sur certains plans, comme
   * /fixtures?live=all qui peut être hors plan alors que /status répond très
   * bien. Absent quand source vaut 'api_football' (pas d'échec à expliquer). */
  apiFootballError?: string;
}

/**
 * Un seul relevé live par tour, partagé entre runLiveMarkerTick et
 * runInPlayComboTick (avant ce partage, chacun refaisait sa propre requête,
 * doublant la consommation du quota API-Football à chaque tour — de quoi
 * l'épuiser en cours d'après-midi et rater silencieusement les scans du
 * soir).
 *
 * Repli Omniroute FORCÉ : dès que la clé API-Football manque, que son quota
 * du jour est épuisé, ou que l'appel échoue, Omniroute (auto-hébergé,
 * scraping, sans quota) prend le relais et découvre LUI-MÊME tous les
 * matchs actuellement en cours (fetchOmnirouteAllLiveFixtures) — sans
 * dépendre du programme du jour construit par API-Football (matchUniverse) :
 * une première version de ce repli ne faisait que RE-VÉRIFIER des matchs
 * déjà connus de matchUniverse, et se retrouvait donc sans aucun candidat à
 * interroger (0 appel, pas un appel qui échoue) si matchUniverse n'avait
 * jamais pu se construire faute de budget — exactement le blocage que ce
 * repli est censé lever.
 */
const LIVE_FIXTURES_CACHE_KEY = '@shared_live_fixtures_cache';
/** Durée de réutilisation du relevé en direct API-Football. */
const LIVE_FIXTURES_CACHE_MS = 15 * 60_000;
/** Fenêtre (minutes depuis le coup d'envoi) pendant laquelle un match du planning réel peut être en direct. */
const REAL_MATCH_LIVE_WINDOW = { from: -5, to: 125 };
let liveFixturesCache: { at: number; fixtures: LiveFixture[] } | null = null;

async function readCachedLiveFixtures(): Promise<LiveFixture[] | null> {
  try {
    if (!liveFixturesCache) {
      const raw = await AsyncStorage.getItem(LIVE_FIXTURES_CACHE_KEY);
      liveFixturesCache = raw ? JSON.parse(raw) : null;
    }
  } catch {
    liveFixturesCache = null;
  }
  if (!liveFixturesCache) return null;
  const elapsedMinutes = Math.floor((Date.now() - liveFixturesCache.at) / 60_000);
  if (elapsedMinutes * 60_000 >= LIVE_FIXTURES_CACHE_MS) return null;

  // Minute avancée du temps écoulé ; un match qui aurait pu changer de
  // période entre-temps (fin de 1ère mi-temps, fin de match) est écarté
  // plutôt que présenté avec un statut périmé.
  return liveFixturesCache.fixtures
    .map((f) => ({ ...f, minute: f.minute + elapsedMinutes }))
    .filter((f) => (f.statusShort === '1H' ? f.minute <= 45 : f.statusShort === '2H' ? f.minute <= 90 : false));
}

async function writeCachedLiveFixtures(fixtures: LiveFixture[]): Promise<void> {
  liveFixturesCache = { at: Date.now(), fixtures };
  try {
    await AsyncStorage.setItem(LIVE_FIXTURES_CACHE_KEY, JSON.stringify(liveFixturesCache));
  } catch {
    // cache best-effort
  }
}

const FICTIONAL_LIVE_CACHE_KEY = '@fictional_live_fixtures_cache';
let fictionalLiveCache: { at: number; fixtures: LiveFixture[] } | null = null;

/**
 * Relevé en direct pour le pipe fictif, par les fournisseurs IA (jamais
 * API-Football, réservé aux paris réels). Réutilisé 15 min comme le relevé
 * réel : chaque relevé coûte des appels IA.
 */
async function fetchFictionalLiveFixtures(realLive: LiveFixture[]): Promise<LiveFixture[]> {
  try {
    if (!fictionalLiveCache) {
      const raw = await AsyncStorage.getItem(FICTIONAL_LIVE_CACHE_KEY);
      fictionalLiveCache = raw ? JSON.parse(raw) : null;
    }
  } catch {
    fictionalLiveCache = null;
  }

  let fixtures: LiveFixture[];
  let fromSofaScore = false;

  // Sources de données live gratuites réunies (LiveScore, FotMob, 365Scores,
  // ESPN, AllSportsApi, TheSportsDB — voir liveDataHub.ts) : score, minute,
  // période de tous les matchs en cours du monde, sans modèle ni recherche
  // web. Les fournisseurs IA ne servent plus qu'en repli si toutes échouent.
  try {
    const hubEvents = await hubLiveEvents();
    const liveScoreEvents = hubEvents.filter((e) => e.provider === 'LiveScore');
    const ids = await registerSofaEvents(liveScoreEvents);
    const dateKey = new Date().toISOString().slice(0, 10);
    fixtures = hubEvents.map((e) => ({
      statusShort: e.statusShort,
      homeTeam: e.homeTeam,
      awayTeam: e.awayTeam,
      homeGoals: e.homeGoals,
      awayGoals: e.awayGoals,
      fixtureId: ids.get(e.eventId) ?? syntheticFixtureId(e.homeTeam, e.awayTeam, dateKey),
      minute: e.minute,
      league: e.league,
      sofaEventId: e.provider === 'LiveScore' ? e.eventId : undefined,
    }));
    fromSofaScore = hubEvents.length > 0;
  } catch (error: any) {
    console.warn('[Tâche de fond] Sources live indisponibles, repli fournisseurs IA:', error?.message);
    fixtures = [];
  }

  const elapsedMinutes = fictionalLiveCache ? Math.floor((Date.now() - fictionalLiveCache.at) / 60_000) : Infinity;
  if (fromSofaScore) {
    // déjà relevé
  } else if (fictionalLiveCache && elapsedMinutes * 60_000 < LIVE_FIXTURES_CACHE_MS) {
    fixtures = fictionalLiveCache.fixtures
      .map((f) => ({ ...f, minute: f.minute + elapsedMinutes }))
      .filter((f) => (f.statusShort === '1H' ? f.minute <= 45 : f.statusShort === '2H' ? f.minute <= 90 : false));
  } else {
    const omnirouteConfig = await loadOmnirouteConfig();
    if (!omnirouteConfig) return [];
    fixtures = await fetchOmnirouteAllLiveFixtures(omnirouteConfig).catch(() => [] as LiveFixture[]);
    fictionalLiveCache = { at: Date.now(), fixtures };
    try {
      await AsyncStorage.setItem(FICTIONAL_LIVE_CACHE_KEY, JSON.stringify(fictionalLiveCache));
    } catch {
      // cache best-effort
    }
  }

  // Un match des 5 grands championnats déjà relevé par API-Football relève
  // du pipeline réel, pas du fictif.
  return fixtures.filter(
    (f) =>
      !realLive.some(
        (r) =>
          namesLikelyMatch(normalizeTeamName(r.homeTeam), normalizeTeamName(f.homeTeam)) &&
          namesLikelyMatch(normalizeTeamName(r.awayTeam), normalizeTeamName(f.awayTeam))
      )
  );
}

/** Matchs du planning réel en cours, relevés par les sources live gratuites. */
async function fetchRealLiveFromFreeSources(): Promise<LiveFixture[]> {
  const plan = await getDailyPlan();
  if (!plan) return [];
  const planned = plan.slots.flatMap((slot) => slot.matches as Array<{ homeTeam: string; awayTeam: string; leagueName?: string }>);
  await loadLearnedAliases();
  await prepareTeamRegistry();
  const live = await hubLiveEvents();
  const dateKey = new Date().toISOString().slice(0, 10);
  const out: LiveFixture[] = [];
  const unmatched: string[] = [];
  const same = (a: string, b: string) => namesLikelyMatch(normalizeTeamName(a), normalizeTeamName(b));
  for (const m of planned) {
    // Minute de jeu cohérente avec l'heure du coup d'envoi prévu : un match à la 60e alors que le coup d'envoi est dans 4 h
    // n'est PAS ce match (U19, féminines, autre compétition…).
    const sinceKickoff = (Date.now() - Date.parse((m as any).kickoff_utc)) / 60_000;
    const plausible = (e: { minute: number }) => sinceKickoff >= -5 && e.minute <= sinceKickoff + 8;
    let hit = live.find((e) => same(e.homeTeam, m.homeTeam) && same(e.awayTeam, m.awayTeam) && plausible(e));
    if (!hit) {
      // Repli par le CONTEXTE : une équipe reconnue + une minute de jeu cohérente avec l'heure du coup d'envoi. Le nom de
      // l'autre équipe est alors mémorisé (alias appris) : la prochaine fois, le nom suffit, pour toutes les sources.
      const elapsed = (Date.now() - Date.parse((m as any).kickoff_utc)) / 60_000;
      const candidates = live.filter(
        (e) => (same(e.homeTeam, m.homeTeam) !== same(e.awayTeam, m.awayTeam) || (same(e.homeTeam, m.homeTeam) && same(e.awayTeam, m.awayTeam))) &&
          e.minute >= Math.max(1, elapsed - 24) && e.minute <= elapsed + 3
      );
      const byHome = candidates.filter((e) => same(e.homeTeam, m.homeTeam) && !same(e.awayTeam, m.awayTeam));
      const byAway = candidates.filter((e) => same(e.awayTeam, m.awayTeam) && !same(e.homeTeam, m.homeTeam));
      const found = byHome.length === 1 ? byHome[0] : byAway.length === 1 ? byAway[0] : undefined;
      if (found) {
        hit = found;
        if (byHome.length === 1) await learnAlias(m.awayTeam, found.awayTeam);
        else await learnAlias(m.homeTeam, found.homeTeam);
      }
    }
    if (!hit) {
      // Match du planning censé être en cours (coup d'envoi il y a 5 à 110 min) mais introuvable chez les sources : à signaler.
      const minutes = (Date.now() - Date.parse((m as any).kickoff_utc)) / 60_000;
      if (minutes >= 5 && minutes <= 110) unmatched.push(`${m.homeTeam} - ${m.awayTeam}`);
      continue;
    }
    out.push({
      statusShort: hit.statusShort,
      homeTeam: m.homeTeam,
      awayTeam: m.awayTeam,
      homeGoals: hit.homeGoals,
      awayGoals: hit.awayGoals,
      fixtureId: syntheticFixtureId(m.homeTeam, m.awayTeam, dateKey),
      minute: hit.minute,
      league: m.leagueName ?? hit.league,
      sofaEventId: hit.provider === 'LiveScore' ? hit.eventId : undefined,
    });
  }
  AsyncStorage.setItem('@unmatched_planned_live', JSON.stringify({ at: new Date().toISOString(), unmatched, sourceNames: live.slice(0, 80).map((e) => `${e.homeTeam} - ${e.awayTeam}`) })).catch(() => {});
  // Un seul nom par équipe pour toute la suite (relevés, paris, résumés, dossiers d'équipe).
  canonicalizeFixtures(out);
  await saveTeamRegistry();
  return out;
}

export async function readUnmatchedPlannedLive(): Promise<unknown> {
  try {
    return JSON.parse((await AsyncStorage.getItem('@unmatched_planned_live')) ?? 'null');
  } catch {
    return null;
  }
}

async function hasRealMatchInLiveWindow(): Promise<boolean> {
  try {
    const plan = await getDailyPlan();
    if (!plan) return false;
    const now = Date.now();
    return plan.slots.some((slot) =>
      (slot.matches as Array<{ kickoff_utc: string }>).some((m) => {
        const minutes = (now - Date.parse(m.kickoff_utc)) / 60_000;
        return minutes >= REAL_MATCH_LIVE_WINDOW.from && minutes <= REAL_MATCH_LIVE_WINDOW.to;
      })
    );
  } catch {
    return true; // planning illisible : on préfère relever que rater un pari réel
  }
}

/** Relevé live du pipe RÉEL, partagé quelques dizaines de secondes entre le
 * scan rapide et le tour complet. */
let realLiveMemo: { at: number; value: Omit<SharedLiveFixturesResult, 'fictionalFixtures'> } | null = null;
const REAL_LIVE_MEMO_MS = 45_000;

/**
 * Recoupe chaque match avec les sources live gratuites : score = le plus avancé (un score ne redescend jamais),
 * minute = celle de la source. Un match que les sources ne donnent pas en cours est écarté quand le relevé vient du
 * cache (périmé possible) ; un relevé API-Football tout frais est gardé tel quel.
 */
async function reconcileWithLiveSources(fixtures: LiveFixture[], fromCache: boolean): Promise<LiveFixture[]> {
  const out: LiveFixture[] = [];
  for (const f of fixtures) {
    const hub = await hubLiveStatus(f.homeTeam, f.awayTeam).catch(() => null);
    if (hub && ['1H', 'HT', '2H'].includes(hub.statusShort)) {
      out.push({
        ...f,
        homeGoals: Math.max(f.homeGoals, hub.homeGoals),
        awayGoals: Math.max(f.awayGoals, hub.awayGoals),
        minute: hub.minute > 0 ? hub.minute : f.minute,
        statusShort: hub.statusShort,
      });
    } else if (!fromCache) {
      out.push(f);
    }
  }
  return out;
}

async function fetchRealLiveFixturesShared(): Promise<Omit<SharedLiveFixturesResult, 'fictionalFixtures'>> {
  if (realLiveMemo && Date.now() - realLiveMemo.at < REAL_LIVE_MEMO_MS) return realLiveMemo.value;
  const apiConfig = await getAPIConfig();
  let apiFootballError: string | undefined;
  let fixtures: LiveFixture[] = [];
  let source: SharedLiveFixturesResult['source'] = 'api_football';

  // Relevé récent réutilisé (minutes avancées du temps écoulé) : la boucle de
  // premier plan repasse toutes les 3 min, et une requête par passage
  // épuisait le quota du jour en une vingtaine de minutes d'app ouverte.
  const cached = await readCachedLiveFixtures();
  let fromCache = false;
  if (cached) {
    fixtures = cached;
    fromCache = true;
  } else if (!(await hasRealMatchInLiveWindow())) {
    // Aucun match du planning réel (5 grands championnats) ne peut être en
    // cours : pas de requête API-Football (quota gardé pour les heures de match).
    fixtures = [];
  } else if (apiConfig.apiFootball && (await spendDirectBudget('apiFootball', API_FOOTBALL_RESERVE.settlement))) {
    try {
      fixtures = await fetchLiveFixtures(apiConfig.apiFootball);
      await writeCachedLiveFixtures(fixtures);
    } catch (error: any) {
      apiFootballError = error?.message || 'erreur inconnue';
      source = 'aucune_echec_omniroute';
      console.warn('[Tâche de fond] Relevé live API-Football échoué:', error.message);
    }
  } else {
    apiFootballError = apiConfig.apiFootball ? 'quota du jour atteint (réserve gardée pour le règlement)' : 'clé absente (Gestion des API)';
    source = 'aucune_echec_omniroute';
  }

  // Les sources live gratuites complètent TOUJOURS les matchs du planning réel
  // absents de la réponse d'API-Football : panne, quota épuisé, mais aussi
  // réponse vide sans erreur (Arsenal-Leeds le 10/10 : 0 match en direct
  // renvoyé à la 21e minute) ou relevé mis en cache juste avant le coup d'envoi.
  const backup = await fetchRealLiveFromFreeSources().catch(() => [] as LiveFixture[]);
  const missing = backup.filter(
    (b) =>
      !fixtures.some(
        (f) =>
          namesLikelyMatch(normalizeTeamName(f.homeTeam), normalizeTeamName(b.homeTeam)) &&
          namesLikelyMatch(normalizeTeamName(f.awayTeam), normalizeTeamName(b.awayTeam))
      )
  );
  if (missing.length > 0) {
    fixtures = [...fixtures, ...missing];
    if (missing.length === fixtures.length) source = 'sources_live_gratuites';
  }

  // Contrôle de cohérence AVANT tout pari : le score et la minute viennent des sources live gratuites (6 sources croisées).
  // Un relevé en cache dont la minute avance à l'horloge mais dont le score est resté celui du début (0-0 à la 15e
  // alors que c'était 2-0 depuis la 8e) ne doit jamais produire un pick.
  fixtures = await reconcileWithLiveSources(fixtures, fromCache);

  const value = { fixtures, source, apiFootballError };
  realLiveMemo = { at: Date.now(), value };
  return value;
}

async function fetchSharedLiveFixtures(): Promise<SharedLiveFixturesResult> {
  const real = await fetchRealLiveFixturesShared();
  const fictionalFixtures = await fetchFictionalLiveFixtures(real.fixtures).catch(() => [] as LiveFixture[]);
  canonicalizeFixtures(real.fixtures);
  canonicalizeFixtures(fictionalFixtures);
  await saveTeamRegistry();
  return { ...real, fictionalFixtures };
}

const REAL_FAST_TICK_KEY = '@last_real_fast_tick';
let realFastInFlight: Promise<void> | null = null;
let lastPreMatchPassAt = 0;

/** Avis d'avant-match des entraîneurs : tous les 3 minutes au plus, pour les matchs du plan dont la composition officielle vient de tomber. */
async function passPreMatchOpinions(): Promise<void> {
  if (Date.now() - lastPreMatchPassAt < 3 * 60_000) return;
  lastPreMatchPassAt = Date.now();
  const plan = await getDailyPlan().catch(() => null);
  const matches = (plan?.slots ?? []).flatMap((slot) => slot.matches as Array<{ homeTeam: string; awayTeam: string; leagueName: string; kickoff_utc: string; odds?: any; context?: string }>);
  await runPreMatchOpinions(
    matches.map((m) => ({ homeTeam: m.homeTeam, awayTeam: m.awayTeam, league: m.leagueName, kickoff: m.kickoff_utc, odds: m.odds, context: m.context }))
  );
}

/** Scan réel rapide (voir runRealInPlayTick) : jamais deux en même temps. */
export function runRealFastTick(): Promise<void> {
  if (realFastInFlight) return realFastInFlight;
  realFastInFlight = (async () => {
    try {
      if (phoneDisplayOnly()) {
        await pullPcPicks();
        return;
      }
      await pullServerLiveFeed().catch(() => 0);
      void passPreMatchOpinions().catch((error: any) => console.warn('[Entraîneurs] Avis d\'avant-match échoués:', error?.message));
      const real = await fetchRealLiveFixturesShared();
      const fresh = await runRealInPlayTick(real.fixtures);
      await AsyncStorage.setItem(
        REAL_FAST_TICK_KEY,
        JSON.stringify({ at: new Date().toISOString(), liveFound: real.fixtures.length, fresh, source: real.source, apiFootballError: real.apiFootballError })
      );
    } catch (error: any) {
      console.warn('[Scan réel rapide] échoué:', error?.message);
    }
  })().finally(() => {
    realFastInFlight = null;
  });
  return realFastInFlight;
}

export async function readLastRealFastTick(): Promise<unknown> {
  try {
    const raw = await AsyncStorage.getItem(REAL_FAST_TICK_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

export const AUTOLEARN_TASK_NAME = 'adlane-autolearn-tick';
/** Seconde tâche native : fictif et apprentissage (lent), pour que le réel ne soit jamais retardé. */
export const AUTOLEARN_SLOW_TASK_NAME = 'adlane-autolearn-slow-tick';
const MINIMUM_INTERVAL_MINUTES = 15; // plancher Android, inutile de descendre

const NATIVE_BG_TICK_LOG_KEY = '@native_bg_tick_log';
const MAX_LOGGED_TICKS = 200;

/** Horodatage à chaque réveil de la VRAIE tâche native (voir
 * TaskManager.defineTask plus bas) — jamais depuis la boucle de premier plan
 * (3 min, seulement app ouverte) ni le bouton "Forcer le scan", qui ne
 * disent rien de la fréquence réelle décidée par Android en arrière-plan.
 * Best-effort : un échec ici ne doit jamais faire échouer le tour lui-même. */
async function recordNativeBackgroundTick(): Promise<void> {
  try {
    const raw = await AsyncStorage.getItem(NATIVE_BG_TICK_LOG_KEY);
    const log: string[] = raw ? JSON.parse(raw) : [];
    log.push(new Date().toISOString());
    await AsyncStorage.setItem(NATIVE_BG_TICK_LOG_KEY, JSON.stringify(log.slice(-MAX_LOGGED_TICKS)));
  } catch (error: any) {
    console.warn('[Tâche de fond] Enregistrement du réveil natif échoué:', error?.message);
  }
}

export interface NativeBackgroundTickStats {
  /** null si la tâche native ne s'est jamais réveillée depuis l'installation
   * (ou depuis la dernière purge du stockage) — à distinguer d'un simple
   * délai : voir ticksLast24h pour la fréquence réelle récente. */
  lastTickAt: string | null;
  ticksLast24h: number;
}

/**
 * Fréquence RÉELLE des réveils de la tâche native en arrière-plan — sert à
 * distinguer "le pipeline ne détecte rien" de "Android ne réveille quasiment
 * jamais la tâche" (optimisation de batterie, Doze). Le plancher Android
 * annoncé (~15 min) n'est qu'un minimum demandé, jamais une garantie : sans
 * ce chiffre, un manque de propositions est indiscernable de l'intérieur de
 * l'app entre ces deux causes très différentes (l'une se corrige dans les
 * réglages Android, l'autre nulle part dans ce code).
 */
export async function getNativeBackgroundTickStats(): Promise<NativeBackgroundTickStats> {
  try {
    const raw = await AsyncStorage.getItem(NATIVE_BG_TICK_LOG_KEY);
    const log: string[] = raw ? JSON.parse(raw) : [];
    const cutoff = Date.now() - 24 * 3_600_000;
    const ticksLast24h = log.filter((ts) => Date.parse(ts) >= cutoff).length;
    return { lastTickAt: log.length > 0 ? log[log.length - 1] : null, ticksLast24h };
  } catch {
    return { lastTickAt: null, ticksLast24h: 0 };
  }
}

export interface AutoLearnTickDiagnostics {
  universeSize: number;
  /** Omniroute utilisable (endpoint + au moins un agent) : sans ça, TOUTE la
   * boucle de fond est muette, et chaque compteur reste à 0 sans erreur. */
  omnirouteConfigured: boolean;
  /** Matchs du planning du jour, et provenance (liste transmise ou balayage). */
  fictionalProgramSize: number;
  fictionalProgramFromFeed: boolean;
  /** Matchs du programme encore à venir, et heure du prochain coup d'envoi. */
  fictionalMatchesAhead: number;
  fictionalNextKickoffUtc?: string;
  /** Avancement du balayage pays par pays (il s'étale sur plusieurs tours). */
  fictionalCountriesTried: number;
  fictionalCountriesTotal: number;
  /** Ce que les agents ont répondu au dernier pays interrogé. */
  fictionalLastTrace?: { country: string; attempts: OmnirouteAttempt[] };
  /** Répartition par provenance (hors planning transmis) — pour vérifier que
   * Sportmonks alimente bien le programme plutôt qu'Omniroute en dernier
   * recours (demande explicite : démotion d'Omniroute). */
  fictionalSportmonksMatches: number;
  fictionalSofascoreMatches: number;
  fictionalOmnirouteMatches: number;
  /** Raison précise d'un "0 via Sportmonks" (clé absente, quota épuisé, ou
   * message d'erreur exact) — remplace un "injoignable" générique impossible
   * à agir dessus. */
  fictionalSportmonksError?: string;
  liveFixturesFound: number;
  /** Matchs en direct relevés par les fournisseurs IA pour le pipe fictif. */
  fictionalLiveFixturesFound: number;
  liveFixturesSource: SharedLiveFixturesResult['source'];
  /** Raison précise d'un repli sur Omniroute (clé absente, ou message
   * d'erreur exact d'API-Football) — absent quand liveFixturesSource vaut
   * 'api_football' (pas d'échec à expliquer). */
  apiFootballError?: string;
  liveMarkerObserved: number;
  liveMarkerClosed: number;
  freshInPlayProposals: number;
  /** Compétitions internationales pendant la trêve (Ligue des Nations, CAN) :
   * absent uniquement si runInPlayComboTick a échoué avant même de calculer
   * ce diagnostic (voir le try/catch autour de son appel plus bas). */
  intlBreak?: InternationalBreakTickDiagnostics;
  /** null = Sportmonks non configuré/en échec ce tour ; undefined seulement
   * si runInPlayComboTick a échoué avant de le calculer. */
  sportmonksConfirmedMatches?: number | null;
  /** Même principe, côté SofaScore. */
  sofaScoreConfirmedMatches?: number | null;
  /** Raison précise d'un sportmonksConfirmedMatches null (clé absente, ou
   * message d'erreur exact) — remplace un "injoignable" générique. */
  sportmonksError?: string;
  /** Points de courbe créés/mis à jour par le bilan de minuit ce tour (0 si
   * ce n'était pas encore l'heure, undefined si le bilan a échoué). */
  nightlyReviewPointsCreated?: number;
  /** Message d'erreur exact si le bilan de minuit a échoué — sans ça,
   * "Aucun bilan encore effectué" dans les courbes ne permettait pas de
   * savoir si c'était juste pas encore l'heure, ou un échec systématique. */
  nightlyReviewError?: string;
}

/**
 * Un tour complet : univers du jour, relevé live + étiquetage, consolidation
 * du modèle, puis scan en direct 20e/60e minute. Chaque étape est isolée :
 * si l'une échoue (réseau coupé, quota atteint), les autres continuent.
 * Renvoie un résumé chiffré de ce qui s'est vraiment passé (voir
 * AutoLearnTickDiagnostics) — utilisé par le bouton "forcer le scan"
 * (EvolutionScreen) pour distinguer "aucun match en direct en ce moment" de
 * "quelque chose bloque en amont", plutôt que de laisser deviner face à un
 * compteur qui reste silencieusement à 0.
 */
export async function runAutoLearnTick(mode: TickMode = 'all'): Promise<AutoLearnTickDiagnostics> {
  // Trois déclencheurs indépendants appellent cette fonction (tâche native
  // en arrière-plan, boucle de premier plan toutes les 3 min, bouton
  // "Forcer le scan") : sans ce verrou, deux tours pouvaient tourner en
  // CONCURRENCE (ex. le tour automatique se déclenche pendant qu'un tour
  // manuel est en cours) — chacun lisait les propositions déjà connues
  // AVANT que l'autre n'ait écrit la sienne, et proposait donc deux fois le
  // même match/checkpoint (constaté : 3 notifications Telegram quasi
  // identiques pour le même match en moins d'une minute). Un tour déjà en
  // vol est simplement réutilisé — jamais de double exécution simultanée.
  // Un tour resté accroché (requête qui ne rend jamais la main) ne doit pas
  // bloquer tous les suivants : au-delà de STALE_TICK_MS, on en relance un.
  const existing = inFlightTicks[mode];
  if (existing && Date.now() - inFlightStartedAt[mode] < STALE_TICK_MS) return existing;

  // Les deux tâches (rapide / lente) partagent l'état du diagnostic : jamais deux tours en même temps, l'un attend l'autre.
  // Attente du tour précédent BORNÉE : un tour accroché (18/10, 23h13 → 10h29 le lendemain) bloquait toute la chaîne —
  // plus de scan, de bilan de minuit ni de rapport du soir. Au-delà de STALE_TICK_MS, le suivant part quand même.
  const previous = tickChain.catch(() => {});
  const waitLimit = new Promise<void>((resolve) => setTimeout(resolve, STALE_TICK_MS));
  const tick = Promise.race([previous, waitLimit]).then(() => runAutoLearnTickLocked(mode));
  inFlightTicks[mode] = tick;
  inFlightStartedAt[mode] = Date.now();
  tickChain = tick;
  tick.finally(() => {
    if (inFlightTicks[mode] === tick) inFlightTicks[mode] = undefined;
  }).catch(() => {});
  return tick;
}

/**
 * 'fast' : paris RÉELS d'abord (scan réel, bilan, bilan du soir) — court, jamais retardé par le fictif.
 * 'slow' : fictif, marqueurs, programme, apprentissage, enrichissement.
 * 'all'  : tout, comme avant (app ouverte, bouton « Forcer le scan »).
 */
export type TickMode = 'all' | 'fast' | 'slow';

const inFlightTicks: Partial<Record<TickMode, Promise<AutoLearnTickDiagnostics>>> = {};
const inFlightStartedAt: Record<TickMode, number> = { all: 0, fast: 0, slow: 0 };
let tickChain: Promise<unknown> = Promise.resolve();
const STALE_TICK_MS = 25 * 60_000;

const TICK_PROGRESS_KEY = '@autolearn_tick_progress';
let currentTickStartedAt = '';

/** Étape en cours du tour, persistée : si Android coupe le tour, le rapport
 * d'état (appHealth.ts) montre exactement où il s'est arrêté. */
/** Durée (s) de chaque étape du tour en cours : montre où passe le temps. */
let tickStepDurations: Record<string, number> = {};
let currentStep: { name: string; at: number } | null = null;

async function markTickStep(step: string): Promise<void> {
  const now = Date.now();
  if (step === 'scan matinal') tickStepDurations = {};
  if (currentStep) tickStepDurations[currentStep.name] = Math.round((now - currentStep.at) / 1000);
  currentStep = { name: step, at: now };
  try {
    await AsyncStorage.setItem(
      TICK_PROGRESS_KEY,
      JSON.stringify({ startedAt: currentTickStartedAt, step, at: new Date().toISOString(), stepDurationsSec: tickStepDurations })
    );
  } catch {
    // diagnostic best-effort
  }
}

export async function readTickProgress(): Promise<{ startedAt: string; step: string; at: string } | null> {
  const raw = await AsyncStorage.getItem(TICK_PROGRESS_KEY);
  return raw ? JSON.parse(raw) : null;
}

const ABORTED_TICKS_KEY = '@aborted_ticks';

/** Tour précédent coupé avant la fin (Android, fermeture de l'app) : l'étape
 * atteinte est journalisée pour savoir où le temps manque. */
async function recordAbortedPreviousTick(): Promise<void> {
  try {
    const progress = await readTickProgress();
    if (!progress?.startedAt || progress.step === 'terminé') return;
    const last = (await readLastTickDiagnostics()) as { startedAt?: string } | null;
    if (last?.startedAt === progress.startedAt) return;
    const raw = await AsyncStorage.getItem(ABORTED_TICKS_KEY);
    const log: unknown[] = raw ? JSON.parse(raw) : [];
    log.push(progress);
    await AsyncStorage.setItem(ABORTED_TICKS_KEY, JSON.stringify(log.slice(-15)));
  } catch {
    // diagnostic best-effort
  }
}

export async function readAbortedTicks(): Promise<unknown[]> {
  try {
    const raw = await AsyncStorage.getItem(ABORTED_TICKS_KEY);
    return raw ? JSON.parse(raw) : [];
  } catch {
    return [];
  }
}

/**
 * Un passage de plus de 8 min risque d'être coupé (Android limite le travail en arrière-plan, l'app peut être fermée) :
 * au-delà, les étapes de préparation (programme fictif, univers, compositions, bilan Scouting) sont reportées au passage
 * suivant, qui reprend sur ce qui est déjà enregistré. Les paris et les règlements passent toujours en premier.
 */
const TICK_SOFT_LIMIT_MS = 8 * 60_000;
function tickTooLong(): boolean {
  return !!currentTickStartedAt && Date.now() - Date.parse(currentTickStartedAt) > TICK_SOFT_LIMIT_MS;
}

/**
 * Téléphone en affichage seul : paris, règlement, alertes, apprentissage et bilan du soir sont faits par le PC. Il reste ici
 * ce qui remplit les écrans (paris du PC, relevés, planning, courbes) et la sauvegarde des données du téléphone.
 */
async function runDisplayTick(mode: TickMode): Promise<AutoLearnTickDiagnostics> {
  currentTickStartedAt = new Date().toISOString();
  const step = async (name: string, fn: () => Promise<unknown>) => {
    await markTickStep(name);
    return fn().catch((error: any) => console.warn(`[Affichage] ${name} :`, error?.message ?? error));
  };
  const diagnostics: AutoLearnTickDiagnostics = {
    universeSize: 0, omnirouteConfigured: false, fictionalProgramSize: 0, fictionalProgramFromFeed: false, fictionalMatchesAhead: 0, fictionalCountriesTried: 0, fictionalCountriesTotal: 0,
    fictionalSportmonksMatches: 0, fictionalSofascoreMatches: 0, fictionalOmnirouteMatches: 0, liveFixturesFound: 0, fictionalLiveFixturesFound: 0, liveFixturesSource: 'sources_live_gratuites',
    liveMarkerObserved: 0, liveMarkerClosed: 0, freshInPlayProposals: 0,
  };
  await step('pronos du PC', async () => (diagnostics.freshInPlayProposals = await pullPcPicks()));
  if (mode !== 'slow') {
    await step('relevés du PC', pullServerLiveFeed);
    await step('paris en attente', flushPendingBets);
    await step('planning du PC', pullPcPlan);
    await step('scouting du PC', pullPcScouting);
    // Fenêtre du PC : règlement et courbes viennent du téléphone, jamais refaits ici (les deux écrans divergeraient).
    if (!isDesktop()) await step('courbes', async () => {
      try {
        diagnostics.nightlyReviewPointsCreated = await runNightlyReviewIfDue();
      } catch (error: any) {
        diagnostics.nightlyReviewError = error?.message || 'erreur inconnue';
      }
    });
    await step('sauvegarde', () => syncFullBackupToGitHub());
  }
  await markTickStep('terminé');
  await saveLastTickDiagnostics(diagnostics, mode);
  return diagnostics;
}

async function runAutoLearnTickLocked(mode: TickMode): Promise<AutoLearnTickDiagnostics> {
  if (phoneDisplayOnly()) return runDisplayTick(mode);
  // Relevés minute par minute et résultats finaux collectés par le serveur PC : versés avant toute analyse.
  await pullServerLiveFeed().catch(() => 0);
  const doFast = mode !== 'slow';
  const doSlow = mode !== 'fast';
  await recordAbortedPreviousTick();
  await loadLearnedAliases();
  await prepareTeamRegistry().catch(() => {});
  // Scan matinal automatique (7h locales) : voir runMorningScanIfDue pour le
  // principe de déclenchement (premier tour après l'heure cible, idempotent).
  currentTickStartedAt = new Date().toISOString();
  // Paris réels d'abord : quelques matchs, à ne jamais faire attendre derrière
  // les 500 matchs fictifs.
  // Paris mis en attente quand la base était verrouillée : écrits dès qu'elle se libère.
  await markTickStep('scan matinal');
  if (doFast) {
    await flushPendingBets().catch(() => {});
    await runRealFastTick();
    try {
      await runMorningScanIfDue();
    } catch (error: any) {
      console.warn('[Tâche de fond] Scan matinal automatique échoué:', error.message);
    }
    await refreshPlanOddsIfDue().catch(() => 0);
  }

  // Ordre : ce qui produit des paris et règle les résultats d'abord. Android
  // coupe souvent le tour en arrière-plan avant la fin : les étapes de
  // préparation (programme, univers, compositions, apprentissage) passent
  // après, elles reprennent au tour suivant sur ce qui est déjà stocké.
  await markTickStep('relevé live partagé');
  const shared = await fetchSharedLiveFixtures();
  const liveFixtures = shared.fixtures;

  // Scan en direct 20e minute (buts/corners/cartons 1ère MT + BTTS/total du
  // match) et 60e minute (reste du match) — remplace l'ancien combo 20e
  // minute (règles apprises seules) et le moniteur mi-temps.
  await markTickStep('scan en direct 20e/60e');
  let freshInPlayProposals = 0;
  let intlBreak: InternationalBreakTickDiagnostics | undefined;
  let sportmonksConfirmedMatches: number | null | undefined;
  let sofaScoreConfirmedMatches: number | null | undefined;
  let sportmonksError: string | undefined;
  try {
    // Plafond de 12 min : une requête qui ne rend jamais la main ne doit plus figer le tour (bilan, rapport du soir…).
    const result = await Promise.race([
      runInPlayComboTick(doFast ? liveFixtures : [], doSlow ? shared.fictionalFixtures : [], doSlow),
      new Promise<never>((_, reject) => setTimeout(() => reject(new Error('scan en direct bloqué plus de 12 min')), 12 * 60_000)),
    ]);
    freshInPlayProposals = result.freshProposals;
    intlBreak = result.intlBreak;
    sportmonksConfirmedMatches = result.sportmonksConfirmedMatches;
    sofaScoreConfirmedMatches = result.sofaScoreConfirmedMatches;
    sportmonksError = result.sportmonksError;
  } catch (error: any) {
    console.warn('[Tâche de fond] Scan en direct échoué:', error.message);
  }

  // Bilan de la journée écoulée : se déclenche au premier tour après minuit.
  // Erreur capturée et remontée au diagnostic (plutôt qu'un simple
  // console.warn invisible) : "Aucun bilan encore effectué" dans les courbes
  // était indiscernable entre "pas encore l'heure" et "échoue à chaque
  // tentative depuis toujours" sans ça.
  await markTickStep('bilan de minuit');
  let nightlyReviewPointsCreated: number | undefined;
  let nightlyReviewError: string | undefined;
  if (doFast) {
    try {
      nightlyReviewPointsCreated = await runNightlyReviewIfDue();
    } catch (error: any) {
      nightlyReviewError = error?.message || 'erreur inconnue';
      console.warn('[Tâche de fond] Bilan de minuit échoué:', error.message);
    }
    // Bilan unique du soir (23h30 locales), jamais plus d'un par jour.
    await sendEveningDigestIfDue().catch((error: any) => console.warn('[Tâche de fond] Bilan du soir échoué:', error?.message));
    await runWatchdog().catch(() => {});
  }

  await markTickStep('marqueurs live');
  let liveMarkerObserved = 0;
  let liveMarkerClosed = 0;
  if (doSlow) try {
    const result = await runLiveMarkerTick([...liveFixtures, ...shared.fictionalFixtures]);
    liveMarkerObserved = result.observed;
    liveMarkerClosed = result.closed;
  } catch (error: any) {
    console.warn('[Tâche de fond] Relevé live échoué:', error.message);
  }

  // Programme du jour de la boucle FICTIVE : découvert par planning transmis,
  // Sportmonks (calendrier mondial, découverte primaire) ou, en dernier
  // recours seulement, un balayage Omniroute pays par pays (voir
  // fictionalProgram.ts). Idempotent — construit au premier tour après
  // minuit puis rafraîchi au rythme des passes, relu tel quel entre-temps.
  // Ne dépend PLUS d'Omniroute pour fonctionner : Sportmonks (ou le planning
  // transmis) suffit désormais, Omniroute ne comble que ce qu'ils n'ont pas
  // couvert.
  await markTickStep('programme fictif');
  let fictionalProgramSize = 0;
  let omnirouteConfigured = false;
  let fictionalProgramFromFeed = false;
  let fictionalMatchesAhead = 0;
  let fictionalNextKickoffUtc: string | undefined;
  let fictionalCountriesTried = 0;
  let fictionalCountriesTotal = 0;
  let fictionalLastTrace: { country: string; attempts: OmnirouteAttempt[] } | undefined;
  let fictionalSportmonksMatches = 0;
  let fictionalSofascoreMatches = 0;
  let fictionalOmnirouteMatches = 0;
  let fictionalSportmonksError: string | undefined;
  if (doSlow && !tickTooLong()) try {
    const omnirouteConfig = await loadOmnirouteConfig();
    omnirouteConfigured = Boolean(omnirouteConfig);
    const program = await ensureFictionalDailyProgram(omnirouteConfig);
    fictionalProgramSize = program.length;
    const status = await getFictionalProgramStatus();
    fictionalProgramFromFeed = status.fromFeed;
    fictionalMatchesAhead = status.matchesAhead;
    fictionalNextKickoffUtc = status.nextKickoffUtc;
    fictionalCountriesTried = status.countriesTried;
    fictionalCountriesTotal = status.countriesTotal;
    fictionalLastTrace = status.lastTrace;
    fictionalSportmonksMatches = status.sportmonksMatches;
    fictionalSofascoreMatches = status.sofascoreMatches;
    fictionalOmnirouteMatches = status.omnirouteMatches;
    fictionalSportmonksError = status.sportmonksLastError;
  } catch (error: any) {
    console.warn('[Tâche de fond] Programme fictif du jour indisponible:', error.message);
  }

  // Planning du Jour (solos/combinés pré-match) désactivé : les cotes
  // avant-match ne sont plus jugées rentables (demande explicite). L'univers
  // du jour ci-dessous reste construit — c'est la base des scans en direct
  // (20e/60e minute), pas seulement du Planning du Jour.
  await markTickStep('univers du jour');
  let universeSize = 0;
  if (doSlow && !tickTooLong()) try {
    const model = readLearnedModel();
    const universe = await ensureDailyUniverse(model?.focusLeagues ?? []);
    universeSize = universe.length;
  } catch (error: any) {
    console.warn('[Tâche de fond] Univers du jour indisponible:', error.message);
  }

  // Compositions confirmées à T-90 (recherche Google/Omniroute, gratuit) :
  // débloque le placement direct des paris du Planning dès que l'info est là.
  await markTickStep('compositions T-90');
  if (doSlow && !tickTooLong()) try {
    // Recherche web des compositions : bornée à 90 s (27 min mesurées le 10/10).
    await Promise.race([refreshDueLineups(), new Promise((resolve) => setTimeout(resolve, 90_000))]);
  } catch (error: any) {
    console.warn('[Tâche de fond] Rafraîchissement compositions T-90 échoué:', error.message);
  }

  // Confronte les analyses Scouting IA de la veille (et plus anciennes) au
  // score final réel, AVANT de consolider le digest : la fiabilité mesurée
  // doit être à jour pour la prochaine analyse.
  await markTickStep('bilan Scouting');
  if (doSlow && !tickTooLong()) try {
    await reconcileScoutingAnalyses();
  } catch (error: any) {
    console.warn('[Tâche de fond] Bilan Scouting vs réalité échoué:', error.message);
  }

  await markTickStep('consolidation apprentissage');
  if (doSlow) try {
    await consolidateLearning();
  } catch (error: any) {
    console.warn('[Tâche de fond] Consolidation échouée:', error.message);
  }
  // Entraînement aux combinés : créneaux du fictif terminés → statistiques des recettes (voir comboTrainer.ts).
  if (doSlow) await pullKnowledgeFeed().catch(() => null);
  if (doSlow && !tickTooLong()) await runCoachReviews().catch((error: any) => console.warn('[Tâche de fond] Bilans des entraîneurs échoués:', error?.message));
  if (doSlow) await reconcileShadowVerdicts().catch((error: any) => console.warn('[Tâche de fond] Bilan des entraîneurs échoué:', error?.message));
  if (doSlow) await trainCombos().catch((error: any) => console.warn('[Tâche de fond] Entraînement aux combinés échoué:', error?.message));

  await markTickStep('enrichissement matchs suivis');
  if (doSlow) try {
    // Étape IA facultative : sautée quand le tour est déjà long, pour que le
    // scan en direct et le bilan passent sans retard.
    if (Date.now() - Date.parse(currentTickStartedAt) < 5 * 60_000) await enrichFocusMatches();
  } catch (error: any) {
    console.warn('[Tâche de fond] Enrichissement des matchs suivis échoué:', error.message);
  }

  const diagnostics: AutoLearnTickDiagnostics = {
    universeSize,
    omnirouteConfigured,
    fictionalProgramSize,
    fictionalProgramFromFeed,
    fictionalMatchesAhead,
    fictionalNextKickoffUtc,
    fictionalCountriesTried,
    fictionalCountriesTotal,
    fictionalLastTrace,
    fictionalSportmonksMatches,
    fictionalSofascoreMatches,
    fictionalOmnirouteMatches,
    fictionalSportmonksError,
    liveFixturesFound: liveFixtures.length,
    fictionalLiveFixturesFound: shared.fictionalFixtures.length,
    liveFixturesSource: shared.source,
    apiFootballError: shared.apiFootballError,
    liveMarkerObserved,
    liveMarkerClosed,
    freshInPlayProposals,
    intlBreak,
    sportmonksConfirmedMatches,
    sofaScoreConfirmedMatches,
    sportmonksError,
    nightlyReviewPointsCreated,
    nightlyReviewError,
  };
  // Détection quotidienne des modèles avec accès internet (voir llmRouter),
  // après tout le reste pour ne jamais retarder le scan lui-même.
  await markTickStep('vérification accès internet des modèles');
  if (doSlow) try {
    const config = await loadOmnirouteConfig();
    if (config) {
      await autoProbeWebCapability(config);
      if (!(await getRecentSearchSource())) await probeAnySearch(config);
    }
  } catch (error: any) {
    console.warn('[Tâche de fond] Vérification accès internet échouée:', error?.message);
  }
  await markTickStep('terminé');
  await saveLastTickDiagnostics(diagnostics, mode);
  return diagnostics;
}

const LAST_TICK_DIAGNOSTICS_KEY = '@last_autolearn_tick_diagnostics';
/** Tour rapide (réel) : durée et étapes, séparés du tour lent pour ne pas écraser son diagnostic. */
const LAST_FAST_TICK_KEY = '@last_fast_tick_diagnostics';

export async function readLastFastTick(): Promise<unknown> {
  try {
    const raw = await AsyncStorage.getItem(LAST_FAST_TICK_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

/** Dernier tour terminé, quel qu'en soit le déclencheur — relu par
 * appHealth.ts pour la sauvegarde GitHub. Best-effort, jamais bloquant. */
async function saveLastTickDiagnostics(diagnostics: AutoLearnTickDiagnostics, mode: TickMode = 'all'): Promise<void> {
  try {
    await AsyncStorage.setItem(
      mode === 'fast' ? LAST_FAST_TICK_KEY : LAST_TICK_DIAGNOSTICS_KEY,
      JSON.stringify({
        startedAt: currentTickStartedAt,
        finishedAt: new Date().toISOString(),
        durationSec: currentTickStartedAt ? Math.round((Date.now() - Date.parse(currentTickStartedAt)) / 1000) : undefined,
        stepDurationsSec: tickStepDurations,
        ...diagnostics,
      })
    );
  } catch (error: any) {
    console.warn('[Tâche de fond] Enregistrement du diagnostic échoué:', error?.message);
  }
}

export async function readLastTickDiagnostics(): Promise<
  (AutoLearnTickDiagnostics & { finishedAt: string }) | null
> {
  const raw = await AsyncStorage.getItem(LAST_TICK_DIAGNOSTICS_KEY);
  return raw ? JSON.parse(raw) : null;
}

// La définition doit se faire au chargement du module, hors de tout composant :
// le système peut réveiller l'app directement sur cette tâche.
TaskManager.defineTask(AUTOLEARN_TASK_NAME, async () => {
  await recordNativeBackgroundTick();
  try {
    await runAutoLearnTick('fast');
    return BackgroundTask.BackgroundTaskResult.Success;
  } catch (error) {
    console.error('[Tâche de fond] Échec du tour rapide:', error);
    return BackgroundTask.BackgroundTaskResult.Failed;
  }
});

TaskManager.defineTask(AUTOLEARN_SLOW_TASK_NAME, async () => {
  try {
    await runAutoLearnTick('slow');
    return BackgroundTask.BackgroundTaskResult.Success;
  } catch (error) {
    console.error('[Tâche de fond] Échec du tour lent:', error);
    return BackgroundTask.BackgroundTaskResult.Failed;
  }
});

export async function registerBackgroundAutoLearn(): Promise<void> {
  for (const name of [AUTOLEARN_TASK_NAME, AUTOLEARN_SLOW_TASK_NAME]) {
    try {
      if (await TaskManager.isTaskRegisteredAsync(name)) continue;
      await BackgroundTask.registerTaskAsync(name, { minimumInterval: MINIMUM_INTERVAL_MINUTES });
    } catch (error: any) {
      console.warn('[Tâche de fond] Enregistrement impossible:', error.message);
    }
  }
}

export async function unregisterBackgroundAutoLearn(): Promise<void> {
  try {
    await BackgroundTask.unregisterTaskAsync(AUTOLEARN_TASK_NAME);
    await BackgroundTask.unregisterTaskAsync(AUTOLEARN_SLOW_TASK_NAME).catch(() => {});
  } catch (error: any) {
    console.warn('[Tâche de fond] Désinscription impossible:', error.message);
  }
}
